import type { IdentityId } from './identity/types.ts';
import type { Logger } from './logger.ts';

/** A field another module adds to /profile, e.g. the last gift codes. */
export interface ProfileField {
  name: string;
  value: string;
}

/** Null: nothing to show for this user. */
export type ProfileSection = (identityId: IdentityId) => Promise<ProfileField | null>;

/**
 * /profile belongs to the members module; the other modules add their fields here, so members does not depend on
 * them. A section that throws is logged and left out, and the profile still shows.
 */
export class ProfileSections {
  private readonly sections = new Map<string, ProfileSection>();

  add(module: string, section: ProfileSection): void {
    if (this.sections.has(module)) throw new Error(`Duplicate profile section: ${module}`);
    this.sections.set(module, section);
  }

  /** The fields of every section, in the order the modules added them. */
  async fields(identityId: IdentityId, logger: Logger): Promise<ProfileField[]> {
    const fields: ProfileField[] = [];
    for (const [module, section] of this.sections) {
      try {
        const field = await section(identityId);
        if (field) fields.push(field);
      } catch (err) {
        logger.warn({ err, module }, 'could not build a profile section');
      }
    }
    return fields;
  }
}
