import type { Db } from '../../../src/core/db/client.ts';
import type { Rank } from '../../../src/core/permissions.ts';
import { lookedUp } from '../../fakes/accountData.ts';
import { portalPerson, testIdentity } from '../../helpers/people.ts';
import { PERSONAS } from './adminEnv.ts';
import { portalEnv } from './portalEnv.ts';

export const CHANNELS = ['elm-chat', 'elm-announcements', 'elm-staff', 'general', 'oak-chat'] as const;

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** portalEnv with the five channels of the template linked, and the people of the chat tests. */
export async function chatEnv(
  db: Db,
  over: Parameters<typeof portalEnv>[1] = {},
  opts: Parameters<typeof portalEnv>[2] = {},
) {
  const e = await portalEnv(db, over, opts);
  const { bridge } = e;
  if (!bridge) throw new Error('chatEnv needs the chat of the portal');
  const view = await e.gw.permissionView();
  const ids = new Map([...view.channels.values()].map((c) => [c.name, c.id]));
  const idOf = (name: string): string => {
    const id = ids.get(name);
    if (!id) throw new Error(`no channel ${name}`);
    return id;
  };
  const link = async (name: string) => {
    const channelId = idOf(name);
    const hook = await e.gw.createWebhook(channelId, 'Test portal', null);
    await bridge.repo.insertChannel({
      channelId,
      kind: 'linked',
      parentId: null,
      webhookId: hook.id,
      webhookTokenEnc: bridge.vault.seal(channelId, hook.token),
      linkedBy: null,
      linkedAt: e.clock.now,
    });
    bridge.linked.add(channelId);
    return { channelId, hook };
  };
  for (const name of CHANNELS) await link(name);
  /** A person of the portal without Discord, approved in ELM (or the alliance given), nickname = the name capitalised. */
  const approved = async (name: string, rank: Rank, fid: string, alliance = e.elm) => {
    const p = await portalPerson(db, name);
    await e.members.addApproved(
      p.id,
      alliance.id,
      lookedUp(fid, { nickname: cap(name) }),
      rank,
      testIdentity(PERSONAS.vik.id),
      e.clock.now,
    );
    return p;
  };
  /** A person with Discord (a persona), approved in ELM. */
  const approvedPersona = async (persona: 'vik' | 'dax', rank: Rank, fid: string) => {
    const id = testIdentity(PERSONAS[persona].id);
    await e.members.addApproved(
      id,
      e.elm.id,
      lookedUp(fid, { nickname: cap(persona) }),
      rank,
      testIdentity(PERSONAS.vik.id),
      e.clock.now,
    );
    return id;
  };
  /** A user writes on Discord and the gateway tells the inbox. */
  const discordSays = async (channelName: string, userId: string, content: string) => {
    const id = e.gw.addChatMessage(idOf(channelName), userId, content);
    await bridge.inbox.created(e.gw.chatOf(id));
    return id;
  };
  const send = (cookie: string, channelName: string, body: unknown) =>
    e.portalSend('POST', `/api/portal/channels/${idOf(channelName)}/messages`, body, cookie);
  return { ...e, bridge, idOf, link, approved, approvedPersona, discordSays, send };
}
