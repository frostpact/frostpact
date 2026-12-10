import { Hono } from 'hono';
import pino from 'pino';
import { describe, expect, it } from 'vitest';
import type { ActorService } from '../../../src/core/actor.ts';
import type { GuildGateway, MemberInfo } from '../../../src/core/gateway/types.ts';
import type { IdentityRepo } from '../../../src/core/identity/identityRepo.ts';
import { asIdentityId } from '../../../src/core/identity/types.ts';
import { ApiError } from '../../../src/core/web/errors.ts';
import { PLATFORM_IDENTITY_HEADER, platformKey } from '../../../src/core/web/platformToken.ts';
import type { WebSessionStore } from '../../../src/core/web/sessions.ts';
import { RefusedSubjects, requireStaff, type AdminEnv } from '../../../src/modules/admin/auth/session.ts';
import { StaffAuth } from '../../../src/modules/admin/auth/staff.ts';
import { signPlatformToken, testPlatformKeys } from '../../helpers/platformTokens.ts';

const PANEL = 'https://platform.example.org/s/abc';
const STAFF = '200000000000000001';
const BOT = '200000000000000002';
const STRANGER = '300000000000000666';
const keys = testPlatformKeys();
const T0 = new Date('2026-12-10T12:00:00Z').getTime();

const member = (id: string, bot = false): MemberInfo => ({
  id,
  roleIds: [],
  bot,
  displayName: id,
  username: id,
  administrator: !bot,
  timeoutUntil: null,
});

let jti = 0;
/** A fresh identity of the platform for `sub`, signed at `at`. */
function identity(sub: string, at: number): string {
  const iat = Math.floor(at / 1000);
  return signPlatformToken(keys.privateKey, {
    aud: PANEL,
    sub,
    iat,
    exp: iat + 60,
    jti: `jti-${String(++jti).padStart(16, '0')}`,
  });
}

/**
 * A panel route behind requireStaff in platform mode, on a fake server that counts the reads of a member (on the real
 * gateway an uncached user is a call to Discord's REST API). `failOnce` makes the next read of that user throw.
 */
function panel() {
  let now = T0;
  const reads: string[] = [];
  const failOnce = new Set<string>();
  const members = new Map([
    [STAFF, member(STAFF)],
    [BOT, member(BOT, true)],
  ]);
  const gateway = {
    getMember: async (id: string) => {
      reads.push(id);
      if (failOnce.delete(id)) throw new Error('Discord did not answer');
      return members.get(id) ?? null;
    },
  } as unknown as GuildGateway;
  const actors = {
    fromMember: async (info: MemberInfo) => ({
      identityId: asIdentityId('00000000-0000-4000-8000-000000000001'),
      discordUserId: info.id,
      isAdmin: true,
      isModerator: false,
      allianceId: null,
      level: 0,
    }),
  } as unknown as ActorService;
  const staff = new StaffAuth({
    gateway: () => gateway,
    actors,
    identities: {} as IdentityRepo,
    portal: null,
  });
  const deps = {
    sessions: {} as WebSessionStore,
    staff,
    logger: pino({ level: 'silent' }),
    now: () => new Date(now),
  };
  const app = new Hono<AdminEnv>();
  app.use(
    '/api/admin/*',
    requireStaff(
      deps,
      { publicKeys: [platformKey(keys.publicKey)], url: 'https://platform.example.org' },
      PANEL,
    ),
  );
  app.get('/api/admin/me', (c) => c.text('ok'));
  app.onError((err, c) => (err instanceof ApiError ? c.text(err.code, err.status) : c.text('error', 500)));
  const get = async (sub: string) =>
    (await app.request('/api/admin/me', { headers: { [PLATFORM_IDENTITY_HEADER]: identity(sub, now) } }))
      .status;
  return {
    get,
    reads,
    failOnce,
    at: (ms: number) => {
      now = T0 + ms;
    },
  };
}

describe('the panel in platform mode, a subject it refused', () => {
  it.each([
    ['not in the server', STRANGER],
    ['not staff', BOT],
  ])('is refused again for 30 seconds without asking the server (%s)', async (_name, sub) => {
    const p = panel();
    expect(await p.get(sub)).toBe(401);
    p.at(29_999);
    expect(await p.get(sub)).toBe(401);
    expect(p.reads).toEqual([sub]);
    p.at(30_000);
    expect(await p.get(sub)).toBe(401);
    expect(p.reads).toEqual([sub, sub]);
  });

  it('does not keep the refusal of one subject for another', async () => {
    const p = panel();
    expect(await p.get(STRANGER)).toBe(401);
    expect(await p.get(STAFF)).toBe(200);
    expect(p.reads).toEqual([STRANGER, STAFF]);
  });

  it('never keeps a staff member as refused, even after a read that failed', async () => {
    const p = panel();
    expect(await p.get(STAFF)).toBe(200);
    expect(await p.get(STAFF)).toBe(200);
    p.failOnce.add(STAFF);
    expect(await p.get(STAFF)).toBe(500);
    expect(await p.get(STAFF)).toBe(200);
    expect(p.reads).toEqual([STAFF, STAFF, STAFF, STAFF]);
  });
});

describe('RefusedSubjects', () => {
  it('forgets the expired subjects on use', () => {
    const refused = new RefusedSubjects(30_000, 100);
    refused.refuse('a', 'not_in_server', 0);
    refused.refuse('b', 'not_staff', 10);
    expect(refused.reasonFor('b', 29_999)).toBe('not_staff');
    expect(refused.reasonFor('x', 30_000)).toBeNull();
    expect(refused.size).toBe(1);
    expect(refused.reasonFor('b', 30_010)).toBeNull();
    expect(refused.size).toBe(0);
  });

  it('keeps at most `max` subjects, dropping the oldest', () => {
    const refused = new RefusedSubjects(30_000, 3);
    for (const [i, sub] of ['a', 'b', 'c', 'd'].entries()) refused.refuse(sub, 'not_in_server', i);
    expect(refused.size).toBe(3);
    expect(refused.reasonFor('a', 10)).toBeNull();
    expect(refused.reasonFor('d', 10)).toBe('not_in_server');
  });
});
