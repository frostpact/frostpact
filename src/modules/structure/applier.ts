import { errorMessage } from '../../core/logger.ts';
import type {
  GuildGateway,
  GuildIdentity,
  MessagePayloadLike,
  ResolvedOverwrite,
} from '../../core/gateway/types.ts';
import { refId, type ManagedStore, type ObjectRef } from '../../core/managed.ts';
import type { PanelRegistry } from '../../core/panels.ts';
import { describeOp } from './planner.ts';
import type { DesiredOverwrite, Plan } from './types.ts';

export interface ResolveIds {
  everyoneRoleId: string;
  botUserId: string;
  roleId: (key: string, allianceId: number | null) => string | undefined;
}

export function resolveOverwrites(
  desired: readonly DesiredOverwrite[],
  ids: ResolveIds,
): ResolvedOverwrite[] {
  return desired.map((d): ResolvedOverwrite => {
    if (d.target.type === 'everyone')
      return { id: ids.everyoneRoleId, type: 'role', allow: d.allow, deny: d.deny };
    if (d.target.type === 'bot') return { id: ids.botUserId, type: 'member', allow: d.allow, deny: d.deny };
    const id = ids.roleId(d.target.key, d.target.allianceId);
    if (!id)
      throw new Error(`role "${d.target.key}" (alliance ${d.target.allianceId ?? '-'}) does not exist`);
    return { id, type: 'role', allow: d.allow, deny: d.deny };
  });
}

/** The title of a panel posted in a forum: the title of its header. */
function postTitle(payload: MessagePayloadLike, panel: string): string {
  return (payload.embeds?.[0]?.data.title ?? panel).slice(0, 100);
}

export interface ApplyDeps {
  gateway: GuildGateway;
  managed: ManagedStore;
  panels: PanelRegistry;
  identity: GuildIdentity;
}

export interface ApplyReport {
  executed: number;
  total: number;
  error: string | null;
}

export async function applyPlan(plan: Plan, deps: ApplyDeps): Promise<ApplyReport> {
  const registry = new Map<string, string>();
  for (const m of await deps.managed.list()) registry.set(refId(m), m.discordId);
  const idOf = (ref: ObjectRef): string => {
    const id = registry.get(refId(ref));
    if (!id) throw new Error(`${ref.kind} "${ref.key}" has no Discord id`);
    return id;
  };
  const ids: ResolveIds = {
    ...deps.identity,
    roleId: (key, allianceId) => registry.get(refId({ kind: 'role', key, allianceId })),
  };
  const save = async (ref: ObjectRef, discordId: string, channelId: string | null = null) => {
    await deps.managed.upsert({ ...ref, discordId, channelId });
    registry.set(refId(ref), discordId);
  };

  let executed = 0;
  for (const op of plan.ops) {
    try {
      switch (op.op) {
        case 'create_role':
          await save(op.ref, await deps.gateway.createRole(op.name, op.permissions));
          break;
        case 'set_role_permissions':
          await deps.gateway.setRolePermissions(idOf(op.ref), op.permissions);
          break;
        case 'create_category':
          await save(
            op.ref,
            await deps.gateway.createCategory(op.name, resolveOverwrites(op.overwrites, ids)),
          );
          break;
        case 'create_channel':
          await save(
            op.ref,
            await deps.gateway.createChannel({
              name: op.name,
              type: op.type,
              parentId: idOf(op.parent),
              overwrites: resolveOverwrites(op.overwrites, ids),
            }),
          );
          break;
        case 'set_overwrites':
          await deps.gateway.setOverwrites(idOf(op.ref), resolveOverwrites(op.overwrites, ids));
          break;
        case 'set_forum_tags':
          await deps.gateway.setForumTags(idOf(op.ref), op.tags);
          break;
        case 'post_panel': {
          const channelId = idOf(op.channel);
          const payload = await deps.panels.render(op.panel, { allianceId: op.ref.allianceId });
          if (!op.inForum) {
            await save(op.ref, await deps.gateway.sendMessage(channelId, payload), channelId);
            break;
          }
          // The post holds the panel message, whose id is the post's: both ids are the post.
          const postId = await deps.gateway.createPost(channelId, {
            name: postTitle(payload, op.panel),
            message: payload,
            tagIds: [],
          });
          await save(op.ref, postId, postId);
          await deps.gateway.updatePost(postId, { pinned: true, locked: true });
          break;
        }
      }
      executed++;
    } catch (err) {
      return {
        executed,
        total: plan.ops.length,
        // The message of a failed query without its parameters.
        error: `${describeOp(op)}: ${errorMessage(err)}`,
      };
    }
  }
  return { executed, total: plan.ops.length, error: null };
}
