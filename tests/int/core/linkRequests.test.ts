import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { identityLinkRequests } from '../../../src/core/db/schema.ts';
import { IdentityLinkRequests, LINK_REQUEST_TTL_MS } from '../../../src/core/identity/linkRequests.ts';
import { portalPerson } from '../../helpers/people.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

const t0 = new Date('2026-11-27T10:00:00Z');
const later = (ms: number) => new Date(t0.getTime() + ms);

describe('IdentityLinkRequests', () => {
  it('keeps one open request per person: the second replaces the first', async () => {
    const p = await portalPerson(db, 'ana');
    const requests = new IdentityLinkRequests(db);
    await requests.request(p.id, '300000000000000001', t0);
    const first = await requests.open(p.id, t0);
    await requests.request(p.id, '300000000000000002', later(1000));
    const second = await requests.open(p.id, later(1000));
    expect(second?.discordUserId).toBe('300000000000000002');
    expect(second?.id).not.toBe(first?.id);
    expect(second?.expiresAt).toEqual(later(1000 + LINK_REQUEST_TTL_MS));
    expect(await db.select().from(identityLinkRequests)).toHaveLength(1);
  });

  it('does not show or take a request after 24 hours', async () => {
    const p = await portalPerson(db, 'ana');
    const requests = new IdentityLinkRequests(db);
    await requests.request(p.id, '300000000000000001', t0);
    const open = await requests.open(p.id, t0);
    const justBefore = later(LINK_REQUEST_TTL_MS - 3_600_000);
    expect(await requests.open(p.id, justBefore)).not.toBeNull();
    const expired = later(LINK_REQUEST_TTL_MS);
    expect(await requests.open(p.id, expired)).toBeNull();
    expect(await requests.take(open!.id, p.id, expired)).toBeNull();
  });

  it('takes a request once, and only for its person', async () => {
    const ana = await portalPerson(db, 'ana');
    const bob = await portalPerson(db, 'bob');
    const requests = new IdentityLinkRequests(db);
    await requests.request(ana.id, '300000000000000001', t0);
    const open = await requests.open(ana.id, t0);
    expect(await requests.take(open!.id, bob.id, t0)).toBeNull();
    expect(await requests.take(open!.id, ana.id, t0)).toBe('300000000000000001');
    expect(await requests.take(open!.id, ana.id, t0)).toBeNull();
    expect(await requests.open(ana.id, t0)).toBeNull();
  });

  it('deletes the request of a person', async () => {
    const ana = await portalPerson(db, 'ana');
    const requests = new IdentityLinkRequests(db);
    await requests.request(ana.id, '300000000000000001', t0);
    const bob = await portalPerson(db, 'bob');
    await requests.request(bob.id, '300000000000000002', t0);
    await requests.deleteFor(ana.id);
    expect(await requests.open(ana.id, t0)).toBeNull();
    expect(await requests.open(bob.id, t0)).not.toBeNull();
  });
});
