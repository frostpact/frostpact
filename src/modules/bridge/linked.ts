import type { IdentityId } from '../../core/identity/types.ts';
import type { BridgeRepo, PortalChannelRow } from './repo.ts';

export interface LinkedPlace {
  kind: PortalChannelRow['kind'];
  /** The forum of a thread of #suggestions; null for a channel and for the row of the forum itself. */
  parentId: string | null;
}

/**
 * The places of the portal in memory: every row of portal_channels with its kind, and the people without Discord of each
 * channel of a ticket. The gateway events of the whole server are dropped against it,
 * and the permission checks of the tickets and the threads read it without a query.
 */
export class LinkedChannels {
  private readonly repo: BridgeRepo;
  private places = new Map<string, LinkedPlace>();
  private people = new Map<string, Set<IdentityId>>();

  constructor(repo: BridgeRepo) {
    this.repo = repo;
  }

  has(channelId: string): boolean {
    return this.places.has(channelId);
  }

  place(channelId: string): LinkedPlace | null {
    return this.places.get(channelId) ?? null;
  }

  ids(): string[] {
    return [...this.places.keys()];
  }

  /** The posts of a forum in the portal, from memory: the counts of the Chat read them for every forum at every list. */
  threadsOf(forumId: string): string[] {
    const out: string[] = [];
    for (const [id, place] of this.places) if (place.parentId === forumId) out.push(id);
    return out;
  }

  add(channelId: string, place: LinkedPlace = { kind: 'linked', parentId: null }): void {
    this.places.set(channelId, place);
  }

  delete(channelId: string): void {
    this.places.delete(channelId);
    this.people.delete(channelId);
  }

  isParticipant(channelId: string, identityId: IdentityId): boolean {
    return this.people.get(channelId)?.has(identityId) ?? false;
  }

  setParticipants(channelId: string, ids: readonly IdentityId[]): void {
    this.people.set(channelId, new Set(ids));
  }

  /** After a person was added to the ticket of this channel (the notice `ticket.added`). */
  async syncParticipants(channelId: string): Promise<void> {
    this.setParticipants(
      channelId,
      (await this.repo.ticketPeopleWithoutDiscord(channelId)).map((r) => r.identityId),
    );
  }

  /** Reads the places and the people of the tickets again from the database. */
  async refresh(): Promise<void> {
    const rows = await this.repo.allChannels();
    this.places = new Map(rows.map((r) => [r.channelId, { kind: r.kind, parentId: r.parentId }]));
    const people = new Map<string, Set<IdentityId>>();
    for (const { channelId, identityId } of await this.repo.ticketPeopleWithoutDiscord()) {
      people.set(channelId, (people.get(channelId) ?? new Set()).add(identityId));
    }
    this.people = people;
  }
}
