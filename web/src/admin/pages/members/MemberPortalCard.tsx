/** Card "Portal" of the member page: the personal link, the devices, sign out and the Discord account. */
import { useState } from 'react';
import { Link2, LogOut, UserPlus, VolumeX } from 'lucide-react';
import type { DiscordUser, PortalLinkResult } from '@api/admin';
import {
  actionFailed,
  actionFeedback,
  useCreatePortalLink,
  useLinkDiscord,
  useRevokePortalSessions,
  useSilenceMember,
} from '@admin/api/mutations';
import { useMemberPortal } from '@admin/api/queries';
import { errorText } from '@admin/layout/PageState';
import { feedback } from '@admin/store/ui';
import { fmtDateTime, fmtRelative } from '@shared/lib/format';
import { Button, Card, ConfirmDialog, Modal, Skeleton } from '@shared/ui';
import { DiscordUserPicker } from './AddMemberParts';
import { PortalLinkModal } from './PortalLinkModal';
import { SilenceModal } from './SilenceModal';

export function MemberPortalCard({ memberId, approved }: { memberId: string; approved: boolean }) {
  const portal = useMemberPortal(memberId);
  const createLink = useCreatePortalLink();
  const revoke = useRevokePortalSessions();
  const link = useLinkDiscord();
  const silence = useSilenceMember();
  const [shown, setShown] = useState<PortalLinkResult | null>(null);
  const [signOut, setSignOut] = useState(false);
  const [silencing, setSilencing] = useState(false);
  const [lifting, setLifting] = useState(false);
  const [picking, setPicking] = useState(false);
  const [user, setUser] = useState<DiscordUser | null>(null);

  const data = portal.data;
  const makeLink = () =>
    createLink.mutate(memberId, { onSuccess: setShown, onError: (err) => actionFailed(err) });
  const closePicker = () => {
    setPicking(false);
    setUser(null);
  };

  return (
    <Card title="Portal" subtitle="Sign-in to the web portal, for players with or without Discord">
      {portal.isPending ? (
        <Skeleton className="h-16 w-full" />
      ) : !data ? (
        <p role="alert" className="text-sm text-danger">
          {errorText(portal.error)}
        </p>
      ) : (
        <div className="space-y-4">
          <div className="text-sm text-ink">
            {data.lastSeenAt ? (
              <span title={fmtDateTime(data.lastSeenAt)}>Last used {fmtRelative(data.lastSeenAt)}</span>
            ) : (
              <span className="text-ink-muted">Never signed in</span>
            )}
          </div>
          {data.devices.length > 0 && (
            <ul className="divide-y divide-line rounded-xl border border-line px-3">
              {data.devices.map((d) => (
                <li key={`${d.device}-${d.createdAt}`} className="py-2 text-[13px] text-ink">
                  {d.device} <span className="text-ink-muted">· {fmtRelative(d.lastSeenAt)}</span>
                </li>
              ))}
            </ul>
          )}
          {data.link && (
            <p className="text-[13px] text-ink-muted">
              Sign-in link valid until {fmtDateTime(data.link.expiresAt)}
            </p>
          )}
          {!data.hasDiscord && data.silence && (
            <p className="text-[13px] text-ink">
              Silenced until {fmtDateTime(data.silence.until)}: {data.silence.reason}
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            {data.canLink && (
              <Button size="sm" icon={Link2} onClick={makeLink} loading={createLink.isPending}>
                Create sign-in link
              </Button>
            )}
            {data.canLink && data.devices.length > 0 && (
              <Button size="sm" variant="outline" icon={LogOut} onClick={() => setSignOut(true)}>
                Sign out of the portal
              </Button>
            )}
            {data.canLink && !data.hasDiscord && approved && (
              <Button size="sm" variant="outline" icon={UserPlus} onClick={() => setPicking(true)}>
                Link Discord account
              </Button>
            )}
            {!data.hasDiscord && data.canSilence && (
              <Button size="sm" variant="outline" icon={VolumeX} onClick={() => setSilencing(true)}>
                Silence in the portal
              </Button>
            )}
            {!data.hasDiscord && data.canSilence && data.silence && (
              <Button size="sm" variant="outline" onClick={() => setLifting(true)}>
                Lift silence
              </Button>
            )}
          </div>
        </div>
      )}

      <SilenceModal memberId={memberId} open={silencing} onClose={() => setSilencing(false)} />
      <ConfirmDialog
        open={lifting}
        onClose={() => setLifting(false)}
        title="Lift the silence of this member?"
        text="They can write in the portal chat again."
        confirmLabel="Lift silence"
        onConfirm={() =>
          silence.mutate(
            { id: memberId, minutes: null, reason: '' },
            {
              onSuccess: (res) => actionFeedback(res.message, undefined, res),
              onError: (err) => actionFailed(err),
            },
          )
        }
      />
      <PortalLinkModal
        link={shown}
        onClose={() => {
          setShown(null);
          createLink.reset();
        }}
      />
      <ConfirmDialog
        open={signOut}
        onClose={() => setSignOut(false)}
        title="Sign out of the portal on every device?"
        text="The player will have to sign in again with a new link."
        confirmLabel="Sign out"
        danger
        onConfirm={() => {
          setSignOut(false);
          revoke.mutate(memberId, {
            onSuccess: (res) => actionFeedback('Signed out of the portal', undefined, res),
            onError: (err) => actionFailed(err),
          });
        }}
      />
      <Modal
        open={picking}
        onClose={closePicker}
        title="Link Discord account"
        closeDisabled={link.isPending}
        footer={
          <>
            <Button variant="outline" onClick={closePicker} disabled={link.isPending}>
              Cancel
            </Button>
            <Button
              loading={link.isPending}
              onClick={() => {
                if (!user) {
                  feedback('Pick the Discord user first.', undefined, 'warning');
                  return;
                }
                link.mutate(
                  { id: memberId, userId: user.id },
                  {
                    onSuccess: (res) => {
                      closePicker();
                      actionFeedback(`Discord account linked: @${user.username}`, undefined, res);
                    },
                    onError: (err) => actionFailed(err),
                  },
                );
              }}
            >
              Confirm
            </Button>
          </>
        }
      >
        <p className="mb-3 text-[13px] text-ink-muted">
          The player keeps their data and gets the roles and the nickname of this Discord user.
        </p>
        <DiscordUserPicker value={user} onChange={setUser} disabled={link.isPending} />
      </Modal>
    </Card>
  );
}
