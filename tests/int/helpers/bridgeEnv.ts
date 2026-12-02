import type { Db } from '../../../src/core/db/client.ts';
import type { LiveEvent } from '../../../src/core/live.ts';
import { BridgeInbox } from '../../../src/modules/bridge/inbox.ts';
import { adminEnv, type AdminEnvOptions } from './adminEnv.ts';
import type { PlayerDataProvider } from '../../../src/adapters/playerData.ts';
import type { FakePlayerData } from '../../fakes/fakePlayerData.ts';

/** adminEnv with the chat of the portal: linked channels, Discord messages as the gateway delivers them, the live events. */
export async function bridgeEnv<P extends PlayerDataProvider = FakePlayerData>(
  db: Db,
  opts: AdminEnvOptions<P> = {},
) {
  const e = await adminEnv(db, {}, { ...opts, chat: true });
  const { bridge } = e;
  if (!bridge) throw new Error('bridgeEnv needs the chat of the portal');
  const events: LiveEvent[] = [];
  e.live.subscribe((event) => void events.push(event));

  /** A linked channel: a webhook on the fake server, a row of portal_channels and the set in memory. */
  const linkRow = async (channelId: string) => {
    const hook = await e.gw.createWebhook(channelId, 'Test portal', null);
    const inserted = await bridge.repo.insertChannel({
      channelId,
      kind: 'linked',
      parentId: null,
      webhookId: hook.id,
      webhookTokenEnc: bridge.vault.seal(channelId, hook.token),
      linkedBy: null,
      linkedAt: e.clock.now,
    });
    if (!inserted) throw new Error(`channel ${channelId} is already linked`);
    bridge.linked.add(channelId);
    return { channelId, hook };
  };

  /** A user writes in a channel on Discord and the gateway tells the inbox; returns the Discord id and the answer. */
  const discordSays = async (
    channelId: string,
    userId: string,
    content: string,
    opts: Parameters<typeof e.gw.addChatMessage>[3] = {},
  ) => {
    const id = e.gw.addChatMessage(channelId, userId, content, opts);
    const result = await bridge.inbox.created(e.gw.chatOf(id));
    return { id, result };
  };

  const channelOf = async (key: string, allianceId: number | null = null): Promise<string> => {
    const id = await e.setup.channelId(key, allianceId);
    if (!id) throw new Error(`no channel ${key}`);
    return id;
  };

  /** An inbox like the one of the bridge, started at another time (the catch-up of our own messages). */
  const inboxStartedAt = (startedAt: Date) =>
    new BridgeInbox({
      repo: bridge.repo,
      access: bridge.access,
      linked: bridge.linked,
      identities: bridge.deps.identities,
      allianceRoles: bridge.deps.allianceRoles,
      gateway: bridge.deps.gateway,
      live: bridge.deps.live,
      audit: bridge.deps.audit,
      logger: bridge.deps.logger,
      now: bridge.deps.now,
      startedAt,
    });

  return { ...e, bridge, events, linkRow, discordSays, channelOf, inboxStartedAt };
}
