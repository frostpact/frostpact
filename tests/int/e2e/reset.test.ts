import { eq } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { identities, tempChannels, translationRequests, translations } from '../../../src/core/db/schema.ts';
import { resetE2e, seedE2e } from '../../e2e/seed.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';
import { portalEnv } from '../helpers/portalEnv.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

const VIK = '200000000000000002';

describe('resetE2e, the reset between two stories', () => {
  it('goes back to the seed also after a story that translated and made a temp channel', async () => {
    const e = await portalEnv(db);
    const suggestions = e.portalDeps.suggestions;
    if (!suggestions) throw new Error('portalEnv has the suggestions');
    // As tests/e2e/server.ts, without the chat: its reset has its own stories in the end-to-end suite.
    const env = {
      db,
      gw: e.gw,
      setup: e.setup,
      elm: e.elm,
      oak: e.oak,
      actors: e.actors,
      suggestions: suggestions.service,
      bridge: null,
    };
    const now = new Date('2026-11-24T12:00:00Z');
    await seedE2e(env, now);
    const vikOf = () =>
      db.select({ id: identities.id }).from(identities).where(eq(identities.discordUserId, VIK));
    const [vik] = await vikOf();
    if (!vik) throw new Error('the seed has no Vik');
    await db.insert(translationRequests).values({ identityId: vik.id, at: now });
    await db.insert(translations).values({
      messageId: 'm1',
      targetLang: 'Italian',
      authorId: vik.id,
      sourceHash: 'h',
      sourceLang: 'English',
      text: 'ciao',
      createdAt: now,
    });
    await db
      .insert(tempChannels)
      .values({ channelId: 'tc1', allianceId: e.elm.id, createdBy: vik.id, expiresAt: now });
    await resetE2e(env, now);
    expect(await db.select().from(translationRequests)).toEqual([]);
    expect(await db.select().from(translations)).toEqual([]);
    expect(await db.select().from(tempChannels)).toEqual([]);
    expect(await vikOf()).toHaveLength(1);
  });
});
