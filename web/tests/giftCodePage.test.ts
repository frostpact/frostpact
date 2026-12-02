import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, expect, it } from 'vitest';
import type { GiftCodeDetail, GiftCodeStatus, Me } from '@api/admin';
import { GiftCodeDetailView } from '@admin/pages/giftcodes/GiftCodePage';
import { MeContext } from '@admin/lib/scope';

const counts = { success: 0, already_claimed: 0, failed: 0, skipped: 0, pending: 0, total: 0 };

function detail(status: GiftCodeStatus): GiftCodeDetail {
  return {
    code: {
      code: 'FROST2611',
      source: 'auto',
      addedBy: null,
      status,
      firstSeenAt: '2026-11-01T10:00:00.000Z',
      validatedAt: null,
      counts,
      hidden: 0,
    },
    redemptions: [],
    queue: { paused: false, pausedAt: null, pausedReason: null, sourceFailures: 0, nextSourceReadAt: null },
  };
}

function render(redeem: boolean, status: GiftCodeStatus) {
  const me = {
    role: 'admin',
    alliance: null,
    scope: { all: true, allianceIds: [] },
    modules: {
      events: true,
      giftcodes: true,
      giftcodeRedeem: redeem,
      donations: true,
      portal: true,
      chat: true,
    },
  } as unknown as Me;
  return renderToStaticMarkup(
    createElement(
      QueryClientProvider,
      { client: new QueryClient() },
      createElement(
        MemoryRouter,
        { initialEntries: ['/gift-codes/FROST2611'] },
        createElement(
          MeContext.Provider,
          { value: me },
          createElement(GiftCodeDetailView, { detail: detail(status) }),
        ),
      ),
    ),
  );
}

describe('the page of a gift code without GIFTCODE_SIGN_KEY', () => {
  const html = render(false, 'validating');
  it('does not say that the code is being checked', () => {
    expect(html).not.toContain('Checking');
    expect(html).not.toMatch(/canary/i);
    expect(html).toContain('Posted');
  });
  it('shows no table of redemptions and says where the code was posted', () => {
    expect(html).not.toContain('<table');
    expect(html).not.toContain('Results by account');
    expect(html).toContain('Posted in #gift-codes.');
  });
});

describe('the page of a gift code with the key', () => {
  const html = render(true, 'validating');
  it('keeps the check on the canary account and the table', () => {
    expect(html).toContain('Checking');
    expect(html).toContain('Checking it on the canary account');
    expect(html).toContain('Results by account');
    expect(html).toContain('The canary account is checking this code.');
    expect(html).not.toContain('Posted in #gift-codes.');
  });
});
