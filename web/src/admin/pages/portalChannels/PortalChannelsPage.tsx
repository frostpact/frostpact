/**
 * Portal channels (/portal-channels, Admins only): the text channels of the server the
 * members can read and write from the portal. Who sees each one follows the permissions of Discord.
 */
import { useState } from 'react';
import { MessagesSquare } from 'lucide-react';
import type { PortalChannelOption } from '@api/admin';
import { actionFailed, actionFeedback, useSetPortalChannel } from '@admin/api/mutations';
import { usePortalChannels } from '@admin/api/queries';
import { PageError } from '@admin/layout/PageState';
import { useScope } from '@admin/lib/scope';
import { Badge, Card, ConfirmDialog, EmptyState, PageHeader, Skeleton, Switch } from '@shared/ui';
import { PortalChatNote } from './PortalChatNote';

export default function PortalChannelsPage() {
  const { me } = useScope();
  const query = usePortalChannels();
  const setChannel = useSetPortalChannel();
  const [unlinking, setUnlinking] = useState<PortalChannelOption | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const change = (channel: PortalChannelOption, on: boolean) => {
    setBusy(channel.id);
    setChannel.mutate(
      { channelId: channel.id, on },
      {
        onSuccess: (res) => actionFeedback(res.message, undefined, res),
        onError: (err) => actionFailed(err),
        onSettled: () => setBusy(null),
      },
    );
  };

  const header = (
    <>
      <PageHeader
        title="Portal channels"
        subtitle="The channels members can read and write from the portal. Who sees each one follows the permissions of Discord."
      />
      <PortalChatNote url={me.portalChatUrl} />
    </>
  );
  if (query.isPending) {
    return (
      <div aria-busy="true">
        {header}
        <Skeleton className="h-40 w-full" />
      </div>
    );
  }
  if (query.isError) return <PageError error={query.error} retry={() => void query.refetch()} />;
  const groups = query.data.groups.filter((g) => g.channels.length > 0);

  return (
    <div>
      {header}
      {groups.length === 0 ? (
        <EmptyState icon={MessagesSquare} title="No text channels." />
      ) : (
        <div className="space-y-4">
          {groups.map((g) => (
            <Card key={g.category?.id ?? 'none'} title={g.category?.name ?? 'No category'}>
              <ul className="divide-y divide-line">
                {g.channels.map((c) => {
                  const blocked = !c.linked && !c.botCanLink;
                  const hint = `portal-channel-hint-${c.id}`;
                  return (
                    <li key={c.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
                      <span className="flex items-center gap-2 text-sm font-medium text-ink">
                        #{c.name}
                        {c.kind === 'announcement' && <Badge tone="info">Announcements</Badge>}
                      </span>
                      <span className="flex flex-col items-end gap-1">
                        <Switch
                          checked={c.linked}
                          aria-label={`In the portal: #${c.name}`}
                          aria-describedby={blocked ? hint : undefined}
                          label="In the portal"
                          disabled={blocked || busy === c.id}
                          onChange={(on) => (on ? change(c, true) : setUnlinking(c))}
                        />
                        {blocked && (
                          <span id={hint} className="text-xs text-ink-muted">
                            The bot needs Manage Webhooks in this channel.
                          </span>
                        )}
                      </span>
                    </li>
                  );
                })}
              </ul>
            </Card>
          ))}
        </div>
      )}
      <ConfirmDialog
        open={unlinking !== null}
        onClose={() => setUnlinking(null)}
        title={`Unlink #${unlinking?.name ?? ''} from the portal?`}
        text="The messages saved for the portal are deleted and portal members stop seeing the channel. On Discord nothing changes."
        confirmLabel="Unlink"
        danger
        onConfirm={() => unlinking && change(unlinking, false)}
      />
    </div>
  );
}
