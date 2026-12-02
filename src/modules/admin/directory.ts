import { MembersBusyError } from '../../core/gateway/errors.ts';
import type { GuildGateway, MemberInfo } from '../../core/gateway/types.ts';
import { errorMessage, type Logger } from '../../core/logger.ts';
import { ApiError } from '../../core/web/errors.ts';
import { adminStrings } from './strings.ts';

/**
 * The server members at one moment: names, roles, presence, by the Discord id (the
 * snowflake, never an identity: a person without Discord is in no snapshot).
 */
export interface DirectorySnapshot {
  get(userId: string): MemberInfo | undefined;
  /** The display name in the server; null when the user is not in the server. */
  name(userId: string): string | null;
  inServer(userId: string): boolean;
  /** Holds the Diplomat role of the template. */
  isDiplomat(userId: string): boolean;
  /**
   * The users whose display name or username contains `query` (any case, accents ignored), bots left out: the names
   * that start with it first, then by display name; at most `limit`.
   */
  search(query: string, limit: number): MemberInfo[];
  /** The users with the Diplomat role, bots left out, by display name (any case, accents ignored). */
  diplomats(): MemberInfo[];
}

export interface MemberDirectoryOptions {
  gateway: () => GuildGateway;
  /** The id of the Diplomat role (setup.roleId('diplomat', null)); null before the setup. */
  diplomatRoleId: () => Promise<string | null>;
  logger: Logger;
  refreshMs?: number;
  now?: () => number;
}

/**
 * How long a caller waits for a new read of the server when there is a last one to give: discord.js waits up to 120 s
 * for the members, and Cloudflare answers 524 after 100 s without a byte.
 */
const READ_WAIT_MS = 8_000;

/** A read of the server: the members by id, the Diplomat role of that moment, and the snapshot built on them. */
interface Cached {
  at: number;
  members: ReadonlyMap<string, MemberInfo>;
  diplomat: string | null;
  snapshot: DirectorySnapshot;
}

/** The member with `role` held or not, whatever discord.js said. */
function withRole(member: MemberInfo, role: string, held: boolean): MemberInfo {
  const others = member.roleIds.filter((r) => r !== role);
  return { ...member, roleIds: held ? [...others, role] : others };
}

/** Lower case without accents: "Ñoño" and "nono" match. */
const fold = (text: string) => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

function build(members: ReadonlyMap<string, MemberInfo>, diplomat: string | null): DirectorySnapshot {
  const people = [...members.values()]
    .filter((m) => !m.bot)
    .map((m) => ({ info: m, name: fold(m.displayName), names: [fold(m.displayName), fold(m.username)] }));
  return {
    get: (id) => members.get(id),
    name: (id) => members.get(id)?.displayName ?? null,
    inServer: (id) => members.has(id),
    isDiplomat: (id) => diplomat !== null && (members.get(id)?.roleIds.includes(diplomat) ?? false),
    search: (query, limit) => {
      const q = fold(query.trim());
      if (q === '') return [];
      return people
        .map((p) => ({
          info: p.info,
          rank: p.names.some((n) => n.startsWith(q)) ? 0 : p.names.some((n) => n.includes(q)) ? 1 : 2,
        }))
        .filter((p) => p.rank < 2)
        .sort((a, b) => a.rank - b.rank || a.info.displayName.localeCompare(b.info.displayName))
        .slice(0, limit)
        .map((p) => p.info);
    },
    diplomats: () =>
      diplomat === null
        ? []
        : people
            .filter((p) => p.info.roleIds.includes(diplomat))
            .sort((a, b) => a.name.localeCompare(b.name) || a.info.id.localeCompare(b.info.id))
            .map((p) => p.info),
  };
}

/** No read of the server at all (before the first one, with Discord down): every user is named by id. */
export const EMPTY_SNAPSHOT: DirectorySnapshot = build(new Map(), null);

/**
 * The members of the server for the panel, read with gateway.listMembers({ allowCache: true }) at most once a minute
 * and one read at a time: names are read from Discord, never stored. With the full read refused
 * by a rate limit, the cache of discord.js answers when it has every member, otherwise the panel gets 503 starting.
 */
export class MemberDirectory {
  private readonly opts: Required<MemberDirectoryOptions>;
  private cached: Cached | null = null;
  /** Set by invalidate(): the next snapshot reads the server again, whatever the age of the last read. */
  private stale = false;
  private inflight: Promise<DirectorySnapshot> | null = null;
  /** invalidate() during the read in flight: what it brings back may be older than the change. */
  private invalidatedDuringRead = false;
  /** The members read again alone during the read in flight: newer than what that read brings back. */
  private readonly newer = new Map<string, MemberInfo | null>();
  /** The read in flight that already kept a caller waiting 8 s: the callers after it do not wait for it. */
  private late: Promise<DirectorySnapshot> | null = null;

  constructor(opts: MemberDirectoryOptions) {
    this.opts = { refreshMs: 60_000, now: Date.now, ...opts };
  }

  /** The last snapshot read, without waiting for Discord (the names of an answer); null before the first. */
  peek(): DirectorySnapshot | null {
    return this.cached?.snapshot ?? null;
  }

