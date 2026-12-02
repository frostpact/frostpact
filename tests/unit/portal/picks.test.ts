import { describe, expect, it } from 'vitest';
import { PeoplePicks } from '../../../src/modules/portal/people.ts';
import { testIdentity } from '../../helpers/people.ts';

const picks = new PeoplePicks(Buffer.alloc(32, 7));

describe('PeoplePicks', () => {
  it('opens what it sealed, for a person with Discord and one without', () => {
    const d = { kind: 'discord', id: '200000000000000002' } as const;
    const p = { kind: 'portal', id: testIdentity('ana') } as const;
    expect(picks.open(picks.seal(d))).toEqual(d);
    expect(picks.open(picks.seal(p))).toEqual(p);
  });

  it('gives tokens of one length whoever the person is, and a new token each time', () => {
    const long = picks.seal({ kind: 'discord', id: '200000000000000002' });
    const short = picks.seal({ kind: 'discord', id: '20000000000000002' });
    const portal = picks.seal({ kind: 'portal', id: testIdentity('ana') });
    expect(short.length).toBe(long.length);
    expect(portal.length).toBe(long.length);
    expect(picks.seal({ kind: 'discord', id: '200000000000000002' })).not.toBe(long);
  });

  it('gives null for a token that was altered, of another key, or empty', () => {
    const ref = { kind: 'discord', id: '200000000000000002' } as const;
    const token = picks.seal(ref);
    // A character in the middle of the data segment: the last base64url character carries padding bits.
    const [v, iv, tag, data] = token.split('.') as [string, string, string, string];
    const at = Math.floor(data.length / 2);
    const flipped = data.slice(0, at) + (data[at] === 'A' ? 'B' : 'A') + data.slice(at + 1);
    expect(picks.open([v, iv, tag, flipped].join('.'))).toBeNull();
    expect(new PeoplePicks(Buffer.alloc(32, 8)).open(token)).toBeNull();
    expect(picks.open('x')).toBeNull();
    expect(picks.open('')).toBeNull();
  });
});
