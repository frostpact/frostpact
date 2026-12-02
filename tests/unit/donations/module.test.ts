import { describe, expect, it, vi } from 'vitest';
import type { ModuleContext } from '../../../src/core/module.ts';
import { ANNOUNCE_JOB } from '../../../src/modules/donations/donationRepo.ts';
import { createDonationsModule } from '../../../src/modules/donations/index.ts';
import { donationsStrings as s } from '../../../src/modules/donations/strings.ts';

function fakeCtx(token: string | undefined, supportersId: string | null = 'channel-1') {
  const routes: string[] = [];
  const jobs: string[] = [];
  const notify = vi.fn(async () => true);
  const ctx = {
    config: { kofiVerificationToken: token },
    db: {},
    logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
    audit: { notify },
    scheduler: { register: vi.fn((type: string) => jobs.push(type)) },
    gateway: vi.fn(),
    setup: { channelId: vi.fn(async () => supportersId) },
    http: { route: vi.fn((method: string, path: string) => routes.push(`${method} ${path}`)) },
  } as unknown as ModuleContext;
  return { ctx, routes, jobs, notify };
}

describe('donations module', () => {
  it('has no slash command and registers the Ko-fi route and the announcement job', () => {
    const module = createDonationsModule();
    const { ctx, routes, jobs } = fakeCtx('kofi-token');
    module.register(ctx);
    expect(module.name).toBe('donations');
    expect(module.commands).toEqual([]);
    expect(routes).toEqual(['POST /webhooks/kofi']);
    expect(jobs).toEqual([ANNOUNCE_JOB]);
  });

  it('refuses to start without the Ko-fi token', () => {
    expect(() => createDonationsModule().register(fakeCtx(undefined).ctx)).toThrow(/KOFI_VERIFICATION_TOKEN/);
  });

  it('warns in #bot-log at startup when #supporters is missing', async () => {
    const module = createDonationsModule();
    const { ctx, notify } = fakeCtx('kofi-token', null);
    module.register(ctx);
    await module.onReady?.(ctx);
    expect(notify).toHaveBeenCalledWith(s.supportersMissingAtStartup);
  });

  it('says nothing at startup when #supporters exists', async () => {
    const module = createDonationsModule();
    const { ctx, notify } = fakeCtx('kofi-token');
    module.register(ctx);
    await module.onReady?.(ctx);
    expect(notify).not.toHaveBeenCalled();
  });
});
