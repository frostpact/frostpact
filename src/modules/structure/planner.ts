import { PermissionsBitField } from 'discord.js';
import type { ForumTag, ForumTagSpec, GuildSnapshot, SnapshotOverwrite } from '../../core/gateway/types.ts';
import { refId, type ManagedObject, type ObjectRef } from '../../core/managed.ts';
import { desiredOverwrites, type OverwriteKind } from './overwrites.ts';
import {
  channelAccess,
  rolePermissions,
  type Template,
  type TemplateCategory,
  type TemplateChannel,
} from './template.ts';
import type { AllianceRef, DesiredOverwrite, Plan, PlanIssue, PlanOp, TargetRef } from './types.ts';

export interface PlanInput {
  template: Template;
  alliances: readonly AllianceRef[];
  managed: readonly ManagedObject[];
  snapshot: GuildSnapshot;
  /** Panel message ids that still exist on Discord. */
  alivePanelIds: ReadonlySet<string>;
  /** Channels created by the bot outside the template (temporary channels, tickets). */
  ignoredChannelIds: ReadonlySet<string>;
  adminRoleId: string;
  knownPanels: ReadonlySet<string>;
}

const ALLIANCE_ROLE_KEYS = ['member', 'r4', 'r5'] as const;

/** Discord allows 20 tags per forum channel. */
export const FORUM_TAG_LIMIT = 20;

export function fill(text: string, tag: string | null): string {
  if (tag === null) return text;
  return text.replaceAll('{TAG}', tag.toUpperCase()).replaceAll('{tag}', tag.toLowerCase());
}

export function overwritesMatch(
  desired: readonly DesiredOverwrite[],
  actual: readonly SnapshotOverwrite[],
  resolve: (t: TargetRef) => string | null,
): boolean {
  const wanted = new Map<string, DesiredOverwrite>();
  for (const d of desired) {
    const id = resolve(d.target);
    if (id === null) return false;
    wanted.set(id, d);
  }
  if (wanted.size !== actual.length) return false;
  return actual.every((a) => {
    const w = wanted.get(a.id);
    return w !== undefined && w.allow === a.allow && w.deny === a.deny;
  });
}

/** The tags a forum channel of the template wants: its own, then one per active alliance (TAG). */
export function wantedTags(channel: TemplateChannel, alliances: readonly AllianceRef[]): string[] {
  return [...(channel.tags ?? []), ...(channel.allianceTags ? alliances.map((a) => a.tag) : [])];
}

/**
 * The new tag list of a forum: every current tag (none is deleted, old posts may carry it), moderated when
 * wanted, then the wanted names it lacks while there is room. `tags` is null when nothing changes.
 */
export function planForumTags(
  current: readonly ForumTag[],
  wanted: readonly string[],
): { tags: ForumTagSpec[] | null; skipped: string[] } {
  const want = new Set(wanted);
  const have = new Set(current.map((t) => t.name));
  let changed = false;
  const tags: ForumTagSpec[] = current.map((t) => {
    const moderated = t.moderated || want.has(t.name);
    if (moderated !== t.moderated) changed = true;
    return { id: t.id, name: t.name, moderated };
  });
  const skipped: string[] = [];
  for (const name of wanted) {
    if (have.has(name)) continue;
    if (tags.length >= FORUM_TAG_LIMIT) {
      skipped.push(name);
      continue;
    }
    tags.push({ name, moderated: true });
    have.add(name);
    changed = true;
  }
  return { tags: changed ? tags : null, skipped };
}

