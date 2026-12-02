import { eq, inArray } from 'drizzle-orm';
import type { Db } from '../../../core/db/client.ts';
import { identities, members } from '../../../core/db/schema.ts';
import { canAssignDiplomat, type Actor } from '../../../core/permissions.ts';
import type { Alliance as BotAlliance } from '../../structure/allianceRepo.ts';
import type { DiplomatRow, DiplomatsPage } from '../api/types.ts';
import type { DirectorySnapshot } from '../directory.ts';
import { adminStrings as s } from '../strings.ts';
import { no, OK } from '../verdicts.ts';

/**
 * Every user of the server with the Diplomat role, of any alliance or none, for all the
 * staff; the registration of each one from a single read of the members; `assign` is the rule of /member diplomat.
 */
export class DiplomatsReader {
  private readonly db: Db;

  constructor(deps: { db: Db }) {
    this.db = deps.db;
  }

  async read(
    actor: Actor,
    alliances: readonly BotAlliance[],
    dir: DirectorySnapshot,
  ): Promise<DiplomatsPage> {
    const people = dir.diplomats();
    const rows =
      people.length === 0
        ? []
        : await this.db
            .select({
              discordUserId: identities.discordUserId,
              status: members.status,
              allianceId: members.allianceId,
            })
            .from(members)
            .innerJoin(identities, eq(identities.id, members.identityId))
            .where(
              inArray(
                identities.discordUserId,
                people.map((p) => p.id),
              ),
            );
    // By the Discord id: a Diplomat is a user of the server (DiplomatRow.id stays the snowflake).
    const registered = new Map(rows.map((r) => [r.discordUserId, r]));
    const tags = new Map(alliances.map((a) => [a.id, a.tag]));
    const diplomats = people.map((p): DiplomatRow => {
      const member = registered.get(p.id);
      const tag = member?.status === 'approved' ? tags.get(member.allianceId) : undefined;
      return {
        id: p.id,
        discordName: p.displayName,
        username: p.username,
        memberStatus: member?.status ?? null,
        alliance: member && tag !== undefined ? { id: String(member.allianceId), tag } : null,
      };
    });
    return { diplomats, assign: canAssignDiplomat(actor) ? OK : no(s.diplomatR5) };
  }
}
