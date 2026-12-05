/**
 * Portal channels (/portal-channels, Admins only): the text channels and the forums of the server the
 * members can read and write from the portal. Who sees each one follows the permissions of Discord.
 */
import { useState } from 'react';
import { MessagesSquare } from 'lucide-react';
import type { PortalChannelOption } from '@api/admin';
import { actionFailed, actionFeedback, useSetPortalChannel } from '@admin/api/mutations';
import { usePortalChannels } from '@admin/api/queries';
import { PageError } from '@admin/layout/PageState';
import { useScope } from '@admin/lib/scope';
import { Card, ConfirmDialog, EmptyState, PageHeader, Skeleton } from '@shared/ui';
import { PortalChannelItem } from './PortalChannelItem';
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
        subtitle="The channels and forums members can read and write from the portal. Who sees each one follows the permissions of Discord."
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
        <EmptyState icon={MessagesSquare} title="No text channels or forums." />
      ) : (
        <div className="space-y-4">
          {groups.map((g) => (
            <Card key={g.category?.id ?? 'none'} title={g.category?.name ?? 'No category'}>
              <ul className="divide-y divide-line">
                {g.channels.map((c) => (
                  <PortalChannelItem
                    key={c.id}
                    channel={c}
                    busy={busy === c.id}
                    onLink={() => change(c, true)}
                    onUnlink={() => setUnlinking(c)}
                  />
                ))}
              </ul>
            </Card>
          ))}
        </div>
      )}
      <ConfirmDialog
        open={unlinking !== null}
        onClose={() => setUnlinking(null)}
        title={`Unlink #${unlinking?.name ?? ''} from the portal?`}
        text={
          unlinking?.kind === 'forum' || unlinking?.kind === 'media'
            ? 'The posts of the forum and the messages saved for the portal are deleted, and portal members stop seeing the forum. On Discord nothing changes.'
            : 'The messages saved for the portal are deleted and portal members stop seeing the channel. On Discord nothing changes.'
        }
        confirmLabel="Unlink"
        danger
        onConfirm={() => unlinking && change(unlinking, false)}
      />
    </div>
  );
}
