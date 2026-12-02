import { createContext, useContext } from 'react';
import type { Alliance, Me } from '@api/admin';
import { useAlliances } from '@admin/api/queries';

/**
 * The staff member of the session, given by RequireSession once /me answered. The pages read it from here, not from
 * the cache: Sign out and a 401 empty the cache while the browser goes to Sign in, and a page that renders again in
 * that moment (the "Saving…" of the top bar, a refused query) keeps the staff member it had.
 */
export const MeContext = createContext<Me | null>(null);

/** What the staff member sees: read from /me, the server applies the same rule. */
export function useScope() {
  const me = useContext(MeContext);
  if (me === null) throw new Error('useScope is only for the pages under RequireSession');
  const all = useAlliances().data ?? [];
  const ids = new Set(me.scope.allianceIds);
  const alliances: Alliance[] = all.filter((a) => ids.has(a.id));
  const byId = new Map(all.map((a) => [a.id, a]));
  return {
    me,
    admin: me.role === 'admin',
    alliances,
    alliance: (id: string | null) => (id === null ? undefined : byId.get(id)),
    inScope: (allianceId: string | null) => (allianceId === null ? me.scope.all : ids.has(allianceId)),
  };
}

/** "R4 · ABC" or "Admin". */
export function roleLine(me: Me): string {
  if (me.role === 'admin') return 'Admin';
  return `${me.role} · ${me.alliance?.tag ?? '?'}`;
}
