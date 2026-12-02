import { asc, eq } from 'drizzle-orm';
import type { Db } from '../../core/db/client.ts';
import { alliances } from '../../core/db/schema.ts';
import { UserFacingError } from '../../core/errors.ts';
import { structureStrings } from './strings.ts';

export type AllianceKind = 'main' | 'sister' | 'academy';

export interface Alliance {
  id: number;
  tag: string;
  name: string;
  kind: AllianceKind;
  kid: number;
  status: 'active' | 'archived';
}

export interface NewAlliance {
  tag: string;
  name: string;
  kind: AllianceKind;
  kid: number;
}

export class AllianceRepo {
  private readonly db: Db;

  constructor(db: Db) {
    this.db = db;
  }

  async list(): Promise<Alliance[]> {
    return (await this.db.select().from(alliances).orderBy(asc(alliances.id))).map(toAlliance);
  }

  async listActive(): Promise<Alliance[]> {
    return (await this.list()).filter((a) => a.status === 'active');
  }

  async findById(id: number): Promise<Alliance | null> {
    const [row] = await this.db.select().from(alliances).where(eq(alliances.id, id));
    return row ? toAlliance(row) : null;
  }

  async findByTag(tag: string): Promise<Alliance | null> {
    const [row] = await this.db.select().from(alliances).where(eq(alliances.tag, tag.toUpperCase()));
    return row ? toAlliance(row) : null;
  }

  async findMain(): Promise<Alliance | null> {
    return (await this.listActive()).find((a) => a.kind === 'main') ?? null;
  }

  async create(input: NewAlliance): Promise<Alliance> {
    const tag = input.tag.toUpperCase();
    if (await this.findByTag(tag)) throw new UserFacingError(structureStrings.allianceExists(tag));
    const [row] = await this.db
      .insert(alliances)
      .values({ ...input, tag })
      .returning();
    if (!row) throw new Error('alliance insert returned no row');
    return toAlliance(row);
  }

  async archive(id: number): Promise<void> {
    await this.db.update(alliances).set({ status: 'archived' }).where(eq(alliances.id, id));
  }
}

function toAlliance(row: typeof alliances.$inferSelect): Alliance {
  return { id: row.id, tag: row.tag, name: row.name, kind: row.kind, kid: row.kid, status: row.status };
}
