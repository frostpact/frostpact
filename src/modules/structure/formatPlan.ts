import type { Alliance } from './allianceRepo.ts';
import type { ApplyReport } from './applier.ts';
import { describeOp } from './planner.ts';
import { structureStrings as s } from './strings.ts';
import type { Plan, PlanIssue } from './types.ts';

const LIMIT = 1900;

function clamp(text: string): string {
  return text.length <= LIMIT ? text : `${text.slice(0, LIMIT - 1)}…`;
}

function list(items: readonly string[], max = 10): string {
  const shown = items.slice(0, max).join(', ');
  return items.length > max ? `${shown} (+${items.length - max} more)` : shown;
}

function issueLines(issues: readonly PlanIssue[]): string[] {
  return [
    ...issues.filter((i) => i.blocking).map((i) => `⛔ ${i.message}`),
    ...issues.filter((i) => !i.blocking).map((i) => `⚠️ ${i.message}`),
  ];
}

export function formatPlan(plan: Plan, limit = 15): string {
  const lines = issueLines(plan.issues);
  if (plan.ops.length === 0) {
    lines.push(s.planUpToDate);
  } else {
    lines.push(s.planHeader(plan.ops.length));
    for (const op of plan.ops.slice(0, limit)) lines.push(`• ${describeOp(op)}`);
    if (plan.ops.length > limit) lines.push(s.planMore(plan.ops.length - limit));
  }
  if (plan.unmanaged.channels.length > 0) lines.push(s.unmanagedChannels(list(plan.unmanaged.channels)));
  if (plan.unmanaged.roles.length > 0) lines.push(s.unmanagedRoles(list(plan.unmanaged.roles)));
  return clamp(lines.join('\n'));
}

export function formatApplyResult(plan: Plan | null, report: ApplyReport): string {
  const head = report.error
    ? s.applyStopped(report.executed, report.total, report.error)
    : report.total === 0
      ? s.applyNothing
      : s.applyDone(report.executed);
  return clamp([head, ...issueLines(plan?.issues ?? [])].join('\n'));
}

export function formatAllianceList(alliances: readonly Alliance[]): string {
  if (alliances.length === 0) return s.noAlliances;
  return alliances
    .map(
      (a) =>
        `• **${a.tag}** — ${a.name} (${a.kind}, state ${a.kid})${a.status === 'archived' ? ' — archived' : ''}`,
    )
    .join('\n');
}

export function formatUptime(seconds: number): string {
  const d = Math.floor(seconds / 86_400);
  const h = Math.floor((seconds % 86_400) / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  return `${d}d ${h}h ${m}m`;
}
