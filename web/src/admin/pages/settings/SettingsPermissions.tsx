import { Check, Minus } from 'lucide-react';
import clsx from 'clsx';
import type { PermissionRow, StaffRole } from '@api/admin';
import { Card } from '@shared/ui';

const ROLES: { role: StaffRole; label: string }[] = [
  { role: 'R4', label: 'R4' },
  { role: 'R5', label: 'R5' },
  { role: 'admin', label: 'Admin' },
];

/** "Who can do what": the rules of the bot as the server evaluates them; the staff member's column stands out. */
export function SettingsPermissions({ role, rows }: { role: StaffRole; rows: PermissionRow[] }) {
  return (
    <Card title="Who can do what" subtitle="The same rules the bot applies. Your column is highlighted.">
      <div className="-mx-1">
        <table className="w-full text-sm">
          <thead>
            <tr className="text-left text-xs text-ink-muted">
              <th className="px-1 pb-2 font-medium">Action</th>
              {ROLES.map((r) => (
                <th
                  key={r.role}
                  className={clsx(
                    'w-[64px] px-1 pb-2 text-center font-display font-bold sm:w-24',
                    r.role === role && 'text-primary',
                  )}
                >
                  {r.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {rows.map((row) => (
              <tr key={row.action}>
                <td className="px-1 py-2.5 pr-3 align-top">
                  <span className="text-ink">{row.action}</span>
                  {row.note && <span className="block text-xs text-ink-muted">{row.note}</span>}
                </td>
                {ROLES.map((r) => {
                  const v = row.cells[r.role];
                  return (
                    <td
                      key={r.role}
                      className={clsx('px-1 py-2.5 text-center align-top', r.role === role && 'bg-accent-50')}
                    >
                      {typeof v === 'string' ? (
                        <span className="text-xs text-ink">{v}</span>
                      ) : v ? (
                        <>
                          <Check className="mx-auto h-4 w-4 text-success" aria-hidden />
                          <span className="sr-only">Allowed</span>
                        </>
                      ) : (
                        <>
                          <Minus className="mx-auto h-4 w-4 text-ink-faint" aria-hidden />
                          <span className="sr-only">Not allowed</span>
                        </>
                      )}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  );
}
