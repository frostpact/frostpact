/**
 * Settings (/settings): the profile, how the panel looks, the limits of the bot and its
 * catalog of events, who can do what, and Sign out of this browser or of every one (with a hosting platform, which
 * keeps no session here, Sign out only).
 */
import { useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { CalendarDays, ChartColumn, Clock, Gift, LogOut, Sparkles, Users } from 'lucide-react';
import { useSignOut } from '@admin/api/mutations';
import { useSettings } from '@admin/api/queries';
import { AllianceTag } from '@admin/domain';
import { PageError } from '@admin/layout/PageState';
import { profileFacts, signInMethod } from '@admin/lib/account';
import { roleLine, useScope } from '@admin/lib/scope';
import { useUi } from '@admin/store/ui';
import { fmtDateTime } from '@shared/lib/format';
import { Avatar, Badge, Card, ConfirmDialog, Input, PageHeader, Skeleton, Switch } from '@shared/ui';
import { SettingsPermissions } from './SettingsPermissions';

function Fact({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-4 border-b border-line py-2.5 last:border-0">
      <dt className="text-sm text-ink-muted">{label}</dt>
      <dd className="text-right text-sm font-medium text-ink">{value}</dd>
    </div>
  );
}

export default function SettingsPage() {
  const { me } = useScope();
  const signOut = useSignOut();
  const settings = useSettings();
  const theme = useUi((s) => s.theme);
  const toggleTheme = useUi((s) => s.toggleTheme);
  const [everywhere, setEverywhere] = useState(false);
  const info = settings.data;
  // With a hosting platform the panel keeps no session (no end date): nothing to end everywhere, Sign out goes to the
  // platform.
  const ownSessions = me.sessionExpiresAt !== null;

  return (
    <div>
      <PageHeader
        title="Settings"
        subtitle="Your profile, how the panel looks and what the bot limits are."
      />
      <div className="grid gap-5 xl:grid-cols-2">
        <div className="space-y-5">
          <Card title="Profile">
            <div className="mb-3 flex items-center gap-3">
              <Avatar name={me.discordName} size="lg" />
              <div className="min-w-0">
                <div className="truncate font-display text-lg font-semibold text-ink">{me.discordName}</div>
                <Badge tone="success" dot>
                  {signInMethod(me)}
                </Badge>
              </div>
            </div>
            <dl>
              {profileFacts(me).map(([label, value]) => (
                <Fact key={label} label={label} value={value} />
              ))}
              <Fact label="Role" value={roleLine(me)} />
              <Fact
                label="Alliance"
                value={me.alliance ? <AllianceTag alliance={me.alliance} showName /> : 'All alliances'}
              />
              {me.sessionExpiresAt !== null && (
                <Fact label="Session ends" value={fmtDateTime(me.sessionExpiresAt)} />
              )}
            </dl>
            <div className="mt-4 flex flex-wrap gap-2">
              <button
                type="button"
                className="btn-outline btn-sm"
                disabled={signOut.isPending}
                onClick={() => signOut.mutate({})}
              >
                <LogOut className="h-3.5 w-3.5" />
                Sign out
              </button>
              {ownSessions && (
                <button
                  type="button"
                  className="btn-ghost btn-sm"
                  disabled={signOut.isPending}
                  onClick={() => setEverywhere(true)}
                >
                  Sign out everywhere
                </button>
              )}
            </div>
          </Card>

          <Card title="Display">
            <Switch
              checked={theme === 'dark'}
              onChange={() => toggleTheme()}
              label="Dark theme"
              description="Easier on the eyes at night. Saved on this device."
            />
            <div className="mt-5">
              <Input
                label="Time zone"
                value="UTC"
                readOnly
                icon={Clock}
                hint="UTC, like the bot and the game reset. Every time in the panel is UTC."
              />
            </div>
          </Card>

          {me.role === 'admin' && me.modules.ai && (
            <Card
              title="AI"
              subtitle="The model, the effort, the budget and the hourly limit of the AI features, and what they cost."
            >
              <div className="flex flex-wrap gap-2">
                <Link to="/settings/ai" className="btn-outline btn-sm">
                  <Sparkles className="h-3.5 w-3.5" aria-hidden />
                  AI settings
                </Link>
                <Link to="/ai-usage" className="btn-ghost btn-sm">
                  <ChartColumn className="h-3.5 w-3.5" aria-hidden />
                  AI usage
                </Link>
              </div>
            </Card>
          )}

          <Card title="Bot limits" subtitle="Set by the bot. You can read them here, not change them.">
            {settings.isPending ? (
              <Skeleton className="h-32 w-full" />
            ) : settings.isError || !info ? (
              <PageError error={settings.error} retry={() => void settings.refetch()} />
            ) : (
              <div className="grid gap-5 sm:grid-cols-2">
                {me.modules.giftcodes && (
                  <div>
                    <h3 className="mb-1 flex items-center gap-2 font-display text-sm font-semibold text-ink">
                      <Gift className="h-4 w-4 text-accent-600" />
                      Gift codes
                    </h3>
                    <dl>
                      <Fact label="Source check" value={`Every ${info.limits.pollEveryMin} min`} />
                      <Fact label="New codes per check" value={`Max ${info.limits.maxNewCodesPerPoll}`} />
                      {me.modules.giftcodeRedeem && (
                        <>
                          <Fact label="Attempts per account" value={info.limits.maxAttempts} />
                          <Fact label="Backfill for new members" value={`${info.limits.backfillDays} days`} />
                        </>
                      )}
                    </dl>
                  </div>
                )}
                {me.modules.events && (
                  <div>
                    <h3 className="mb-1 flex items-center gap-2 font-display text-sm font-semibold text-ink">
                      <CalendarDays className="h-4 w-4 text-accent-600" />
                      Events
                    </h3>
                    <dl>
                      <Fact label="Reminders" value={`Max ${info.limits.maxReminders}`} />
                      <Fact label="Answer options" value={`Max ${info.limits.maxOptions}`} />
                      <Fact
                        label="Occurrence ends"
                        value={`${info.limits.closeAfterMin} min after the end`}
                      />
                    </dl>
                  </div>
                )}
                <div>
                  <h3 className="mb-1 flex items-center gap-2 font-display text-sm font-semibold text-ink">
                    <Users className="h-4 w-4 text-accent-600" />
                    Members
                  </h3>
                  <dl>
                    <Fact label="Farm accounts" value={`Max ${info.limits.maxFarmAccounts}`} />
                  </dl>
                </div>
              </div>
            )}
          </Card>
        </div>

        <div className="space-y-5">
          {info && <SettingsPermissions role={me.role} rows={info.permissions} />}
          {info && me.modules.events && info.presets.length > 0 && (
            <Card title="Event catalog" subtitle="The events the bot offers when someone creates one.">
              <ul className="divide-y divide-line">
                {info.presets.map((p) => (
                  <li key={p.key ?? p.name} className="flex items-start gap-3 py-2.5">
                    <span className="text-lg leading-none" aria-hidden>
                      {p.emoji}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block text-sm font-medium text-ink">{p.name}</span>
                      <span className="block text-xs text-ink-muted">{p.description}</span>
                    </span>
                    <Badge tone={p.scope === 'state' ? 'accent' : 'neutral'}>
                      {p.scope === 'state' ? 'Whole state' : 'Alliance'}
                    </Badge>
                  </li>
                ))}
              </ul>
            </Card>
          )}
        </div>
      </div>

      {ownSessions && (
        <ConfirmDialog
          open={everywhere}
          onClose={() => setEverywhere(false)}
          danger
          title="Sign out everywhere?"
          confirmLabel="Sign out everywhere"
          text="Every session of yours ends: this browser and every other one where you signed in to the panel."
          onConfirm={() => signOut.mutate({ everywhere: true })}
        />
      )}
    </div>
  );
}
