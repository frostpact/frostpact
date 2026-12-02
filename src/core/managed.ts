import { and, eq, isNull } from 'drizzle-orm';
import type { Db } from './db/client.ts';
import { managedObjects } from './db/schema.ts';

export type ObjectKind = 'role' | 'category' | 'channel' | 'panel';

export interface ObjectRef {
  kind: ObjectKind;
  key: string;
  allianceId: number | null;
}

export interface ManagedObject extends ObjectRef {
  discordId: string;
  /** Only for panels: the channel holding the message. */
  channelId: string | null;
}

export interface ManagedStore {
  list(): Promise<ManagedObject[]>;
  find(ref: ObjectRef): Promise<ManagedObject | null>;
  findByDiscordId(discordId: string): Promise<ManagedObject | null>;
  upsert(obj: ManagedObject): Promise<void>;
}

export function refId(ref: ObjectRef): string {
  return `${ref.kind}:${ref.key}:${ref.allianceId ?? '-'}`;
}

export class DrizzleManagedStore implements ManagedStore {
  private readonly db: Db;

  constructor(db: Db) {
    this.db = db;
  }

  async list(): Promise<ManagedObject[]> {
    return (await this.db.select().from(managedObjects)).map(toManaged);
  }

  async find(ref: ObjectRef): Promise<ManagedObject | null> {
    const alliance =
      ref.allianceId === null
        ? isNull(managedObjects.allianceId)
        : eq(managedObjects.allianceId, ref.allianceId);
    const [row] = await this.db
      .select()
      .from(managedObjects)
      .where(and(eq(managedObjects.kind, ref.kind), eq(managedObjects.key, ref.key), alliance))
      .limit(1);
    return row ? toManaged(row) : null;
  }

  async findByDiscordId(discordId: string): Promise<ManagedObject | null> {
    const [row] = await this.db
      .select()
      .from(managedObjects)
      .where(eq(managedObjects.discordId, discordId))
      .limit(1);
    return row ? toManaged(row) : null;
  }

  async upsert(obj: ManagedObject): Promise<void> {
    await this.db
      .insert(managedObjects)
      .values({
        kind: obj.kind,
        key: obj.key,
        allianceId: obj.allianceId,
        discordId: obj.discordId,
        channelId: obj.channelId,
      })
      .onConflictDoUpdate({
        target: [managedObjects.kind, managedObjects.key, managedObjects.allianceId],
        set: { discordId: obj.discordId, channelId: obj.channelId },
      });
  }
}

function toManaged(row: typeof managedObjects.$inferSelect): ManagedObject {
  return {
    kind: row.kind,
    key: row.key,
    allianceId: row.allianceId,
    discordId: row.discordId,
    channelId: row.channelId,
  };
}
