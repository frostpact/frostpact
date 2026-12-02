import { describe, expect, it } from 'vitest';
import { offersPush, type StatusView } from '@portal/lib/status';

const views: Record<StatusView['kind'], StatusView> = {
  pending: { kind: 'pending', alliance: 'ELM' },
  rejected: { kind: 'rejected', alliance: 'ELM', reason: null, retryAt: null },
  left: { kind: 'left', alliance: 'ELM' },
  none: { kind: 'none' },
};

describe('offersPush', () => {
  it('is for a waiting request without Discord', () => {
    expect(offersPush(views.pending, { hasDiscord: false })).toBe(true);
  });
  it('is not for a waiting request with Discord', () => {
    expect(offersPush(views.pending, { hasDiscord: true })).toBe(false);
  });
  it.each(['rejected', 'left', 'none'] as const)('is not for %s', (kind) => {
    expect(offersPush(views[kind], { hasDiscord: false })).toBe(false);
  });
});
