import { UserFacingError } from '../../core/errors.ts';
import { bestEffort } from '../../core/bestEffort.ts';
import { mention, type IdentityId } from '../../core/identity/types.ts';
import type { Actor } from '../../core/permissions.ts';
import type { ProfileField } from '../../core/profileSections.ts';
import { coreStrings } from '../../core/strings.ts';
import { plain } from '../../core/text.ts';
import { membersStrings } from '../members/strings.ts';
import type { GiftcodesDeps } from './deps.ts';
import { MAX_NEW_CODES_PER_POLL, POLL_EVERY_MIN, PROFILE_CODES, SOURCE_DOWN_AFTER } from './limits.ts';
import { REDEEM_JOB } from './redeemWorker.ts';
import { postedMessage, profileField } from './render.ts';
import { backfillSince, canAddCodes, parseCode } from './rules.ts';
import { giftcodesStrings as s } from './strings.ts';
import type { GiftCodeRow } from './types.ts';

/** Reads the automatic source. */
export const POLL_JOB = 'giftcodes.poll_source';
export const POLL_EVERY_MS = POLL_EVERY_MIN * 60_000;

/** The answer to /giftcode add and the form: a new code (and whether the queue is paused), or the known one. */
export type AddResult =
  { added: true; code: GiftCodeRow; paused: boolean } | { added: false; code: GiftCodeRow };

/** What people do with gift codes, and the automatic source. */
export class GiftCodeService {
  private readonly deps: GiftcodesDeps;

  constructor(deps: GiftcodesDeps) {
    this.deps = deps;
  }

  /** Automatic redemption runs: GIFTCODE_SIGN_KEY gave the client of the game. */
  redeems(): boolean {
    return this.deps.redeemer !== null;
  }

  /**
   * Asks the scheduler to run the queue job now; nothing is added while one is waiting or running (dedupe key), and
   * the job asks to run again while it has work. A wake that arrives while a run is finishing can be dropped (the
   * run already looked for work): the next read of the source, within 20 minutes, picks the work up.
   */
  async wake(now: Date): Promise<void> {
    await this.deps.scheduler.enqueue(REDEEM_JOB, now, {}, { dedupeKey: REDEEM_JOB });
  }

  /** /giftcode add and the Add a code form: R4s, R5s and Admins of any alliance. */
  async add(actor: Actor, input: string): Promise<AddResult> {
    if (!canAddCodes(actor)) throw new UserFacingError(s.staffOnly);
    const code = parseCode(input);
    const now = this.deps.clock();
    const { added, row } = await this.deps.repo.addCode(code, 'manual', actor.identityId, now);
    if (!added) return { added, code: row };
    // Codes are shared by every alliance: the row goes to the alliance of who added it.
    await this.deps.audit.record({
      actorId: actor.identityId,
      action: 'giftcode.add',
      target: code,
      allianceId: actor.allianceId,
    });
    // Without GIFTCODE_SIGN_KEY nothing redeems the code: it is only posted in #gift-codes.
    if (!this.redeems()) {
      await this.post(row);
      return { added, code: row, paused: false };
    }
    await this.wake(now);
    return { added, code: row, paused: (await this.deps.repo.queue()).paused };
  }

  /**
   * /giftcode pause and the panel: the emergency switch, Admins only. The panel asks why: the note follows the name in the reason, as plain text; /giftcode pause gives none. The log
   * row has its author already, so its reason is the note alone (raw: #bot-log makes it plain).
   */
  async pause(actor: Actor, note: string | null = null): Promise<void> {
    if (!actor.isAdmin) throw new UserFacingError(coreStrings.noPermission);
    const reason = `paused by ${mention({ id: actor.identityId, discordUserId: actor.discordUserId })}${note ? `: ${plain(note)}` : ''}`;
    if (!(await this.deps.repo.pause(reason, this.deps.clock()))) {
      // A reply to an interaction does not pass the guard of the gateway: the token of an Admin without Discord becomes
      // their name here. The stored reason keeps the token, which the panel names with plainText.
      const paused = (await this.deps.repo.queue()).pausedReason;
      throw new UserFacingError(
        s.alreadyPaused(paused === null ? null : await this.deps.identities.resolveTokens(paused)),
      );
    }
    await this.deps.audit.record({
      actorId: actor.identityId,
      action: 'giftcode.pause',
      target: 'gift code queue',
      ...(note && { details: { reason: note } }),
    });
  }

