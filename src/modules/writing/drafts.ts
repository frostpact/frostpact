import { eq, lt } from 'drizzle-orm';
import type { Db } from '../../core/db/client.ts';
import { writingDrafts, type WritingDraftPayload } from '../../core/db/schema.ts';
import type { IdentityId } from '../../core/identity/types.ts';
import type { WritingKind } from '../../adapters/writing.ts';

/** A draft stays this long, then the hourly job deletes it. */
export const DRAFT_TTL_MS = 24 * 3_600_000;

export type WritingOrigin = 'portal' | 'draft';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface DraftRow {
  id: string;
  identityId: IdentityId;
  kind: WritingKind;
  origin: WritingOrigin;
  forumId: string;
  postId: string | null;
  payload: WritingDraftPayload;
  callId: number | null;
  createdAt: Date;
  expiresAt: Date;
  publishedPostId: string | null;
}

/** A new draft: its id is chosen before the call is recorded, so the row of ai_calls names it. */
export type NewDraft = Omit<DraftRow, 'expiresAt' | 'publishedPostId'>;

/** The drafts of the writing help in the database. */
export class WritingDrafts {
  private readonly db: Db;

  constructor(db: Db) {
    this.db = db;
  }

  async create(d: NewDraft): Promise<DraftRow> {
    const [row] = await this.db
      .insert(writingDrafts)
      .values({ ...d, expiresAt: new Date(d.createdAt.getTime() + DRAFT_TTL_MS) })
      .returning();
    if (!row) throw new Error('writing draft not written');
    return row;
  }

  /** A draft by id, whoever made it and however old; null for an id that is not a uuid or not there. */
  async get(id: string): Promise<DraftRow | null> {
    if (!UUID.test(id)) return null;
    const [row] = await this.db.select().from(writingDrafts).where(eq(writingDrafts.id, id));
    return row ?? null;
  }

  async markPublished(id: string, postId: string): Promise<void> {
    await this.db.update(writingDrafts).set({ publishedPostId: postId }).where(eq(writingDrafts.id, id));
  }

  /** The hourly job: the drafts past their time. */
  async purge(now: Date): Promise<number> {
    const gone = await this.db
      .delete(writingDrafts)
      .where(lt(writingDrafts.expiresAt, now))
      .returning({ id: writingDrafts.id });
    return gone.length;
  }

  /** Delete my data and /unregister. */
  async eraseUser(identityId: IdentityId): Promise<void> {
    await this.db.delete(writingDrafts).where(eq(writingDrafts.identityId, identityId));
  }
}