export function buildPlan(input: PlanInput): Plan {
  const { template, alliances, snapshot } = input;
  const ops: PlanOp[] = [];
  const issues: PlanIssue[] = [];
  const created = new Set<string>();
  const managedByRef = new Map(input.managed.map((m) => [refId(m), m] as const));

  const existing = (ref: ObjectRef): string | null => {
    const m = managedByRef.get(refId(ref));
    if (!m) return null;
    if (ref.kind === 'role') return snapshot.roles.has(m.discordId) ? m.discordId : null;
    if (ref.kind === 'panel') return input.alivePanelIds.has(m.discordId) ? m.discordId : null;
    return snapshot.channels.has(m.discordId) ? m.discordId : null;
  };
  const resolveTarget = (t: TargetRef): string | null => {
    if (t.type === 'everyone') return snapshot.everyoneRoleId;
    if (t.type === 'bot') return snapshot.botUserId;
    return existing({ kind: 'role', key: t.key, allianceId: t.allianceId });
  };

  // permissions null: the template leaves the role's server-level permissions alone (alliance roles too).
  const roles: { ref: ObjectRef; name: string; permissions: bigint | null }[] = [
    ...template.roles.map((r) => ({
      ref: { kind: 'role' as const, key: r.key, allianceId: null },
      name: r.name,
      permissions: rolePermissions(r),
    })),
    ...alliances.flatMap((a) =>
      ALLIANCE_ROLE_KEYS.map((k) => ({
        ref: { kind: 'role' as const, key: k, allianceId: a.id },
        name: fill(template.allianceRoles[k], a.tag),
        permissions: null,
      })),
    ),
  ];
  /** Discord lets the bot give a role only the permissions the bot has. */
  const checkBotHas = (name: string, permissions: bigint) => {
    const missing = permissions & ~snapshot.botPermissions;
    if (missing === 0n) return;
    issues.push({
      blocking: true,
      message: `The bot cannot give role "${name}" permissions it does not have: ${new PermissionsBitField(missing).toArray().join(', ')}. Add them to the bot's role in Server Settings → Roles.`,
    });
  };
  for (const { ref, name, permissions } of roles) {
    const id = existing(ref);
    if (id === null) {
      ops.push({ op: 'create_role', ref, name, permissions: permissions ?? 0n });
      if (permissions !== null) checkBotHas(name, permissions);
      created.add(refId(ref));
      continue;
    }
    const role = snapshot.roles.get(id);
    if (!role) continue;
    if (role.position >= snapshot.botTopRolePosition) {
      issues.push({
        blocking: true,
        message: `Role "${role.name}" is above the bot's role. Move the bot's role above it in Server Settings → Roles.`,
      });
    }
    if (permissions !== null && role.permissions !== permissions) {
      // Discord lets the bot set a role's permissions only if it has each one it would remove too.
      const stuck = role.permissions & ~permissions & ~snapshot.botPermissions;
      if (stuck !== 0n) {
        issues.push({
          blocking: true,
          message: `Role "${role.name}" has permissions the bot cannot remove: ${new PermissionsBitField(stuck).toArray().join(', ')}. Remove them by hand in Server Settings → Roles.`,
        });
      } else {
        ops.push({ op: 'set_role_permissions', ref, name: role.name, permissions });
      }
      // Both problems in one /setup run: the permissions to remove by hand and those the bot cannot give.
      checkBotHas(role.name, permissions);
    }
  }

  const sync = (
    ref: ObjectRef,
    name: string,
    type: OverwriteKind,
    parent: ObjectRef | null,
    overwrites: DesiredOverwrite[],
  ) => {
    const id = existing(ref);
    if (id === null) {
      if (type === 'category') ops.push({ op: 'create_category', ref, name, overwrites });
      else if (parent) ops.push({ op: 'create_channel', ref, name, type, parent, overwrites });
      created.add(refId(ref));
      return;
    }
    const actual = snapshot.channels.get(id);
    if (actual && !overwritesMatch(overwrites, actual.overwrites, resolveTarget)) {
      ops.push({ op: 'set_overwrites', ref, overwrites });
    }
  };

  const groups: { category: TemplateCategory; alliance: AllianceRef | null }[] = [
    ...template.categories.map((category) => ({ category, alliance: null })),
    ...alliances.map((alliance) => ({ category: template.allianceCategory, alliance })),
  ];
  for (const { category, alliance } of groups) {
    const allianceId = alliance?.id ?? null;
    const tag = alliance?.tag ?? null;
    const ctx = { alliances, ownAllianceId: allianceId };
    const catRef: ObjectRef = { kind: 'category', key: category.key, allianceId };
    sync(catRef, fill(category.name, tag), 'category', null, desiredOverwrites(category, ctx, 'category'));
    for (const channel of category.channels) {
      const chRef: ObjectRef = { kind: 'channel', key: channel.key, allianceId };
      const name = fill(channel.name, tag);
      const forum = channel.type === 'forum';
      if (forum && !snapshot.community && existing(chRef) === null) {
        // Discord creates forum channels only on Community servers.
        issues.push({ blocking: false, message: `Enable Community in Server Settings to create #${name}.` });
        continue;
      }
      sync(
        chRef,
        name,
        channel.type,
        catRef,
        desiredOverwrites(channelAccess(category, channel), ctx, channel.type),
      );
      if (forum) {
        const id = existing(chRef);
        const current = id === null ? [] : (snapshot.channels.get(id)?.tags ?? []);
        const { tags, skipped } = planForumTags(current, wantedTags(channel, alliances));
        if (tags) ops.push({ op: 'set_forum_tags', ref: chRef, name, tags });
        if (skipped.length > 0) {
          issues.push({
            blocking: false,
            message: `#${name} has room for ${FORUM_TAG_LIMIT} tags: no tag for ${skipped.join(', ')}.`,
          });
        }
      }
      if (channel.panel === undefined) continue;
      if (!input.knownPanels.has(channel.panel)) {
        issues.push({
          blocking: false,
          message: `Panel "${channel.panel}" (channel ${name}) is not provided by any enabled module.`,
        });
        continue;
      }
      const panelRef: ObjectRef = { kind: 'panel', key: channel.panel, allianceId };
      if (created.has(refId(chRef)) || existing(panelRef) === null) {
        ops.push({ op: 'post_panel', ref: panelRef, panel: channel.panel, channel: chRef, inForum: forum });
      }
    }
  }

  const managedIds = new Set(input.managed.map((m) => m.discordId));
  const unmanagedChannels = [...snapshot.channels.values()]
    .filter((c) => !managedIds.has(c.id) && !input.ignoredChannelIds.has(c.id))
    .map((c) => c.name)
    .sort();
  const unmanagedRoles = [...snapshot.roles.values()]
    .filter(
      (r) =>
        !managedIds.has(r.id) && !r.managed && r.id !== snapshot.everyoneRoleId && r.id !== input.adminRoleId,
    )
    .map((r) => r.name)
    .sort();

  return { ops, issues, unmanaged: { channels: unmanagedChannels, roles: unmanagedRoles } };
}

export function describeOp(op: PlanOp): string {
  switch (op.op) {
    case 'create_role':
      return `create role "${op.name}"`;
    case 'set_role_permissions':
      return `fix the server permissions of role "${op.name}"`;
    case 'create_category':
      return `create category "${op.name}"`;
    case 'create_channel':
      return `create ${op.type} channel "${op.name}"`;
    case 'set_overwrites':
      return `fix permissions of ${op.ref.kind} "${op.ref.key}"${op.ref.allianceId === null ? '' : ` (alliance #${op.ref.allianceId})`}`;
    case 'set_forum_tags':
      return `update the tags of forum "${op.name}"`;
    case 'post_panel':
      return `post the ${op.panel} panel${op.inForum ? ' as a pinned post' : ''}`;
  }
}
