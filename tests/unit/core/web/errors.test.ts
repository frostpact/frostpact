import { Writable } from 'node:stream';
import { zValidator } from '@hono/zod-validator';
import { DrizzleQueryError } from 'drizzle-orm';
import { Hono } from 'hono';
import pg from 'pg';
import pino from 'pino';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { UserFacingError } from '../../../../src/core/errors.ts';
import { createLogger } from '../../../../src/core/logger.ts';
import {
  ApiError,
  apiErrorHandler,
  invalidHook,
  plainText,
  requestLog,
} from '../../../../src/core/web/errors.ts';

type ErrorJson = { error: Record<string, unknown> & { ref?: string } };
const json = async (res: Response) => (await res.json()) as ErrorJson;

function captured() {
  const lines: string[] = [];
  const dest = new Writable({
    write(chunk: Buffer, _enc, cb) {
      lines.push(chunk.toString());
      cb();
    },
  });
  return { logger: createLogger('debug', dest), lines };
}

function app(logger = captured().logger) {
  const a = new Hono();
  a.onError(
    apiErrorHandler(logger, {
      permissionMessages: ["You don't have permission to do this."],
      plain: (t) => plainText(t, { user: () => 'Dax', channel: () => null }),
    }),
  );
  a.use(requestLog(logger));
  a.get('/api/admin/members/:id', (c) => c.json({ id: c.req.param('id') }));
  a.get('/api-error', () => {
    throw new ApiError(404, 'not_found', 'Member not found.');
  });
  a.get('/api-error-params', () => {
    throw new ApiError(403, 'silenced', 'x', { params: { time: '2026-12-01T10:00:00.000Z' } });
  });
  a.get('/no-permission', () => {
    throw new UserFacingError("You don't have permission to do this.");
  });
  a.get('/rejected', () => {
    throw new UserFacingError('**<@123>** is not an approved member.');
  });
  a.get('/keyed', () => {
    throw new UserFacingError('x', { key: 'register.fidTaken', params: { max: 3 } });
  });
  a.get('/keyed-bare', () => {
    throw new UserFacingError('x', { key: 'register.fidTaken' });
  });
  a.get('/boom', () => {
    throw new Error('database down');
  });
  a.get(
    '/q',
    zValidator(
      'query',
      z.object({ alliance: z.string().regex(/^\d{1,9}$/, 'Pick an alliance.') }),
      invalidHook,
    ),
    (c) => c.json(c.req.valid('query')),
  );
  return a;
}

