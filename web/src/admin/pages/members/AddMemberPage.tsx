/**
 * Add member (/members/add): /member add from the panel. Look up opens a preview on the
 * server (15 minutes, only for its author); Confirm registers the player with the same checks and effects as the bot.
 */
import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ArrowLeft, Check, CircleAlert, Info, PenLine, Search, UserPlus, X } from 'lucide-react';
import type { AddPreview, DiscordUser, PortalLinkResult, Rank } from '@api/admin';
import {
  actionFailed,
  actionFeedback,
  useAddCancel,
  useAddConfirm,
  useAddDetails,
  useAddLookup,
} from '@admin/api/mutations';
import { AlertChip, MemberAvatar, WarningList } from '@admin/domain';
import { errorText } from '@admin/layout/PageState';
import { RANKS, rankLimitHint } from '@admin/lib/members';
import { addMemberTexts, discordUserOf } from '@admin/lib/addMember';
import { useScope } from '@admin/lib/scope';
import { to } from '@admin/routes';
import { feedback } from '@admin/store/ui';
import { fmtFurnace } from '@shared/lib/format';
import { Button, Card, Input, PageHeader, Select, Stepper, Switch } from '@shared/ui';
import { AccountLine, type AccountView } from '@admin/pages/requests/RequestsShared';
import { DiscordUserPicker, DmPreview } from './AddMemberParts';
import { PortalLinkModal } from './PortalLinkModal';

type Phase = 'form' | 'notfound' | 'manual' | 'preview';
type Ready = Extract<AddPreview, { kind: 'found' | 'manual' }>;

const defaultRank = (ranks: readonly Rank[]): Rank => (ranks.includes('R2') ? 'R2' : (ranks[0] ?? 'R1'));

function accountOf(preview: Ready, fid: string): AccountView {
  if (preview.kind === 'found') {
    const p = preview.player;
    return {
      fid: p.fid,
      nickname: p.nickname,
      furnaceLevel: p.furnaceLevel,
      state: p.state,
      dataSource: 'whiteoutstats',
      ingameAllianceTag: p.allianceTag,
      ingameRank: p.allianceRank,
    };
  }
  return {
    fid,
    nickname: preview.nickname,
    furnaceLevel: preview.furnaceLevel,
    state: null,
    dataSource: 'manual',
    ingameAllianceTag: null,
    ingameRank: null,
  };
}

