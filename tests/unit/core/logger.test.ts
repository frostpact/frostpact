import { DiscordAPIError } from 'discord.js';
import { DrizzleQueryError } from 'drizzle-orm';
import pg from 'pg';
import pino from 'pino';
import { describe, expect, it } from 'vitest';
import { createLogger, errorMessage } from '../../../src/core/logger.ts';

function capture(): { lines: string[]; logger: ReturnType<typeof createLogger> } {
  const lines: string[] = [];
  return { lines, logger: createLogger('info', { write: (line: string) => lines.push(line) }) };
}

const SECRET = 'secret-param-7f3a';
const SQL = 'insert into "suggestions" ("body", "author_id") values ($1, $2)';
const PG_MESSAGE = 'duplicate key value violates unique constraint "suggestions_body_key"';

/**
 * As drizzle-orm 0.45.4 throws it (checked against the test database): `query`, `params` and the driver error
 * as `cause`, with the message "Failed query: <sql>\nparams: <values>". Postgres quotes the row in `detail`.
 */
function queryError(): DrizzleQueryError {
  const cause = Object.assign(new pg.DatabaseError(PG_MESSAGE, 0, 'error'), {
    code: '23505',
    detail: `Key (body)=(${SECRET}) already exists.`,
  });
  return new DrizzleQueryError(SQL, [SECRET, '123456789'], cause);
}

const BAD_INPUT = 'invalid input syntax for type integer';

/** A data error of Postgres (class 22): its message quotes the value that was refused. */
function badInputError(): DrizzleQueryError {
  const cause = Object.assign(new pg.DatabaseError(`${BAD_INPUT}: "${SECRET}"`, 0, 'error'), {
    code: '22P02',
  });
  return new DrizzleQueryError(SQL, ['x'], cause);
}

const OUT_OF_RANGE_VALUE = '98765432109876';

/** Postgres 22003 quotes the value without a colon before it (checked against the test database). */
function outOfRangeError(): DrizzleQueryError {
  const cause = Object.assign(
    new pg.DatabaseError(`value "${OUT_OF_RANGE_VALUE}" is out of range for type integer`, 0, 'error'),
    { code: '22003' },
  );
  return new DrizzleQueryError(SQL, [OUT_OF_RANGE_VALUE], cause);
}

/** As @discordjs/rest throws it for a failed request: the URL of the request is on the error. */
function discordError(url: string, body: object = {}): DiscordAPIError {
  return new DiscordAPIError({ code: 10062, message: 'Unknown interaction' }, 10062, 404, 'POST', url, {
    body,
  });
}