  /**
   * The members of the server, read again when the last read is older than a minute or after invalidate(). Every
   * caller shares the read in flight. When a read fails the last snapshot is given, with a warning in the log;
   * before the first one the error reaches the caller: a 503 `starting` with Retry-After when Discord asks to wait (the
   * panel asks again by itself), never a 500. With a last snapshot a caller waits at most 8 s: then it gets
   * that snapshot, with a warning, and the read in flight goes on and fills the cache when it ends. Once a read has
   * kept a caller waiting that long it is late: the callers after it get the last snapshot at once, without another
   * warning, until it ends.
   */
  async snapshot(): Promise<DirectorySnapshot> {
    const cached = this.cached;
    if (cached && !this.stale && this.opts.now() - cached.at < this.opts.refreshMs) return cached.snapshot;
    if (this.inflight === null) {
      const read: Promise<DirectorySnapshot> = this.load().finally(() => {
        if (this.inflight === read) this.inflight = null;
        if (this.late === read) this.late = null;
      });
      this.inflight = read;
    }
    if (cached === null) return this.inflight;
    if (this.late === this.inflight) return this.peek() ?? cached.snapshot;
    return this.withinWait(this.inflight, cached.snapshot);
  }

  /** The read in flight, or after READ_WAIT_MS the last snapshot (newer when a member was read alone meanwhile). */
  private async withinWait(
    read: Promise<DirectorySnapshot>,
    last: DirectorySnapshot,
  ): Promise<DirectorySnapshot> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<DirectorySnapshot>((resolve) => {
      timer = setTimeout(() => {
        // One warning per read: it is late now, and nobody waits for it again.
        if (this.late !== read) {
          this.late = read;
          this.opts.logger.warn('the server members did not arrive in time: the panel shows the last read');
        }
        resolve(this.peek() ?? last);
      }, READ_WAIT_MS);
    });
    try {
      return await Promise.race([read, late]);
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * After a change on Discord the panel cannot read alone: the next snapshot reads the server again. It does not
   * start a read: a read in flight is shared, and the one after it reads the server again.
   */
  invalidate(): void {
    this.stale = true;
    if (this.inflight !== null) this.invalidatedDuringRead = true;
  }

  /**
   * After the panel gave or took the Diplomat role of a member: that member alone is read
   * again, with gateway.getMember (the cache of discord.js, else the API), never the whole server, so the lists
   * show the change at once. discord.js updates its cached member only when the event of the change arrives, so the
   * role the bot just gave or took is set on what it gives. When the read fails the change is set on the member of
   * the last read (it worked on Discord) and the directory is marked stale: the next list reads the server again, the
   * answer of the action does not wait for it.
   */
  async diplomatChanged(discordUserId: string, on: boolean): Promise<void> {
    try {
      const [member, role] = await Promise.all([
        this.opts.gateway().getMember(discordUserId),
        this.opts.diplomatRoleId(),
      ]);
      this.put(discordUserId, member && role !== null ? withRole(member, role, on) : member);
    } catch (err) {
      // The reason only: a discord.js error carries the URL of its request, which names the member.
      this.opts.logger.warn(
        { reason: errorMessage(err) },
        'could not read a server member again: the next list reads the server',
      );
      const cached = this.cached;
      const known = cached?.members.get(discordUserId);
      if (known && cached?.diplomat) this.put(discordUserId, withRole(known, cached.diplomat, on));
      this.invalidate();
    }
  }

  /** One member as read now (null: no longer in the server), in the last read and over the read in flight. */
  private put(userId: string, member: MemberInfo | null): void {
    if (this.inflight !== null) this.newer.set(userId, member);
    const cached = this.cached;
    if (cached === null) return;
    const members = new Map(cached.members);
    if (member) members.set(userId, member);
    else members.delete(userId);
    this.cached = { ...cached, members, snapshot: build(members, cached.diplomat) };
  }

  private async load(): Promise<DirectorySnapshot> {
    this.invalidatedDuringRead = false;
    this.newer.clear();
    try {
      const [list, diplomat] = await Promise.all([
        // The cache of discord.js may answer a rate limited read: names to show, nothing acted on.
        this.opts.gateway().listMembers({ allowCache: true }),
        this.opts.diplomatRoleId(),
      ]);
      const members = new Map(list.map((m) => [m.id, m]));
      for (const [id, member] of this.newer) {
        if (member) members.set(id, member);
        else members.delete(id);
      }
      this.cached = { at: this.opts.now(), members, diplomat, snapshot: build(members, diplomat) };
      this.stale = this.invalidatedDuringRead;
      return this.cached.snapshot;
    } catch (err) {
      if (this.cached === null && err instanceof MembersBusyError) {
        throw new ApiError(503, 'starting', adminStrings.membersBusy, {
          retryAfter: Math.ceil(err.retryAfterMs / 1000),
        });
      }
      if (this.cached === null) throw err;
      this.opts.logger.warn(
        { reason: errorMessage(err) },
        'could not read the server members: the panel shows the last read',
      );
      return this.cached.snapshot;
    } finally {
      this.newer.clear();
    }
  }
}