export default function AddMemberPage() {
  const navigate = useNavigate();
  const { me, admin, alliances } = useScope();
  const choices = alliances.filter((a) => a.status === 'active');
  const lookup = useAddLookup();
  const details = useAddDetails();
  const confirmAdd = useAddConfirm();
  const cancelAdd = useAddCancel();

  const [user, setUser] = useState<DiscordUser | null>(null);
  const [noDiscord, setNoDiscord] = useState(false);
  const discordUser = discordUserOf(user, noDiscord);
  /** The personal link of a player without Discord, shown once after Confirm; the page leaves when it is closed. */
  const [portalLink, setPortalLink] = useState<{ link: PortalLinkResult; memberId: string } | null>(null);
  const [fid, setFid] = useState('');
  const [allianceId, setAllianceId] = useState(
    () => (admin ? (choices.find((a) => a.kind === 'main') ?? choices[0])?.id : me.alliance?.id) ?? '',
  );
  const ranksFor = (id: string) => me.capabilities.assignableRanks[id] ?? [];
  const [rank, setRank] = useState<Rank>(() => defaultRank(ranksFor(allianceId)));
  const [phase, setPhase] = useState<Phase>('form');
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [preview, setPreview] = useState<Ready | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [nick, setNick] = useState('');
  const [furnace, setFurnace] = useState('');

  const alliance = (admin ? choices : alliances).find((a) => a.id === allianceId) ?? me.alliance ?? undefined;
  const ranks = ranksFor(allianceId);
  const tag = preview?.allianceTag ?? alliance?.tag ?? '?';
  const busy = lookup.isPending;

  const changeAlliance = (id: string) => {
    setAllianceId(id);
    const l = ranksFor(id);
    if (!l.includes(rank)) setRank(defaultRank(l));
  };
  /** Leaves a preview: the session of the server is cancelled, quietly (it would expire in 15 minutes anyway). */
  const dropSession = () => {
    if (sessionId) cancelAdd.mutate({ sessionId });
    setSessionId(null);
    setPreview(null);
  };
  const backToForm = () => {
    dropSession();
    setError(null);
    setPhase('form');
  };
  const reset = () => {
    setUser(null);
    setNoDiscord(false);
    setFid('');
    setNick('');
    setFurnace('');
    setError(null);
    setSessionId(null);
    setPreview(null);
    setPhase('form');
  };

  const look = () => {
    if (!discordUser && !noDiscord) {
      setError('Pick the Discord user first.');
      return;
    }
    setError(null);
    lookup.mutate(
      {
        userId: discordUser?.id ?? null,
        fid: fid.trim(),
        rank,
        allianceId: admin ? allianceId : null,
      },
      {
        onSuccess: (p) => {
          setSessionId(p.sessionId);
          if (p.kind === 'missing') {
            setPreview(null);
            setPhase('notfound');
          } else {
            setPreview(p);
            setPhase('preview');
          }
        },
        onError: (err) => setError(errorText(err)),
      },
    );
  };

  const continueManual = () => {
    if (!sessionId) return;
    setError(null);
    details.mutate(
      { sessionId, nickname: nick, furnace },
      {
        onSuccess: (p) => {
          if (p.kind === 'missing') return;
          setPreview(p);
          setPhase('preview');
        },
        onError: (err) => setError(errorText(err)),
      },
    );
  };

  const confirm = () => {
    if (!sessionId || (!discordUser && !noDiscord)) return;
    confirmAdd.mutate(
      { sessionId },
      {
        onSuccess: (res) => {
          const t = addMemberTexts(discordUser, preview ? accountOf(preview, fid).nickname : 'The player');
          actionFeedback(`${t.name} registered in ${res.allianceTag} as ${res.rank}.`, t.note, res);
          if (res.portalLink) setPortalLink({ link: res.portalLink, memberId: res.memberId });
          else navigate(to('/members/:id', { id: res.memberId }));
        },
        onError: (err) => {
          actionFailed(err);
          // The preview may have expired or the checks changed: back to the form, the session is closed.
          setSessionId(null);
          setPreview(null);
          setPhase('form');
          setError(errorText(err));
        },
      },
    );
  };
  const cancel = () => {
    dropSession();
    feedback('Cancelled: nothing changed.', undefined, 'info');
    reset();
  };

  const step = phase === 'preview' ? 1 : 0;

  return (
    <div>
      <PageHeader
        title="Add member"
        subtitle="Register a player straight away, without a review card."
        breadcrumb={[{ label: 'Members', to: '/members' }, { label: 'Add member' }]}
      />

      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_380px]">
        <div className="min-w-0 space-y-5">
          <Stepper
            steps={[
              { key: 'player', label: 'Player' },
              { key: 'check', label: 'Check and confirm' },
            ]}
            current={step}
          />

          {phase !== 'preview' && (
            <Card title="Who are you adding?" subtitle="Discord user and Whiteout Survival Player ID.">
              <form
                className="grid gap-4 sm:grid-cols-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (phase === 'form') look();
                }}
                noValidate
              >
                {me.modules.portal && (
                  <div className="sm:col-span-2">
                    <Switch
                      checked={noDiscord}
                      onChange={setNoDiscord}
                      disabled={phase !== 'form' || busy}
                      label="This player has no Discord"
                    />
                  </div>
                )}
                {!noDiscord && (
                  <DiscordUserPicker value={user} onChange={setUser} disabled={phase !== 'form' || busy} />
                )}
                <Input
                  label="Player ID"
                  inputMode="numeric"
                  placeholder="6-12 digits"
                  value={fid}
                  disabled={phase !== 'form' || busy}
                  onChange={(e) => setFid(e.target.value.trim())}
                  autoComplete="off"
                />
                <Select
                  label="Rank"
                  value={rank}
                  disabled={phase !== 'form' || busy}
                  onChange={(e) => setRank(e.target.value as Rank)}
                  options={[...RANKS]
                    .reverse()
                    .filter((r) => ranks.includes(r))
                    .map((r) => ({ value: r, label: r }))}
                  hint={rankLimitHint(ranks)}
                />
                {admin ? (
                  <Select
                    label="Alliance"
                    value={allianceId}
                    disabled={phase !== 'form' || busy}
                    onChange={(e) => changeAlliance(e.target.value)}
                    options={choices.map((a) => ({ value: a.id, label: `[${a.tag}] ${a.name}` }))}
                  />
                ) : (
                  <div>
                    <span className="label">Alliance</span>
                    <p className="flex h-10 items-center rounded-xl border border-line bg-surface-muted px-3 text-sm text-ink">
                      {alliance ? `[${alliance.tag}] ${alliance.name}` : '—'}
                    </p>
                    <p className="mt-1.5 text-xs text-ink-muted">
                      You can only add players to your own alliance.
                    </p>
                  </div>
                )}

                {error && phase === 'form' && (
                  <p
                    role="alert"
                    className="rounded-xl bg-danger/10 px-3 py-2 text-[13px] text-danger sm:col-span-2"
                  >
                    {error}
                  </p>
                )}

                {phase === 'form' && (
                  <div className="flex flex-wrap items-center gap-2 sm:col-span-2">
                    <Button type="submit" icon={Search} loading={busy}>
                      {busy ? 'Looking up…' : 'Look up'}
                    </Button>
                  </div>
                )}
              </form>
            </Card>
          )}

          {phase === 'notfound' && (
            <Card>
              <div className="flex items-start gap-3">
                <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-warning text-amber-800">
                  <CircleAlert className="h-5 w-5" aria-hidden />
                </span>
                <div className="min-w-0">
                  <p className="text-sm font-medium text-ink">
                    {lookup.data?.kind === 'missing' && lookup.data.reason === 'unavailable'
                      ? 'Whiteout Stats is not answering: enter the details by hand.'
                      : `Player ${fid} was not found on Whiteout Stats: enter the details by hand.`}
                  </p>
                  <p className="mt-1 text-[13px] text-ink-muted">
                    The account is saved as entered by hand. It will not sync until the player is found on
                    Whiteout Stats.
                  </p>
                  <div className="mt-4 flex flex-wrap gap-2">
                    <Button
                      icon={PenLine}
                      onClick={() => {
                        setError(null);
                        setPhase('manual');
                      }}
                    >
                      Enter details
                    </Button>
                    <Button variant="outline" icon={ArrowLeft} onClick={backToForm}>
                      Change the Player ID
                    </Button>
                  </div>
                </div>
              </div>
            </Card>
          )}

          {phase === 'manual' && (
            <Card title="Enter details" subtitle={`Player ID ${fid}`}>
              <form
                className="grid gap-4 sm:grid-cols-2"
                noValidate
                onSubmit={(e) => {
                  e.preventDefault();
                  continueManual();
                }}
              >
                <Input
                  label="Nickname"
                  value={nick}
                  maxLength={64}
                  placeholder="In-game nickname"
                  autoFocus
                  onChange={(e) => setNick(e.target.value)}
                  hint="1-32 characters."
                />
                <Input
                  label="Furnace"
                  value={furnace}
                  maxLength={16}
                  placeholder="F25 or FC5"
                  autoComplete="off"
                  onChange={(e) => setFurnace(e.target.value)}
                  hint="Optional. F1-F30, then FC1-FC20."
                />
                {error && (
                  <p
                    role="alert"
                    className="rounded-xl bg-danger/10 px-3 py-2 text-[13px] text-danger sm:col-span-2"
                  >
                    {error}
                  </p>
                )}
                <div className="flex flex-wrap gap-2 sm:col-span-2">
                  <Button type="submit" loading={details.isPending}>
                    Continue
                  </Button>
                  <Button
                    variant="outline"
                    icon={ArrowLeft}
                    onClick={() => {
                      setError(null);
                      setPhase('notfound');
                    }}
                  >
                    Back
                  </Button>
                </div>
              </form>
            </Card>
          )}

          {phase === 'preview' && preview && (discordUser || noDiscord) && (
            <Card>
              <div className="flex items-start gap-3">
                <MemberAvatar
                  name={addMemberTexts(discordUser, accountOf(preview, fid).nickname).avatarName}
                  size="lg"
                />
                <div className="min-w-0">
                  <h2 className="font-display text-lg font-semibold leading-snug text-ink">
                    Register {addMemberTexts(discordUser, accountOf(preview, fid).nickname).name} in{' '}
                    {preview.allianceTag} as {preview.rank}?
                  </h2>
                  <p className="mt-0.5 text-[13px] text-ink-muted">Check the account before you confirm.</p>
                  <div className="mt-2">
                    {preview.kind === 'manual' ? (
                      <AlertChip kind="manual" />
                    ) : (
                      <span className="chip bg-accent-100 text-accent-700">Found on Whiteout Stats</span>
                    )}
                  </div>
                </div>
              </div>
              <div className="mt-5 space-y-3">
                <AccountLine acc={accountOf(preview, fid)} />
                {preview.kind === 'manual' && preview.furnaceLevel !== null && (
                  <p className="text-xs text-ink-faint">
                    Furnace saved as {fmtFurnace(preview.furnaceLevel)}.
                  </p>
                )}
                <div>
                  <p className="mb-1.5 text-xs font-medium text-ink-muted">Warnings</p>
                  <WarningList warnings={preview.flags} />
                </div>
              </div>
              <div className="mt-5 flex flex-wrap items-center gap-2 border-t border-line pt-4">
                <Button icon={Check} onClick={confirm} loading={confirmAdd.isPending}>
                  Confirm
                </Button>
                <Button variant="outline" icon={X} onClick={cancel}>
                  Cancel
                </Button>
                <Button variant="ghost" icon={ArrowLeft} className="sm:ml-auto" onClick={backToForm}>
                  Edit details
                </Button>
              </div>
            </Card>
          )}
        </div>

        <aside className="min-w-0 space-y-5">
          {phase === 'preview' && preview && noDiscord && (
            <Card title="No Discord">
              <p className="text-[13px] text-ink-muted">
                No Discord: after Confirm you get a personal link to the portal to send them.
              </p>
            </Card>
          )}
          {phase === 'preview' && preview && !noDiscord && preview.dm !== null && (
            <Card title="DM the player receives" subtitle="The message the bot sends when you confirm.">
              <DmPreview text={preview.dm} />
            </Card>
          )}
          <Card title="When you confirm" subtitle="Same effects as Approve, without a staff review card.">
            <ul className="space-y-2 text-[13px] text-ink-muted">
              {(noDiscord
                ? [
                    `No Discord roles, nickname or DM; a welcome message is posted in #${tag.toLowerCase()}-chat (joined from the portal).`,
                    'Gift codes are switched on for the account.',
                    'You get a personal link to the portal to send them.',
                    'The 24 h wait after a rejection does not apply.',
                  ]
                : [
                    `Discord roles are set for ${preview?.rank ?? rank} and the Guest role is removed.`,
                    `Nickname becomes [${tag}] ${preview ? accountOf(preview, fid).nickname : 'name'}.`,
                    `A welcome message is posted in #${tag.toLowerCase()}-chat.`,
                    'The player gets a DM.',
                    'Gift codes are switched on for the account.',
                    'The 24 h wait after a rejection does not apply.',
                  ]
              ).map((t) => (
                <li key={t} className="flex gap-2">
                  <UserPlus className="mt-0.5 h-3.5 w-3.5 shrink-0 text-ink-faint" aria-hidden />
                  <span>{t}</span>
                </li>
              ))}
            </ul>
            <p className="mt-4 flex gap-2 rounded-xl bg-surface-muted p-3 text-xs text-ink-muted">
              <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
              The preview is valid for 15 minutes. The checks run again when you confirm.
            </p>
            <p className="mt-3 text-xs text-ink-muted">
              Waiting for a review instead?{' '}
              <Link to="/requests" className="font-medium text-ink underline-offset-2 hover:underline">
                Open Requests
              </Link>
              .
            </p>
          </Card>
        </aside>
      </div>
      <PortalLinkModal
        link={portalLink?.link ?? null}
        onClose={() => {
          const id = portalLink?.memberId;
          setPortalLink(null);
          confirmAdd.reset();
          if (id) navigate(to('/members/:id', { id }));
        }}
      />
    </div>
  );
}
