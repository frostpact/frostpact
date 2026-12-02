import type { SseHub } from '../../../core/web/sse.ts';
import type { SessionDeps } from '../auth/session.ts';
import type { StaffAuth } from '../auth/staff.ts';
import type { AdminDeps } from '../deps.ts';
import type { MemberDirectory } from '../directory.ts';

/** What the route groups share, built once by createAdminApp. */
export interface AdminServices {
  deps: AdminDeps;
  staff: StaffAuth;
  session: SessionDeps;
  directory: MemberDirectory;
  hub: SseHub;
}
