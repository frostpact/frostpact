import { describe, expect, it } from 'vitest';
import { historyRows, webcalUrl } from '@portal/lib/profileView';

const dots = [
  { name: 'A', startsAt: '2026-11-01T10:00:00Z', state: 'present' },
  { name: 'C', startsAt: '2026-11-20T10:00:00Z', state: 'absent' },
  { name: 'B', startsAt: '2026-11-10T10:00:00Z', state: 'maybe' },
];

describe('profileView', () => {
  it('webcalUrl swaps https for webcal', () => {
    expect(webcalUrl('https://p.test/cal/x.ics')).toBe('webcal://p.test/cal/x.ics');
  });

  it('historyRows puts the newest first and keeps max', () => {
    expect(historyRows(dots, 2).map((d) => d.name)).toEqual(['C', 'B']);
  });

  it('historyRows keeps all with null and does not change the input', () => {
    expect(historyRows(dots, null).map((d) => d.name)).toEqual(['C', 'B', 'A']);
    expect(dots[0]!.name).toBe('A');
  });
});
