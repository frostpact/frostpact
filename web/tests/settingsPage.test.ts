import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, expect, it } from 'vitest';
import type { Me } from '@api/admin';
import { MeContext } from '@admin/lib/scope';
import SettingsPage from '@admin/pages/settings/SettingsPage';

/** Settings for a staff member whose session ends at `sessionExpiresAt` (null: a hosting platform signs them in). */
function render(sessionExpiresAt: string | null): string {
  const me = {
    subject: { kind: 'discord', id: '200000000000000003' },
    discordName: 'Dax',
    username: 'dax',
    role: 'R4',
    alliance: { id: '1', tag: 'ELM', name: 'Elm' },
    scope: { all: false, allianceIds: ['1'] },
    modules: {
      events: true,
      giftcodes: true,
      giftcodeRedeem: true,
      donations: true,
      portal: true,
      chat: true,
    },
    sessionExpiresAt,
  } as unknown as Me;
  return renderToStaticMarkup(
    createElement(
      QueryClientProvider,
      { client: new QueryClient() },
      createElement(
        MemoryRouter,
        { initialEntries: ['/settings'] },
        createElement(MeContext.Provider, { value: me }, createElement(SettingsPage)),
      ),
    ),
  );
}

describe('Settings', () => {
  it('offers Sign out everywhere when the panel has sessions of its own', () => {
    const html = render('2026-12-11T12:00:00.000Z');
    expect(html).toContain('Session ends');
    expect(html).toContain('Sign out everywhere');
  });

  it('has only Sign out when a hosting platform signs the staff in: there are no sessions to end here', () => {
    const html = render(null);
    expect(html).not.toContain('Session ends');
    expect(html).not.toContain('everywhere');
    expect(html).toContain('Sign out');
  });
});
