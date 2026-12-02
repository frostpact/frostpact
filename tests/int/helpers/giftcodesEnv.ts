import type { Db } from '../../../src/core/db/client.ts';
import type { GiftcodesDeps } from '../../../src/modules/giftcodes/deps.ts';
import { GiftCodeRepo } from '../../../src/modules/giftcodes/giftCodeRepo.ts';
import { RedeemWorker } from '../../../src/modules/giftcodes/redeemWorker.ts';
import { AccountService } from '../../../src/modules/members/accountService.ts';
import type { AccountData } from '../../../src/modules/members/types.ts';
import type { Person } from '../../../src/core/identity/types.ts';
import { lookedUp } from '../../fakes/accountData.ts';
import { FakeCodeSource, FakeRedeemer } from '../../fakes/fakeGiftCodes.ts';
import { personOf, testIdentity } from '../../helpers/people.ts';
import { membersEnv } from './membersEnv.ts';

export const MINUTE = 60_000;
export const DAY = 86_400_000;
export const NOW = new Date('2026-12-01T10:00:00Z');
export const plus = (at: Date, ms: number) => new Date(at.getTime() + ms);

export interface MemberOptions {
  /** Gift codes on for all the accounts (default true). */
  on?: boolean;
  /** Overrides of the main account (e.g. kid: null). */
  main?: Partial<AccountData>;
  farms?: { fid: string; kid?: number | null }[];
}

/** membersEnv (ELM main, ABC academy, both state 1234) with the gift code repository. */
export async function giftcodesEnv(db: Db) {
  const e = await membersEnv(db);
  const repo = new GiftCodeRepo(db);
  /** An approved R1 member (a person, with Discord or not) with the main account `fid` and the given farms. */
  const memberOf = async (person: Person, allianceId: number, fid: string, opts: MemberOptions = {}) => {
    await e.members.submitRequest(person.id, allianceId, lookedUp(fid, opts.main ?? {}), NOW);
    await e.members.approve(person.id, 'R1', testIdentity('seed'), NOW);
    if (person.discordUserId !== null && !e.gw.members.has(person.discordUserId)) {
      e.gw.addMember(person.discordUserId);
    }
    for (const farm of opts.farms ?? []) {
      await e.members.addFarm(
        person.id,
        lookedUp(farm.fid, { kid: farm.kid === undefined ? 1234 : farm.kid }),
        5,
        NOW,
      );
    }
    // New accounts start on: `on: false` is a member who pressed Turn off.
    await e.members.setGiftcodes(person.id, opts.on ?? true);
  };
  /** An approved R1 member, a test person with Discord by name, in the server. */
  const member = (name: string, allianceId: number, fid: string, opts: MemberOptions = {}) =>
    memberOf(personOf(name), allianceId, fid, opts);
  const clock = { now: NOW };
  const redeemer = new FakeRedeemer();
  const source = new FakeCodeSource();
  const accounts = new AccountService(e.deps);
  /** The gift code services' dependencies: fake game and source, a clock the pauses move. */
  const giftDeps = (over: Partial<GiftcodesDeps> = {}): GiftcodesDeps => ({
    repo,
    redeemer,
    source,
    accounts,
    setup: e.setup,
    gateway: () => e.gw,
    audit: e.audit,
    identities: e.identities,
    scheduler: e.scheduler,
    logger: e.logger,
    canaryFid: undefined,
    delayMs: 2000,
    backfillDays: 14,
    clock: () => clock.now,
    sleep: async (ms) => {
      clock.now = plus(clock.now, ms);
    },
    random: () => 0,
    ...over,
  });
  /** Runs the queue job until it has nothing left, moving the clock to every next run. Returns the runs. */
  const drain = async (
    worker: RedeemWorker = new RedeemWorker(giftDeps()),
    maxRuns = 50,
  ): Promise<number> => {
    for (let runs = 1; runs <= maxRuns; runs++) {
      const outcome = await worker.run();
      if (!outcome?.runAgainAt) return runs;
      if (outcome.runAgainAt > clock.now) clock.now = outcome.runAgainAt;
    }
    throw new Error(`the queue was still busy after ${maxRuns} runs`);
  };
  const giftChannel = (await e.setup.channelId('gift-codes', null)) ?? '';
  /** What the bot wrote in #gift-codes (the panel is not there in these tests), oldest first. */
  const giftMessages = () => e.posts(giftChannel).map((m) => m.payload.content ?? '');
  return {
    ...e,
    repo,
    member,
    memberOf,
    clock,
    redeemer,
    source,
    accounts,
    giftDeps,
    drain,
    giftChannel,
    giftMessages,
  };
}
