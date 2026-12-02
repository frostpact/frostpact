import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { UserFacingError } from '../../../src/core/errors.ts';
import { DrizzleManagedStore } from '../../../src/core/managed.ts';
import { AllianceRepo } from '../../../src/modules/structure/allianceRepo.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

describe('DrizzleManagedStore', () => {
  it('upserts by (kind, key, alliance) including global objects', async () => {
    const store = new DrizzleManagedStore(db);
    await store.upsert({
      kind: 'channel',
      key: 'welcome',
      allianceId: null,
      discordId: '1',
      channelId: null,
    });
    await store.upsert({
      kind: 'channel',
      key: 'welcome',
      allianceId: null,
      discordId: '2',
      channelId: null,
    });
    expect(await store.list()).toEqual([
      { kind: 'channel', key: 'welcome', allianceId: null, discordId: '2', channelId: null },
    ]);
    expect(await store.find({ kind: 'channel', key: 'welcome', allianceId: null })).toMatchObject({
      discordId: '2',
    });
    expect(await store.findByDiscordId('2')).toMatchObject({ key: 'welcome' });
    expect(await store.find({ kind: 'channel', key: 'nope', allianceId: null })).toBeNull();
  });

  it('keeps alliance objects separate from global ones', async () => {
    const alliances = new AllianceRepo(db);
    const elm = await alliances.create({ tag: 'ELM', name: 'Elmwood', kind: 'main', kid: 1234 });
    const store = new DrizzleManagedStore(db);
    await store.upsert({
      kind: 'channel',
      key: 'announcements',
      allianceId: null,
      discordId: 'g',
      channelId: null,
    });
    await store.upsert({
      kind: 'channel',
      key: 'announcements',
      allianceId: elm.id,
      discordId: 'a',
      channelId: null,
    });
    expect(await store.find({ kind: 'channel', key: 'announcements', allianceId: elm.id })).toMatchObject({
      discordId: 'a',
    });
  });
});

describe('AllianceRepo', () => {
  it('stores tags in upper case and finds them case-insensitively', async () => {
    const repo = new AllianceRepo(db);
    const created = await repo.create({ tag: 'elm', name: 'Elmwood', kind: 'main', kid: 1234 });
    expect(created).toMatchObject({ tag: 'ELM', status: 'active' });
    expect(await repo.findByTag('Elm')).toMatchObject({ id: created.id });
    expect(await repo.findMain()).toMatchObject({ id: created.id });
  });

  it('refuses duplicate tags with a user-facing error', async () => {
    const repo = new AllianceRepo(db);
    await repo.create({ tag: 'ELM', name: 'Elmwood', kind: 'main', kid: 1234 });
    await expect(
      repo.create({ tag: 'elm', name: 'Again', kind: 'sister', kid: 1234 }),
    ).rejects.toBeInstanceOf(UserFacingError);
  });

  it('archives alliances and hides them from listActive', async () => {
    const repo = new AllianceRepo(db);
    const a = await repo.create({ tag: 'ELM', name: 'Elmwood', kind: 'main', kid: 1234 });
    await repo.create({ tag: 'ABC', name: 'Academy', kind: 'academy', kid: 1234 });
    await repo.archive(a.id);
    expect((await repo.listActive()).map((x) => x.tag)).toEqual(['ABC']);
    expect((await repo.list()).map((x) => x.tag)).toEqual(['ELM', 'ABC']);
  });
});