describe('createLogger', () => {
  it('names the service frostpact in every line', () => {
    const { lines, logger } = capture();
    logger.info('ready');
    expect(JSON.parse(lines[0]!).service).toBe('frostpact');
  });

  it('logs a data error of Postgres without the value its message quotes', () => {
    const { lines, logger } = capture();
    logger.error({ err: badInputError() }, 'job failed');
    logger.warn({ err: new Error('could not save', { cause: badInputError() }) }, 'step failed');
    expect(lines).toHaveLength(2);
    for (const line of lines) expect(line).not.toContain(SECRET);
    expect(JSON.parse(lines[0]!).err.cause).toEqual({
      type: 'DatabaseError',
      code: '22P02',
      message: BAD_INPUT,
    });
    expect(JSON.parse(lines[1]!).err.message).toBe(`could not save: Failed query: ${SQL}: ${BAD_INPUT}`);
  });

  it('logs a data error of Postgres without the value it quotes with no colon before it', () => {
    const { lines, logger } = capture();
    logger.error({ err: outOfRangeError() }, 'job failed');
    logger.warn({ err: new Error('could not save', { cause: outOfRangeError() }) }, 'step failed');
    expect(lines).toHaveLength(2);
    for (const line of lines) expect(line).not.toContain(OUT_OF_RANGE_VALUE);
    expect(JSON.parse(lines[0]!).err.cause).toEqual({
      type: 'DatabaseError',
      code: '22003',
      message: 'value "[redacted]" is out of range for type integer',
    });
  });

  it('logs the errors of an AggregateError, and errors under the key "error", without query parameters', () => {
    const { lines, logger } = capture();
    logger.error(
      { err: new AggregateError([queryError(), new Error('second')], 'two steps failed') },
      'batch failed',
    );
    logger.warn({ error: queryError() }, 'step failed');
    expect(lines).toHaveLength(2);
    for (const line of lines) expect(line).not.toContain(SECRET);
    const { err } = JSON.parse(lines[0]!) as { err: { aggregateErrors: Record<string, unknown>[] } };
    expect(err.aggregateErrors).toHaveLength(2);
    expect(err.aggregateErrors[0]?.cause).toEqual({
      type: 'DatabaseError',
      code: '23505',
      message: PG_MESSAGE,
    });
    expect(err.aggregateErrors[1]?.message).toBe('second');
    expect((JSON.parse(lines[1]!) as { error: { query: string } }).error.query).toBe(SQL);
  });

  it('logs a failed interaction or webhook request without the token in its URL', () => {
    const { lines, logger } = capture();
    const token = 'aW50ZXJhY3Rpb246dG9rZW4';
    logger.error(
      {
        err: discordError(
          `https://discord.com/api/v10/interactions/1234567890/${token}/callback?with_response=false`,
        ),
      },
      'interaction failed',
    );
    logger.error(
      { err: discordError(`https://discord.com/api/v10/webhooks/111/${token}/messages/@original`) },
      'edit failed',
    );
    expect(lines.join('')).not.toContain(token);
    expect(JSON.parse(lines[0]!).err.url).toBe(
      'https://discord.com/api/v10/interactions/1234567890/[redacted]/callback?with_response=false',
    );
    expect(JSON.parse(lines[1]!).err.url).toBe(
      'https://discord.com/api/v10/webhooks/111/[redacted]/messages/@original',
    );
  });

  it('logs no request body of discord.js, not even inside an AggregateError or under the key "error"', () => {
    const { lines, logger } = capture();
    const token = 'aW50ZXJhY3Rpb246dG9rZW4';
    const url = `https://discord.com/api/v10/interactions/123/${token}/callback`;
    const body = { content: 'USERTEXT-91c2' };
    logger.error({ err: new AggregateError([discordError(url, body)], 'two steps failed') }, 'batch failed');
    logger.warn({ error: discordError(url, body) }, 'step failed');
    expect(lines).toHaveLength(2);
    const out = lines.join('');
    expect(out).not.toContain('USERTEXT-91c2');
    expect(out).not.toContain('requestBody');
    expect(out).not.toContain(token);
  });

  it('logs an error without the body of the request it carries', () => {
    const { lines, logger } = capture();
    // Like the DiscordAPIError and HTTPError of discord.js: the body of the failed request is on the error.
    const err = Object.assign(new Error('Internal Server Error'), {
      requestBody: { json: { content: 'secret-123' } },
    });
    logger.error({ err, ref: 'X1' }, 'interaction failed');
    logger.warn({ failure: err }, 'step failed');
    const out = lines.join('');
    expect(out).toContain('Internal Server Error');
    expect(out).toContain('interaction failed');
    expect(out).toContain('step failed');
    expect(out).not.toContain('secret-123');
    expect(out).not.toContain('requestBody');
  });

  it('logs a failed query with its SQL and the Postgres error, without the query parameters', () => {
    const { lines, logger } = capture();
    logger.error({ err: queryError(), ref: 'X1' }, 'interaction failed');
    expect(lines).toHaveLength(1);
    const out = lines.join('');
    expect(out).not.toContain(SECRET);
    expect(out).not.toContain('123456789');
    expect(out).not.toContain('params');
    const { err } = JSON.parse(out) as { err: Record<string, unknown> };
    expect(err.type).toBe('DrizzleQueryError');
    expect(err.query).toBe(SQL);
    expect(err.message).toBe(`Failed query: ${SQL}: ${PG_MESSAGE}`);
    expect(String(err.stack).startsWith(`Error: Failed query: ${SQL}\n    at `)).toBe(true);
    expect(err.stack).toContain(`caused by: error: ${PG_MESSAGE}`);
    expect(err.cause).toEqual({ type: 'DatabaseError', code: '23505', message: PG_MESSAGE });
  });

  it('keeps the query parameters out when the error gives the log message or wraps the failed query', () => {
    const { lines, logger } = capture();
    logger.error(queryError());
    logger.error({ err: queryError() });
    logger.warn({ err: new Error('could not keep the translation', { cause: queryError() }) }, 'step failed');
    expect(lines).toHaveLength(3);
    for (const line of lines) {
      expect(line).not.toContain(SECRET);
      expect(line).toContain(SQL.replaceAll('"', '\\"'));
    }
    expect(JSON.parse(lines[0]!).msg).toBe(`Failed query: ${SQL}`);
    expect(JSON.parse(lines[1]!).msg).toBe(`Failed query: ${SQL}`);
    expect(JSON.parse(lines[2]!).err.message).toBe(
      `could not keep the translation: Failed query: ${SQL}: ${PG_MESSAGE}`,
    );
  });

  it('logs other errors as pino does', () => {
    const { lines, logger } = capture();
    const reference: string[] = [];
    const plainPino = pino(
      { base: { service: 'frostpact' } },
      { write: (line: string) => reference.push(line) },
    );
    const inner = Object.assign(new Error('inner'), { code: 'E1' });
    const err = Object.assign(new Error('boom', { cause: inner }), { code: 'E2', status: 500 });
    for (const log of [logger, plainPino]) {
      log.error({ err }, 'job failed');
      log.error(err);
      log.warn({ err: 'not an error' }, 'odd value');
    }
    const withoutTime = (line: string): Record<string, unknown> => ({
      ...(JSON.parse(line) as object),
      time: 0,
    });
    expect(lines.map(withoutTime)).toEqual(reference.map(withoutTime));
    expect(withoutTime(lines[0]!).err).toMatchObject({
      type: 'Error',
      message: 'boom: inner',
      code: 'E2',
      status: 500,
    });
    expect(withoutTime(lines[1]!).msg).toBe('boom');
  });

  it('tells the level of every line it writes to a listener, and still logs a failed query without its values', () => {
    const lines: string[] = [];
    const levels: number[] = [];
    const logger = createLogger('info', { write: (line: string) => lines.push(line) }, (level) =>
      levels.push(level),
    );
    logger.debug('not written');
    logger.info('ready');
    logger.warn('careful');
    logger.error({ err: queryError() });
    logger.child({ module: 'test' }).fatal('down');
    expect(levels).toEqual([30, 40, 50, 60]);
    expect((JSON.parse(lines[2]!) as { msg: string }).msg).toBe(`Failed query: ${SQL}`);
    expect(lines.join('\n')).not.toContain(SECRET);
  });
});

