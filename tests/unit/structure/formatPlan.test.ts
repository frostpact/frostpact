import { describe, expect, it } from 'vitest';
import {
  formatAllianceList,
  formatApplyResult,
  formatPlan,
  formatUptime,
} from '../../../src/modules/structure/formatPlan.ts';
import type { Plan, PlanOp } from '../../../src/modules/structure/types.ts';

const role = (n: number): PlanOp => ({
  op: 'create_role',
  ref: { kind: 'role', key: `r${n}`, allianceId: null },
  name: `R${n}`,
  permissions: 0n,
});
const plan = (over: Partial<Plan> = {}): Plan => ({
  ops: [],
  issues: [],
  unmanaged: { channels: [], roles: [] },
  ...over,
});

describe('formatPlan', () => {
  it('says when nothing has to change', () => {
    expect(formatPlan(plan())).toBe('✅ The server matches the template. Nothing to do.');
  });
  it('lists issues first, then a capped list of changes', () => {
    const text = formatPlan(
      plan({
        ops: [role(1), role(2), role(3)],
        issues: [
          { blocking: true, message: 'Bad' },
          { blocking: false, message: 'Meh' },
        ],
      }),
      2,
    );
    expect(text.split('\n')).toEqual([
      '⛔ Bad',
      '⚠️ Meh',
      '**3 change(s) planned:**',
      '• create role "R1"',
      '• create role "R2"',
      '…and 1 more',
    ]);
  });
  it('summarises unmanaged objects and stays under the Discord limit', () => {
    const many = Array.from({ length: 400 }, (_, i) => `channel-${i}`);
    const text = formatPlan(plan({ unmanaged: { channels: many, roles: ['Old'] } }));
    expect(text).toContain('channel-0, channel-1');
    expect(text).toContain('(+390 more)');
    expect(text).toContain('Roles not in the template (left untouched): Old');
    expect(text.length).toBeLessThanOrEqual(1900);
  });
});

describe('formatApplyResult', () => {
  it('reports errors, no-ops and successes', () => {
    expect(formatApplyResult(null, { executed: 2, total: 5, error: 'boom' })).toMatch(
      /^⛔ Stopped after 2\/5/,
    );
    expect(formatApplyResult(null, { executed: 0, total: 0, error: null })).toMatch(/Nothing to do/);
    expect(
      formatApplyResult(plan({ issues: [{ blocking: false, message: 'Meh' }] }), {
        executed: 3,
        total: 3,
        error: null,
      }),
    ).toBe('✅ Applied 3 change(s).\n⚠️ Meh');
  });
});

describe('formatAllianceList and formatUptime', () => {
  it('formats alliances', () => {
    expect(formatAllianceList([])).toBe('No alliances yet. Add one with /alliance add.');
    expect(
      formatAllianceList([
        { id: 1, tag: 'ELM', name: 'Elmwood', kind: 'main', kid: 1234, status: 'active' },
        { id: 2, tag: 'OLD', name: 'Old one', kind: 'sister', kid: 1234, status: 'archived' },
      ]),
    ).toBe('• **ELM** — Elmwood (main, state 1234)\n• **OLD** — Old one (sister, state 1234) — archived');
  });
  it('formats uptime', () => {
    expect(formatUptime(90_061)).toBe('1d 1h 1m');
  });
});
