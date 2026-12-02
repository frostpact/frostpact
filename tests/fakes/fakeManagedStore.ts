import { refId, type ManagedObject, type ManagedStore, type ObjectRef } from '../../src/core/managed.ts';

export class FakeManagedStore implements ManagedStore {
  readonly rows: ManagedObject[] = [];

  async list(): Promise<ManagedObject[]> {
    return this.rows.map((r) => ({ ...r }));
  }

  async find(ref: ObjectRef): Promise<ManagedObject | null> {
    const row = this.rows.find((r) => refId(r) === refId(ref));
    return row ? { ...row } : null;
  }

  async findByDiscordId(discordId: string): Promise<ManagedObject | null> {
    const row = this.rows.find((r) => r.discordId === discordId);
    return row ? { ...row } : null;
  }

  async upsert(obj: ManagedObject): Promise<void> {
    const i = this.rows.findIndex((r) => refId(r) === refId(obj));
    if (i >= 0) this.rows[i] = { ...obj };
    else this.rows.push({ ...obj });
  }
}
