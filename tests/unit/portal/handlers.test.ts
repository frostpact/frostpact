import type { Logger } from 'pino';
import { MessageFlags } from 'discord.js';
import { describe, expect, it, vi } from 'vitest';
import type { AuditLog } from '../../../src/core/audit.ts';
import { InteractionRouter } from '../../../src/core/interactions/router.ts';
import type { ModuleContext } from '../../../src/core/module.ts';
import type { LoginLinks } from '../../../src/core/web/loginLinks.ts';
import { membersStrings } from '../../../src/modules/members/strings.ts';
import { portalCommands, registerPortalHandlers } from '../../../src/modules/portal/command.ts';
import type { PortalDeps } from '../../../src/modules/portal/deps.ts';
import { PortalLinkService } from '../../../src/modules/portal/links.ts';
import { portalStrings } from '../../../src/modules/portal/strings.ts';
import { fakeInteraction } from '../../fakes/fakeInteraction.ts';
import { personOf } from '../../helpers/people.ts';

const NOW = new Date('2026-12-01T10:00:00Z');
const CODE = 'a'.repeat(43);

function setup(opts: { status?: 'approved' | 'pending' | null; open?: boolean } = {}) {
  const logger = { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() } as unknown as Logger;
  const router = new InteractionRouter(logger);
  const person = personOf('m1');
  const status = opts.status === undefined ? 'approved' : opts.status;
  const links = {
    create: vi.fn(async () => ({ code: CODE, expiresAt: new Date(NOW.getTime() + 7 * 86_400_000) })),
  } as unknown as LoginLinks;
  const audit = { record: vi.fn(async () => undefined) } as unknown as AuditLog;
  const deps = {
    identities: { forDiscord: vi.fn(async () => person.id), person: vi.fn(async () => person) },
    members: { get: vi.fn(async () => (status === null ? null : { status, allianceId: 3 })) },
    linkService: new PortalLinkService({
      links,
      audit,
      publicUrl: 'https://portal.test',
      open: opts.open ?? true,
    }),
    now: () => NOW,
  } as unknown as PortalDeps;
  registerPortalHandlers({ router } as unknown as ModuleContext, deps);
  return router;
}

async function run(router: InteractionRouter) {
  const fake = fakeInteraction({ kind: 'command', commandName: 'portal', userId: 'm1' });
  await router.dispatch(fake.interaction);
  return fake.calls;
}

const content = (payload: unknown) => (payload as { content?: string }).content;

describe('/portal', () => {
  it('is one command without options', () => {
    expect(portalCommands.map((c) => c.name)).toEqual(['portal']);
  });

  it('answers an approved member privately with the link and its expiry', async () => {
    const calls = await run(setup());
    expect(calls.map((c) => c.method)).toEqual(['deferReply', 'editReply']);
    expect(calls[0]?.payload).toMatchObject({ flags: MessageFlags.Ephemeral });
    expect(MessageFlags.Ephemeral).toBe(64);
    const text = content(calls[1]?.payload) ?? '';
    expect(text).toContain(`<https://portal.test/auth/link/${CODE}>`);
    expect(text).toMatch(/<t:\d+:R>/);
  });

  it('answers a person who is not approved privately with onlyMembers', async () => {
    for (const status of ['pending', null] as const) {
      const calls = await run(setup({ status }));
      expect(calls.map((c) => c.method)).toEqual(['deferReply', 'editReply']);
      expect(calls[0]?.payload).toMatchObject({ flags: 64 });
      expect(content(calls[1]?.payload)).toBe(membersStrings.onlyMembers);
    }
  });

  it('answers privately that the portal is not open yet', async () => {
    const calls = await run(setup({ open: false }));
    expect(calls.map((c) => c.method)).toEqual(['deferReply', 'editReply']);
    expect(calls[0]?.payload).toMatchObject({ flags: 64 });
    expect(content(calls[1]?.payload)).toBe("The portal isn't open yet.");
    expect(portalStrings.closed).toBe("The portal isn't open yet.");
  });
});
