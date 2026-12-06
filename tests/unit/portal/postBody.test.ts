import { describe, expect, it } from 'vitest';
import { postBody } from '../../../src/modules/portal/chat/draftWriter.ts';
import type { BridgeMessageRow } from '../../../src/modules/bridge/repo.ts';

const row = (id: number, over: Partial<BridgeMessageRow>): BridgeMessageRow =>
  ({
    id,
    status: 'sent',
    viaPortal: true,
    authorIdentityId: 'p1',
    authorDiscordId: null,
    content: `m${id}`,
    ...over,
  }) as BridgeMessageRow;

describe('postBody', () => {
  it('is the first message and the ones right after it by the same author', () => {
    const rows = [row(1, {}), row(2, {}), row(3, { authorIdentityId: 'p2' as never }), row(4, {})];
    expect(postBody(rows).map((r) => r.id)).toEqual([1, 2]);
  });

  it('tells a message of Discord from one of the portal, and skips what is not on Discord yet', () => {
    const discord = { viaPortal: false, authorIdentityId: 'p1' as never, authorDiscordId: '500' };
    const rows = [row(1, discord), row(2, { status: 'failed' }), row(3, discord), row(4, {})];
    expect(postBody(rows).map((r) => r.id)).toEqual([1, 3]);
    expect(postBody([])).toEqual([]);
  });
});
