import { describe, expect, it } from 'vitest';
import { loadConfig } from '../../../src/core/config.ts';
import { main } from '../../../src/tools/vapidGenerate.ts';

const base = {
  DISCORD_TOKEN: 'token',
  GUILD_ID: '123456789012345678',
  ADMIN_ROLE_ID: '223456789012345678',
  DATABASE_URL: 'postgres://frostpact:frostpact@localhost:5432/frostpact',
  WHITEOUTSTATS_API_KEY: 'wos_test',
  ANTHROPIC_API_KEY: 'sk-ant-test',
};

function sink(isTTY: boolean) {
  const chunks: string[] = [];
  return { isTTY, write: (s: string) => (chunks.push(s), true), text: () => chunks.join('') };
}

describe('vapid:generate', () => {
  it('refuses a terminal: nothing written, and the message holds no key line', () => {
    const out = sink(true);
    const err = sink(false);
    expect(main(out, err)).toBe(1);
    expect(out.text()).toBe('');
    expect(err.text()).not.toBe('');
    expect(err.text()).not.toContain('VAPID_PRIVATE_KEY=');
  });

  it('writes the two lines into a file or a pipe, and the config reads them back', () => {
    const out = sink(false);
    const err = sink(false);
    expect(main(out, err)).toBe(0);
    expect(err.text()).toBe('');
    const lines = out.text().trimEnd().split('\n');
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatch(/^VAPID_PUBLIC_KEY=[A-Za-z0-9_-]{87}$/);
    expect(lines[1]).toMatch(/^VAPID_PRIVATE_KEY=[A-Za-z0-9_-]{43}$/);
    const publicKey = (lines[0] ?? '').slice('VAPID_PUBLIC_KEY='.length);
    const privateKey = (lines[1] ?? '').slice('VAPID_PRIVATE_KEY='.length);
    const config = loadConfig({ ...base, VAPID_PUBLIC_KEY: publicKey, VAPID_PRIVATE_KEY: privateKey });
    expect(config.vapid).toEqual({ publicKey, privateKey });
  });
});