describe('errorMessage', () => {
  it('gives a data error of Postgres without the value its message quotes', () => {
    expect(errorMessage(badInputError())).toBe(`Failed query: ${SQL}: ${BAD_INPUT} (code 22P02)`);
  });

  it('gives a data error of Postgres without the value it quotes with no colon before it', () => {
    const message = errorMessage(outOfRangeError());
    expect(message).toBe(
      `Failed query: ${SQL}: value "[redacted]" is out of range for type integer (code 22003)`,
    );
    expect(message).not.toContain(OUT_OF_RANGE_VALUE);
  });

  it('gives a failed query with its SQL and the Postgres error, without the query parameters', () => {
    const message = errorMessage(queryError());
    expect(message).toBe(`Failed query: ${SQL}: ${PG_MESSAGE} (code 23505)`);
    expect(message).not.toContain(SECRET);
    expect(errorMessage(new DrizzleQueryError(SQL, [SECRET]))).toBe(`Failed query: ${SQL}`);
  });

  it('gives the message of other errors and the text of other values as they are', () => {
    const wrapped = new Error('could not keep the translation', { cause: queryError() });
    expect(errorMessage(wrapped)).toBe('could not keep the translation');
    expect(errorMessage(new Error('boom'))).toBe('boom');
    expect(errorMessage('plain text')).toBe('plain text');
    expect(errorMessage(42)).toBe('42');
  });
});
