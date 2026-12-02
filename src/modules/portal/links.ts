import type { AuditLog } from '../../core/audit.ts';
import { ERROR_KEYS } from '../../core/errorKeys.ts';
import { UserFacingError } from '../../core/errors.ts';
import { mention, type IdentityId, type Person } from '../../core/identity/types.ts';
import type { LoginLinks } from '../../core/web/loginLinks.ts';
import { portalStrings } from './strings.ts';

export interface PortalLinkServiceDeps {
  links: LoginLinks;
  audit: AuditLog;
  /** PORTAL_PUBLIC_URL: the base of the link. */
  publicUrl: string;
  /** PORTAL_OPEN: a link created with the portal closed would not work. */
  open: boolean;
}

/** A personal link: from /portal, from the staff and after an add without Discord. */
export class PortalLinkService {
  private readonly deps: PortalLinkServiceDeps;

  constructor(deps: PortalLinkServiceDeps) {
    this.deps = deps;
  }

  /** The code never goes to the log, to the audit or to #bot-log: only the person who gets the link sees it. */
  async create(
    actor: { identityId: IdentityId },
    person: Person,
    allianceId: number | null,
    now = new Date(),
  ): Promise<{ url: string; expiresAt: Date }> {
    const { links, audit, publicUrl, open } = this.deps;
    if (!open) throw new UserFacingError(portalStrings.closed, { key: ERROR_KEYS.portalClosed });
    const { code, expiresAt } = await links.create(person.id, actor.identityId, now);
    await audit.record({
      actorId: actor.identityId,
      action: 'portal.link.created',
      target: mention(person),
      allianceId,
    });
    return { url: `${publicUrl}/auth/link/${code}`, expiresAt };
  }
}