describe('apiErrorHandler', () => {
  it('writes an ApiError as its status and code', async () => {
    const res = await app().request('/api-error');
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: { code: 'not_found', message: 'Member not found.' } });
  });

  it('writes the params of an ApiError', async () => {
    const res = await app().request('/api-error-params');
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({
      error: { code: 'silenced', message: 'x', params: { time: '2026-12-01T10:00:00.000Z' } },
    });
  });

  it('makes a permission message a 403 and any other service message a 422 in plain text', async () => {
    const denied = await app().request('/no-permission');
    expect(denied.status).toBe(403);
    expect((await json(denied)).error).toEqual({
      code: 'forbidden',
      message: "You don't have permission to do this.",
    });
    const rejected = await app().request('/rejected');
    expect(rejected.status).toBe(422);
    expect((await json(rejected)).error).toEqual({
      code: 'rejected',
      message: '@Dax is not an approved member.',
    });
  });

  it('adds the key and the params of a UserFacingError with detail to the 422', async () => {
    const res = await app().request('/keyed');
    expect(res.status).toBe(422);
    expect(await res.json()).toEqual({
      error: { code: 'rejected', message: 'x', key: 'register.fidTaken', params: { max: 3 } },
    });
    expect(await (await app().request('/keyed-bare')).json()).toEqual({
      error: { code: 'rejected', message: 'x', key: 'register.fidTaken' },
    });
  });

  it('gives a 500 a ref, in the answer and in the log', async () => {
    const { logger, lines } = captured();
    const res = await app(logger).request('/boom');
    expect(res.status).toBe(500);
    const { error } = await json(res);
    expect(error.code).toBe('error');
    expect(error.message).toBe(
      `Something went wrong (ref: ${error.ref}). Please try again or contact an Admin.`,
    );
    const logged = lines.map((l) => JSON.parse(l)).find((l) => l.msg === 'web request failed');
    expect(logged).toMatchObject({ ref: error.ref, method: 'GET', route: '/boom' });
  });

  it('logs the failed query of a 500 without its parameters, whatever the serializer of the logger', async () => {
    const SECRET = 'reject-reason-7f3a';
    const SQL = 'update "members" set "rejected_reason" = $1 where "user_id" = $2';
    // As drizzle-orm throws it: the values in `params` and in the message; Postgres quotes them too.
    const duplicate = Object.assign(
      new pg.DatabaseError('duplicate key value violates "members_pkey"', 0, 'error'),
      {
        code: '23505',
        detail: `Key (rejected_reason)=(${SECRET}) already exists.`,
      },
    );
    const badInput = Object.assign(
      new pg.DatabaseError(`invalid input syntax for type bigint: "${SECRET}"`, 0, 'error'),
      { code: '22P02' },
    );
    const project = captured();
    const plain: string[] = [];
    const loggers = [project.logger, pino({}, { write: (line: string) => void plain.push(line) })];
    for (const logger of loggers) {
      for (const cause of [duplicate, badInput]) {
        const a = app(logger);
        a.get('/query', () => {
          throw new DrizzleQueryError(SQL, [SECRET, '300000000000000001'], cause);
        });
        expect((await a.request('/query')).status).toBe(500);
      }
    }
    const logged = [...project.lines, ...plain].filter((line) => line.includes('web request failed'));
    expect(logged).toHaveLength(4);
    for (const line of logged) {
      expect(line).not.toContain(SECRET);
      expect(line).not.toContain('300000000000000001');
    }
    // The stack stays, to find the query in the code: its first line is the message without the values.
    const stack = expect.stringMatching(/^Error: Failed query: update "members" [^\n]*\n\s+at /);
    expect(logged.map((line) => (JSON.parse(line) as { err: unknown }).err)).toEqual(
      [0, 1].flatMap(() => [
        {
          type: 'DrizzleQueryError',
          query: SQL,
          stack,
          cause: {
            type: 'DatabaseError',
            code: '23505',
            message: 'duplicate key value violates "members_pkey"',
          },
        },
        {
          type: 'DrizzleQueryError',
          query: SQL,
          stack,
          cause: { type: 'DatabaseError', code: '22P02', message: 'invalid input syntax for type bigint' },
        },
      ]),
    );
  });

  it('answers 400 invalid with one message per field', async () => {
    const res = await app().request('/q?alliance=abc');
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      error: {
        code: 'invalid',
        message: 'Check the highlighted fields.',
        fields: { alliance: 'Pick an alliance.' },
      },
    });
    expect((await app().request('/q?alliance=12')).status).toBe(200);
  });

  it('answers every 403 of a service with forbiddenMessage when the app gives one (the portal)', async () => {
    const a = new Hono();
    a.onError(
      apiErrorHandler(captured().logger, {
        permissionMessages: ["You don't have permission to do this."],
        forbiddenMessage: "You can't do this here.",
        plain: (t) => t,
      }),
    );
    a.get('/no-permission', () => {
      throw new UserFacingError("You don't have permission to do this.");
    });
    const res = await a.request('/no-permission');
    expect(res.status).toBe(403);
    expect(await json(res)).toEqual({ error: { code: 'forbidden', message: "You can't do this here." } });
  });
});

describe('requestLog', () => {
  it('logs the route pattern, never the values, the query string or the headers', async () => {
    const { logger, lines } = captured();
    await app(logger).request('/api/admin/members/200000000000000004?code=secret-code', {
      headers: { cookie: '__Host-admin=secret-token' },
    });
    const all = lines.join('\n');
    expect(JSON.parse(lines.at(-1) ?? '{}')).toMatchObject({
      msg: 'web request',
      method: 'GET',
      route: '/api/admin/members/:id',
      status: 200,
    });
    expect(all).not.toContain('200000000000000004');
    expect(all).not.toContain('secret-code');
    expect(all).not.toContain('secret-token');
  });
});

describe('plainText', () => {
  const names = {
    user: (id: string) => (id === '1' ? 'Dax' : null),
    channel: (id: string) => (id === '9' ? 'elm-staff' : null),
  };
  it.each([
    ['<@1> and <@!1>', '@Dax and @Dax'],
    ['<@2> left', '@2 left'],
    ['<@&55> pinged', '@role pinged'],
    ['see <#9> or <#8>', 'see #elm-staff or #channel'],
    ['starts <t:1795532400:F>', 'starts 2026-11-24 15:00 UTC'],
    ['**Bold** `code` __under__ _italic_', 'Bold code under italic'],
    ['frost_bite_42 stays', 'frost_bite_42 stays'],
    ['a \\*star\\* and \\[link\\]', 'a *star* and [link]'],
  ])('%s', (input, output) => {
    expect(plainText(input, names)).toBe(output);
  });
});
