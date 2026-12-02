import { Navigate, Outlet } from 'react-router-dom';
import { PowerOff } from 'lucide-react';
import { useScope } from '@admin/lib/scope';
import type { RouteModule } from '@admin/routes';
import { EmptyState } from '@shared/ui';

export const MODULE_OFF = 'This part of the bot is turned off.';

/**
 * The pages of a part of the bot or of the Admins: with the module off they show what the
 * server would answer (404 `This part of the bot is turned off.`), an R4/R5 on a page of the Admins goes back to the
 * Overview. The menu does not offer them in the first place.
 */
export function RouteGate({ module, adminOnly = false }: { module?: RouteModule; adminOnly?: boolean }) {
  const { me } = useScope();
  if (adminOnly && me.role !== 'admin') return <Navigate to="/overview" replace />;
  if (module !== undefined && !me.modules[module]) {
    return (
      <div className="card">
        <EmptyState
          icon={PowerOff}
          title={MODULE_OFF}
          text="An Admin can turn it on in the configuration of the bot."
        />
      </div>
    );
  }
  return <Outlet />;
}
export default RouteGate;
