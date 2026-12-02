/** The approval DMs say it when the giftcodes module is on: new accounts start with gift codes on. */
const GIFTCODES_ON_DM =
  "🎁 The bot redeems gift codes for your accounts automatically. If you'd rather redeem them yourself, press **Turn off** in #gift-codes.";

export const membersStrings = {
  invalidFid: 'The Player ID must be 6–12 digits. You can find it in game on your profile.',
  invalidFurnace: 'The furnace level must look like F25 or FC5 (or stay empty).',
  invalidState: 'The state must be a number between 1 and 99999.',
  invalidNickname: 'The nickname must be 1–32 characters.',
  flagOtherAlliance: (tag: string | null) => `⚠️ In game in another alliance (${tag ?? 'none'})`,
  flagOtherState: (kid: number, expected: number) =>
    `⚠️ In state ${kid}, but the alliance is in state ${expected}`,
  flagManual: '⚠️ Data entered by hand (not found on Whiteout Stats)',
  flagReturning: 'ℹ️ Former member coming back',
  flagPortal: '📱 Portal member (no Discord)',
  fidDiscordMember: 'This player is already registered. Sign in with Discord.',
  fidTakenPortal: 'This Player ID is already registered. Ask your alliance staff for help.',
  fidTaken:
    "This Player ID is already registered by another Discord account. Open a Member support ticket in #open-a-ticket (if you can't see that channel, press Visitor / Diplomat in #welcome first).",
  tooManyFarms: (max: number) => `You already have ${max} farm account(s), the maximum.`,
  cardContent: (who: string) => `New registration request from ${who}.`,
  cardClosed: (who: string) => `Registration request from ${who} (closed).`,
  cardTitle: (tag: string) => `Registration request · ${tag}`,
  cardNoFlags: '✅ No warnings.',
  cardApproved: (by: string, rank: string) => `✅ Approved by ${by} as ${rank}`,
  cardRejected: (by: string, reason: string) => `❌ Rejected by ${by}: ${reason}`,
  inGame: (tag: string | null, rank: string | null) => `${tag ?? 'no alliance'} (${rank ?? '?'})`,
  inGameUnknown: 'unknown (entered by hand)',
  statusLabel: {
    pending: 'Waiting for review',
    approved: 'Member',
    rejected: 'Rejected',
    left: 'Not a member',
  },
  accountLine: (nickname: string, fid: string, furnace: string, kid: number | null, giftcodes: boolean) =>
    `${nickname} · ${fid} · ${furnace} · State ${kid ?? '?'} · gift codes ${giftcodes ? 'on' : 'off'}`,
  farmLine: (nickname: string, fid: string, kid: number | null, giftcodes: boolean) =>
    `${nickname} · ${fid} · State ${kid ?? '?'} · gift codes ${giftcodes ? 'on' : 'off'}`,
  none: 'None',
  profileNotRegistered: (who: string) => `${who} is not registered.`,
  allianceUnavailable: 'This alliance is not accepting registrations. Please pick another one.',
  alreadyMember: 'You are already registered. Use /profile to see your accounts.',
  alreadyPending: 'Your request is already waiting for the staff. You will get a DM when it is reviewed.',
  tryAgainAfter: (unixTs: number) =>
    `Your last request was rejected. You can try again <t:${unixTs}:R> (<t:${unixTs}:f>).`,
  lookupExpired: 'This confirmation has expired. Please press Register again.',
  requestSent: (tag: string) => `✅ Request sent to the ${tag} staff. You will get a DM when it is reviewed.`,
  pendingReminder: (r4RoleId: string | null, who: string, link: string | null) =>
    `⏰ ${r4RoleId ? `<@&${r4RoleId}> ` : ''}The registration of ${who} has been waiting for 48 hours.${link ? ` ${link}` : ''}`,
  notPending: 'This request is no longer pending (already reviewed or withdrawn).',
  userLeftServer: 'This user is no longer in the server.',
  invalidReason: 'The reason must be 1–300 characters.',
  welcomeMember: (who: string, tag: string) => `👋 Welcome ${who} to **${tag}**!`,
  welcomePortalMember: (nickname: string, tag: string) =>
    `👋 Welcome ${nickname} to **${tag}**! (joined from the portal)`,
  /** `giftcodes`: the giftcodes module is on, and new accounts start with gift codes on. */
  dmApproved: (tag: string, rank: string, giftcodes: boolean) =>
    [
      `✅ Your registration to **${tag}** was approved (rank ${rank}). Welcome!`,
      ...(giftcodes ? [GIFTCODES_ON_DM] : []),
    ].join('\n\n'),
  /** /member add: the staff registered the user. `giftcodes` as in dmApproved. */
  dmAdded: (tag: string, rank: string, nickname: string, fid: string, giftcodes: boolean) =>
    [
      `✅ The staff of **${tag}** registered you as a member (rank ${rank}) with the player account **${nickname}** (${fid}). Welcome!`,
      ...(giftcodes ? [GIFTCODES_ON_DM] : []),
      "If this account isn't yours, open a ticket or use /unregister.",
    ].join('\n\n'),
  dmRejected: (tag: string, reason: string, unixTs: number) =>
    `Your registration to **${tag}** was not approved.\nReason: ${reason}\nYou can try again <t:${unixTs}:R>.`,
  noteNoDm: "ℹ️ Couldn't DM the user (DMs closed).",
  noteNotRenamed: "ℹ️ Couldn't change the nickname (server owner or higher role).",
  noteRolesFailed: '⚠️ Roles could not be updated: the next role check will retry.',
  noteNoMainAccount: "⚠️ Couldn't read the member's player account: the nickname was not changed.",
  noteCardNotUpdated: "⚠️ Couldn't update the review card: it may still show the Approve and Reject buttons.",
  notAMember: (who: string) => `${who} is not an approved member.`,
  rankUnchanged: (rank: string) => `The member is already ${rank}.`,
  sameAlliance: 'The member is already in this alliance.',
  portalMemberLink:
    "This player is already a member through the portal. Open the portal to confirm it's you.",
  userNotInServer: 'This user is not in the server.',
  transferNotice: (r4RoleId: string | null, who: string, from: string, to: string, by: string) =>
    `📥 ${r4RoleId ? `<@&${r4RoleId}> ` : ''}${who} was moved from ${from} to ${to} by ${by}. Rank reset to R1.`,
  onlyMembers: 'Only approved members can do this. Register first in #welcome.',
  fidAlreadyYours: 'This Player ID is already one of your accounts.',
  accountNotFound: 'None of your accounts has this Player ID.',
  cannotRemoveMain: 'This is your main account. Use /unregister to delete your registration.',
  notRegistered: 'You are not registered.',
  syncUnavailable: (reason: string) =>
    `⚠️ Whiteout Stats is not available (${reason}): the member sync will try again at its next run.`,
  mismatchAlert: (who: string, nickname: string, ingame: string | null, tag: string) =>
    `⚠️ ${who} (${nickname}) has been in another alliance in game (${ingame ?? 'none'}) for 2 days, but is registered in ${tag}. No automatic action was taken.`,
  reconcileReport: (lines: readonly string[]) =>
    `🔁 **Role check**: ${lines.length} change(s)\n${lines.slice(0, 20).join('\n')}${lines.length > 20 ? `\n…and ${lines.length - 20} more` : ''}`,
  reconcileLine: (who: string, added: readonly string[], removed: readonly string[]) =>
    `• ${who}: ${[...added.map((id) => `+<@&${id}>`), ...removed.map((id) => `−<@&${id}>`)].join(' ')}`,
  reconcileFailed: (who: string) => `• ${who}: could not update the roles`,
  reconcileLeft: (who: string) => `• ${who}: marked as left`,
  reconcileSkippedEmpty: '⚠️ Member sync skipped: Discord returned no members.',
  noAlliancesOpen: 'Registrations are not open yet: there is no alliance. Please contact an Admin.',
  confirmPrompt: (summary: string) => `**Is this you?**\n${summary}`,
  playerSummary: (nickname: string, furnace: string, kid: number | null, inGame: string) =>
    `${nickname} · ${furnace} · State ${kid ?? '?'} · In game: ${inGame}`,
  notFound: "We couldn't find this Player ID on Whiteout Stats. Check it, or enter your details by hand.",
  lookupUnavailable: 'Player lookup is not available right now. You can enter your details by hand.',
  approved: (who: string, tag: string, rank: string) => `✅ ${who} approved in ${tag} as ${rank}.`,
  rejected: (who: string) => `❌ Request from ${who} rejected.`,
  withNotes: (text: string, notes: readonly string[]) =>
    notes.length > 0 ? `${text}\n${notes.join('\n')}` : text,
  guestAdded:
    'You now have the **Guest** role: you can talk to us in #visitors. Diplomats get their role from an R5.',
  guestAlready: 'You already have the Guest role.',
  farmAdded: (nickname: string, kid: number | null) =>
    `✅ Farm account **${nickname}** (state ${kid ?? '?'}) added.`,
  farmNotFound: "We couldn't find this Player ID on Whiteout Stats. You can enter the details by hand.",
  farmRemoved: (fid: string) => `✅ Account ${fid} removed.`,
  giftcodesSet: (on: boolean, count: number) =>
    on
      ? `✅ Gift codes on for ${count} account(s): the bot will redeem new codes for them automatically. Progress in #gift-codes.`
      : `✅ Gift codes off for ${count} account(s): the bot will not redeem codes for them.`,
  /** Turn on, Turn off and /account giftcodes on an installation that redeems nothing. */
  giftcodesNotConfigured:
    "Automatic gift code redemption isn't configured on this installation: redeem your codes yourself in game.",
  unregisterConfirm:
    'This deletes your registration and all your game accounts, and removes your alliance roles. Are you sure?',
  unregistered: '✅ Your registration has been deleted.',
  eraseFailed:
    'Your data could not be fully deleted, so your registration is still here. Please try again in a few minutes; if it keeps failing, open a Member support ticket in #open-a-ticket.',
  rankChanged: (who: string, rank: string) => `✅ ${who} is now ${rank}.`,
  transferred: (who: string, tag: string) => `✅ ${who} moved to ${tag} (rank reset to R1).`,
  removed: (who: string) => `✅ ${who} was removed from the alliance.`,
  diplomatOn: (who: string) => `✅ ${who} is now a Diplomat.`,
  diplomatOff: (who: string) => `✅ ${who} is no longer a Diplomat.`,
  diplomatBot: "Bots can't be Diplomats.",
  manageMissingRank: 'Pick the new rank in the form.',
  manageMissingAlliance: 'Pick the destination alliance in the form.',
  pendingNone: 'No pending requests.',
  pendingList: (lines: readonly string[]) => `**Pending requests:**\n${lines.join('\n')}`,
  pendingLine: (who: string, unixTs: number, link: string | null) =>
    `• ${who} · <t:${unixTs}:R>${link ? ` · ${link}` : ''}`,
  unregisterRejected: (unixTs: number) =>
    `Your last request was rejected and your game accounts are already deleted. You can register again <t:${unixTs}:R>.`,
  pendingMore: (n: number) => `…and ${n} more`,
  // /member add
  addPrompt: (who: string, tag: string, rank: string, summary: string) =>
    `Register ${who} in **${tag}** as ${rank}?\n${summary}`,
  /** `furnace` already formatted (FC5, F25); null when it was left empty. */
  addManualSummary: (nickname: string, furnace: string | null) =>
    [`**${nickname}**`, ...(furnace ? [furnace] : []), '⚠️ entered by hand'].join(' · '),
  addNotFound: (fid: string) => `Player ${fid} was not found on Whiteout Stats: enter the details by hand.`,
  addUnavailable: 'Whiteout Stats is not answering: enter the details by hand.',
  addDone: (who: string, tag: string, rank: string) => `✅ ${who} registered in **${tag}** as ${rank}.`,
  addCancelled: 'Cancelled: nothing changed.',
  addExpired: 'This preview has expired: run /member add again.',
  addAlreadyMember: (who: string) => `${who} is already a member.`,
  addAlreadyPending: (who: string, tag: string) =>
    `${who} already has a pending request: approve it from its card in #${tag.toLowerCase()}-staff.`,
  addFidTaken: (fid: string) => `Player ID ${fid} is already registered to another member.`,
  addNoPortal: 'The portal is turned off: add a member with Discord.',
  addBot: "Bots can't be registered.",
  addPickAlliance: 'You are not in an alliance: choose one with the alliance option.',
} as const;
