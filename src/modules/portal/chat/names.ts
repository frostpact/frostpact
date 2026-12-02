import type { Db } from '../../../core/db/client.ts';
import type { GuildGateway, MemberInfo, PermissionView } from '../../../core/gateway/types.ts';
import type { IdentityRepo } from '../../../core/identity/identityRepo.ts';
import type { BridgeMessageRow } from '../../bridge/repo.ts';
import { readPeople } from '../../admin/read/people.ts';
import type { PortalAuthor, PortalNames } from '../api/types.ts';

/** The most people one answer names: a text of 2000 characters holds about 95 mentions, and nothing asks Discord. */
export const MAX_NAMED = 100;

const USER = /<@!?(\d{17,20})>/g;
const ROLE = /<@&(\d{1,20})>/g;
const CHANNEL = /<#(\d{1,20})>/g;

export interface NamesDeps {
  db: Db;
  gateway: () => GuildGateway;
  identities: IdentityRepo;
  now: () => Date;
}

/** The text of a message that can name people, roles and channels: the content and what the cards say. */
function textsOf(row: BridgeMessageRow): string[] {
  return [
    row.content,
    ...row.embeds.flatMap((e) => [e.title ?? '', e.description ?? '', ...e.fields.map((f) => f.value)]),
  ];
}

/** Who wrote a message and the names its mentions show. */
export class ChatNames {
  private readonly deps: NamesDeps;

  constructor(deps: NamesDeps) {
    this.deps = deps;
  }

  /** A member of the server as the gateway holds it: never a request to Discord. Null: not known. */
  member(userId: string): MemberInfo | null {
    try {
      return this.deps.gateway().cachedMember(userId);
    } catch {
      return null;
    }
  }

  /** The author of every row (by row id) and the names of the mentions of their texts. */
  async of(
    rows: readonly BridgeMessageRow[],
    view: PermissionView,
    /** The channels a name may be given for: the reader sees them (a `<#id>` of a hidden channel names nothing). */
    canSeeChannel: (channelId: string) => boolean = () => false,
  ): Promise<{ authors: Map<number, PortalAuthor>; names: PortalNames }> {
    const people = await readPeople(
      this.deps,
      rows.filter((r) => r.viaPortal).map((r) => r.authorIdentityId),
    );
    const userIds = new Set<string>();
    for (const row of rows) {
      if (row.viaPortal) {
        const sf = row.authorIdentityId === null ? null : people.get(row.authorIdentityId)?.discordUserId;
        if (sf) userIds.add(sf);
      } else if (row.authorName === null && row.authorDiscordId !== null) {
        userIds.add(row.authorDiscordId);
      }
    }
    // The users the texts mention, each once and at most MAX_NAMED of them.
    const mentioned = new Set<string>();
    for (const row of rows) {
      for (const text of textsOf(row)) {
        for (const m of text.matchAll(USER)) if (mentioned.size < MAX_NAMED) mentioned.add(m[1] ?? '');
      }
    }
    for (const id of mentioned) userIds.add(id);
    const infos = new Map<string, MemberInfo | null>([...userIds].map((id) => [id, this.member(id)]));

    const authors = new Map<number, PortalAuthor>();
    for (const row of rows) {
      if (row.viaPortal) {
        const person = row.authorIdentityId === null ? undefined : people.get(row.authorIdentityId);
        const info = person?.discordUserId ? (infos.get(person.discordUserId) ?? null) : null;
        authors.set(row.id, {
          id: row.authorIdentityId,
          kind: 'portal',
          discord: person?.discordUserId != null,
          name: info?.displayName ?? person?.nickname ?? null,
        });
      } else if (row.authorName !== null) {
        authors.set(row.id, { id: null, name: row.authorName, kind: 'webhook', discord: false });
      } else if (row.authorDiscordId !== null) {
        const info = infos.get(row.authorDiscordId) ?? null;
        authors.set(row.id, {
          id: row.authorIdentityId,
          name: info?.displayName ?? null,
          kind: info?.bot || row.authorDiscordId === view.bot.id ? 'bot' : 'discord',
          discord: true,
        });
      } else {
        authors.set(row.id, { id: row.authorIdentityId, name: null, kind: 'discord', discord: false });
      }
    }

    const names: PortalNames = { users: {}, roles: {}, channels: {} };
    for (const row of rows) {
      for (const text of textsOf(row)) {
        for (const m of text.matchAll(USER)) {
          const name = mentioned.has(m[1] ?? '') ? infos.get(m[1] ?? '')?.displayName : undefined;
          if (name !== undefined) names.users[m[1] ?? ''] = name;
        }
        for (const m of text.matchAll(ROLE)) {
          const name = view.roles.get(m[1] ?? '')?.name;
          if (name !== undefined) names.roles[m[1] ?? ''] = name;
        }
        for (const m of text.matchAll(CHANNEL)) {
          const name = canSeeChannel(m[1] ?? '') ? view.channels.get(m[1] ?? '')?.name : undefined;
          if (name !== undefined) names.channels[m[1] ?? ''] = name;
        }
      }
    }
    return { authors, names };
  }

  /**
   * A text for the translator: the names instead of `<@id>`, `<@&id>` and `<#id>`, so the model never sees an id.
   * From the cache of the gateway only (never a request to Discord); what is not known is a plain "@user", "@role" or
   * "#channel", and so is a channel the reader does not see.
   */
  async plain(content: string, canSeeChannel: (channelId: string) => boolean = () => false): Promise<string> {
    const view = await this.deps.gateway().permissionView();
    return content
      .replace(USER, (_m, id: string) => `@${this.member(id)?.displayName ?? 'user'}`)
      .replace(ROLE, (_m, id: string) => `@${view.roles.get(id)?.name ?? 'role'}`)
      .replace(
        CHANNEL,
        (_m, id: string) => `#${(canSeeChannel(id) ? view.channels.get(id)?.name : undefined) ?? 'channel'}`,
      );
  }
}
