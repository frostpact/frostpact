// tests/int/donations/webhook.test.ts
import pino from 'pino';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { donations, jobs } from '../../../src/core/db/schema.ts';
import { Scheduler } from '../../../src/core/scheduler.ts';
import { DonationRepo } from '../../../src/modules/donations/donationRepo.ts';
import { KOFI_TEST_TRANSACTION_ID } from '../../../src/modules/donations/kofi.ts';
import { donationsStrings as s } from '../../../src/modules/donations/strings.ts';
import {
  KofiWebhook,
  UNREADABLE_NOTICE_MS,
  WRONG_TOKEN_NOTICE_MS,
} from '../../../src/modules/donations/webhook.ts';
import { KOFI_TOKEN, kofiPayload, kofiRequest } from '../../fakes/kofi.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

const silent = pino({ level: 'silent' });

function env(repoDb = db) {
  const notices: string[] = [];
  let now = new Date('2026-11-24T10:00:05Z');
  const webhook = new KofiWebhook({
    repo: new DonationRepo(repoDb, new Scheduler(repoDb, silent)),
    audit: {
      notify: async (text: string) => {
        notices.push(text);
        return true;
      },
    },
    logger: silent,
    token: KOFI_TOKEN,
    clock: () => now,
  });
  return {
    webhook,
    notices,
    advance: (ms: number) => {
      now = new Date(now.getTime() + ms);
    },
  };
}

describe('KofiWebhook', () => {
  it('saves a valid donation and its job, and answers 200', async () => {
    const { webhook } = env();
    expect(await webhook.handle(kofiRequest(kofiPayload()))).toEqual({ status: 200 });
    expect(await db.select().from(donations)).toHaveLength(1);
    expect(await db.select().from(jobs)).toHaveLength(1);
  });

  it('answers 200 to a retry of the same message, without a second row or job', async () => {
    const { webhook } = env();
    await webhook.handle(kofiRequest(kofiPayload()));
    expect(await webhook.handle(kofiRequest(kofiPayload()))).toEqual({ status: 200 });
    expect(await db.select().from(donations)).toHaveLength(1);
    expect(await db.select().from(jobs)).toHaveLength(1);
  });

  it('answers 401 to a wrong token, saves nothing, and tells #bot-log at most once an hour', async () => {
    const { webhook, notices, advance } = env();
    const wrong = kofiRequest(kofiPayload({ verification_token: 'nope' }));
    for (let i = 0; i < 3; i++) expect(await webhook.handle(wrong)).toEqual({ status: 401 });
    expect(notices).toEqual([s.wrongToken]);
    advance(WRONG_TOKEN_NOTICE_MS);
    await webhook.handle(wrong);
    expect(notices).toEqual([s.wrongToken, s.wrongToken]);
    expect(await db.select().from(donations)).toHaveLength(0);
  });

  it('checks the token before the rest of the payload', async () => {
    const { webhook } = env();
    const noToken = kofiPayload({ amount: '-1' });
    delete noToken.verification_token;
    expect(await webhook.handle(kofiRequest(noToken))).toEqual({ status: 401 });
  });

  it('answers 400 to a payload it cannot read, and 415 to another content type', async () => {
    const { webhook } = env();
    expect(await webhook.handle(kofiRequest(kofiPayload({ amount: '-1' })))).toEqual({ status: 400 });
    expect(await webhook.handle(kofiRequest(kofiPayload(), 'application/json'))).toEqual({ status: 415 });
    expect(await db.select().from(donations)).toHaveLength(0);
  });

  it('tells #bot-log, with field names only and at most once an hour, about a payment it cannot read', async () => {
    const { webhook, notices, advance } = env();
    const bad = kofiRequest(kofiPayload({ amount: '-1', message: 'secret words', email: 'jo@example.org' }));
    expect(await webhook.handle(bad)).toEqual({ status: 400 });
    expect(notices).toEqual([s.unreadable(['amount'])]);
    expect(notices[0]).toContain('(fields: amount)');
    expect(notices[0]).not.toMatch(/-1|secret|example\.org/);
    expect(await webhook.handle(bad)).toEqual({ status: 400 });
    expect(notices).toHaveLength(1);
    advance(UNREADABLE_NOTICE_MS);
    await webhook.handle(bad);
    expect(notices).toHaveLength(2);
    expect(await db.select().from(donations)).toHaveLength(0);
  });

  it('keeps the unreadable notice independent from the wrong-token one, and answers 400 if the notice fails', async () => {
    const { webhook, notices } = env();
    await webhook.handle(kofiRequest(kofiPayload({ verification_token: 'nope' })));
    await webhook.handle(kofiRequest(kofiPayload({ amount: '-1' })));
    expect(notices).toEqual([s.wrongToken, s.unreadable(['amount'])]);
    const failing = new KofiWebhook({
      repo: new DonationRepo(db, new Scheduler(db, silent)),
      audit: {
        notify: async () => {
          throw new Error('discord down');
        },
      },
      logger: silent,
      token: KOFI_TOKEN,
      clock: () => new Date('2026-11-24T10:00:05Z'),
    });
    expect(await failing.handle(kofiRequest(kofiPayload({ amount: '-1' })))).toEqual({ status: 400 });
  });

  it('answers 503 when the database is down, so Ko-fi retries', async () => {
    const down = openTestDb();
    await down.close();
    const { webhook } = env(down.db);
    expect(await webhook.handle(kofiRequest(kofiPayload()))).toEqual({ status: 503 });
  });

  it('saves the test Ko-fi sends as a test', async () => {
    const { webhook } = env();
    await webhook.handle(kofiRequest(kofiPayload({ kofi_transaction_id: KOFI_TEST_TRANSACTION_ID })));
    const [row] = await db.select().from(donations);
    expect(row?.isTest).toBe(true);
  });
});