  /** /giftcode resume, Admins only: also after the queue paused itself. */
  async resume(actor: Actor): Promise<void> {
    if (!actor.isAdmin) throw new UserFacingError(coreStrings.noPermission);
    if (!(await this.deps.repo.resume())) throw new UserFacingError(s.notPaused);
    await this.deps.audit.record({
      actorId: actor.identityId,
      action: 'giftcode.resume',
      target: 'gift code queue',
    });
    await this.wake(this.deps.clock());
  }

  /**
   * Turn on / Turn off in #gift-codes: all the user's accounts. Turning on goes through the members module, which
   * announces it: accountsOn starts the recent codes at once. `paused`: turned on while the queue is paused.
   */
  async setMine(identityId: IdentityId, on: boolean): Promise<{ count: number; paused: boolean }> {
    // Nothing redeems the codes: Turn on and Turn off say so, and change no setting.
    if (!this.redeems()) throw new UserFacingError(membersStrings.giftcodesNotConfigured);
    const count = await this.deps.accounts.setGiftcodes(identityId, on);
    return { count, paused: on && (await this.deps.repo.queue()).paused };
  }

  /**
   * The members module announced accounts with gift codes on (approval, a farm added, /account giftcodes, Turn on):
   * they get the codes of the last GIFTCODE_BACKFILL_DAYS at once, and the queue wakes up when it has work.
   */
  async accountsOn(): Promise<void> {
    if (!this.redeems()) return;
    const { repo, clock, backfillDays } = this.deps;
    const now = clock();
    await repo.backfill(backfillSince(now, backfillDays), now);
    if (await repo.hasWork()) await this.wake(now);
  }

  /**
   * giftcodes.poll_source, every 20 minutes: new codes from the source; rows for the accounts an announcement missed
   * (a listener that failed: accountsOn); the queue job if there is work.
   */
  async poll(now: Date): Promise<void> {
    const { repo, source, logger, audit } = this.deps;
    const result = await source.activeCodes();
    if (result.status === 'ok') {
      // At most MAX_NEW_CODES_PER_POLL new codes per read; known codes do not count. The rest is read next time.
      let added = 0;
      let read = 0;
      for (const code of result.codes) {
        if (added === MAX_NEW_CODES_PER_POLL) break;
        read++;
        const { added: isNew, row } = await repo.addCode(code, 'auto', null, now);
        if (!isNew) continue;
        added++;
        // Without GIFTCODE_SIGN_KEY a new code is only posted in #gift-codes.
        if (!this.redeems()) await this.post(row);
      }
      if (added > 0) logger.info({ added }, 'new gift codes from the source');
      // The codes not read count only when they are new: the source lists the known ones too.
      let unread = 0;
      for (const code of new Set(result.codes.slice(read))) if (!(await repo.isKnown(code))) unread++;
      if (unread > 0) {
        logger.info(
          { added, unread },
          'gift code source: more new codes than one read adds, the rest at the next reads',
        );
      }
      if ((await repo.queue()).sourceFailures > 0) await repo.setSourceFailures(0);
    } else {
      const failures = (await repo.queue()).sourceFailures + 1;
      await repo.setSourceFailures(failures);
      logger.warn({ reason: result.reason, failures }, 'gift code source unavailable');
      if (failures === SOURCE_DOWN_AFTER) await audit.notify(s.sourceDown(result.reason));
    }
    // Without automatic redemption there are no rows to give and no queue to wake.
    if (!this.redeems()) return;
    await repo.backfill(backfillSince(now, this.deps.backfillDays), now);
    if (await repo.hasWork()) await this.wake(now);
  }

  /** The /profile field of the gift codes. */
  async profile(identityId: IdentityId): Promise<ProfileField> {
    const { repo } = this.deps;
    return profileField(
      await repo.recentForUser(identityId, PROFILE_CODES),
      await repo.anyEnabled(identityId),
    );
  }

  /** Delete my data and /unregister. */
  async eraseUser(identityId: IdentityId): Promise<void> {
    await this.deps.repo.eraseUser(identityId);
  }

  /** A new code in #gift-codes when nothing redeems it: once, its message kept on the code; Discord trouble is logged. */
  private async post(row: GiftCodeRow): Promise<void> {
    const { setup, gateway, logger, repo } = this.deps;
    await bestEffort(logger, 'gift code post', async () => {
      const channelId = await setup.channelId('gift-codes', null);
      if (!channelId) return false;
      await repo.setProgressMessage(row.code, await gateway().sendMessage(channelId, postedMessage(row)));
      return true;
    });
  }

  backfillDays(): number {
    return this.deps.backfillDays;
  }
}
