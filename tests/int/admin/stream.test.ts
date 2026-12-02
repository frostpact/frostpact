import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { AuditLog } from '../../../src/core/audit.ts';
import { testIdentity } from '../../helpers/people.ts';
import { openTestDb, truncateAll } from '../helpers/db.ts';
import { adminEnv, PERSONAS } from '../helpers/adminEnv.ts';

const handle = openTestDb();
const { db } = handle;
afterAll(() => handle.close());
beforeEach(() => truncateAll(db));

/** The text of a stream until `until` matches; `<end>` when it closes first. */
async function read(res: Response, until: RegExp): Promise<string> {
  const reader = res.body?.getReader();
  if (!reader) throw new Error('no body');
  const decoder = new TextDecoder();
  let text = '';
  while (!until.test(text)) {
    const { done, value } = await reader.read();
    if (done) return `${text}<end>`;
    text += decoder.decode(value);
  }
  reader.releaseLock();
  return text;
}

describe('GET /api/admin/stream', () => {
  it('answers 401 without a session', async () => {
    const e = await adminEnv(db);
    const res = await e.get('/api/admin/stream', null);
    expect(res.status).toBe(401);
    expect(res.headers.get('Content-Type')).toMatch(/^application\/json/);
  });

  it('sends the groups of an audit entry written anywhere in the bot', async () => {
    const e = await adminEnv(db, { sse: { batchMs: 10 } });
    const audit = new AuditLog(db, async () => {}, e.logger, e.live, e.identities);
    const res = await e.get('/api/admin/stream', await e.signIn('dax'));
    expect(res.headers.get('Content-Type')).toBe('text/event-stream');
    expect(res.headers.get('Cache-Control')).toBe('no-cache, no-transform');
    await read(res, /retry: 5000/);
    await audit.record({ actorId: testIdentity(PERSONAS.vik.id), action: 'member.rank', target: '<@1>' });
    expect(await read(res, /\n\n/)).toBe(
      'event: invalidate\ndata: {"groups":["activity","diplomats","member","members","overview","requests"]}\n\n',
    );
    await e.closeStreams();
  });

  it('tells the tab signed_out when the session is revoked', async () => {
    const e = await adminEnv(db, { sse: { recheckMs: 20 } });
    const cookie = await e.signIn('dax');
    const res = await e.get('/api/admin/stream', cookie);
    await read(res, /retry: 5000/);
    await e.sessions.revokeSubject('admin', 'discord', PERSONAS.dax.id);
    expect(await read(res, /never/)).toBe('event: signed_out\ndata: {}\n\n<end>');
  });
});
