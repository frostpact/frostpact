import { PermissionFlagsBits } from 'discord.js';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { z } from 'zod';

export const PRINCIPALS = [
  'everyone',
  'guest',
  'diplomat',
  'moderator',
  'members',
  'r4',
  'r5',
  'own-members',
  'own-r4',
  'own-r5',
] as const;
export type Principal = (typeof PRINCIPALS)[number];

const OWN: ReadonlySet<Principal> = new Set(['own-members', 'own-r4', 'own-r5']);
const key = z.string().regex(/^[a-z0-9-]+$/, 'keys use lowercase letters, digits and dashes');
const principals = z.array(z.enum(PRINCIPALS));

type PermissionName = keyof typeof PermissionFlagsBits;
const PERMISSION_NAMES = Object.keys(PermissionFlagsBits) as [PermissionName, ...PermissionName[]];

const roleSchema = z.strictObject({
  key,
  name: z.string().min(1).max(100),
  /** Server-level permissions the bot gives the role and puts back. Left out: the bot never touches them. */
  permissions: z.array(z.enum(PERMISSION_NAMES)).optional(),
});

const channelSchema = z.strictObject({
  key,
  name: z.string().min(1).max(100),
  type: z.enum(['text', 'voice', 'forum']).default('text'),
  panel: z.string().min(1).optional(),
  view: principals.optional(),
  send: principals.optional(),
  manage: principals.optional(),
  /** Forum channels: who writes in the posts. In a forum, send is creating posts. */
  reply: principals.optional(),
  /** Forum channels: the tags of the posts, which only the bot applies. */
  tags: z.array(z.string().min(1).max(20)).max(20).optional(),
  /** Forum channels: one more tag per active alliance, named after its TAG. */
  allianceTags: z.boolean().optional(),
});

const categorySchema = z.strictObject({
  key,
  name: z.string().min(1).max(100),
  view: principals.default([]),
  send: principals.default([]),
  manage: principals.default([]),
  channels: z.array(channelSchema).default([]),
});

const templateSchema = z.strictObject({
  version: z.literal(1),
  roles: z.array(roleSchema),
  allianceRoles: z.strictObject({ member: z.string().min(1), r4: z.string().min(1), r5: z.string().min(1) }),
  categories: z.array(categorySchema),
  allianceCategory: categorySchema,
});

export type Template = z.infer<typeof templateSchema>;
export type TemplateCategory = z.infer<typeof categorySchema>;
export type TemplateChannel = z.infer<typeof channelSchema>;
export type TemplateRole = z.infer<typeof roleSchema>;

/** The server-level permissions of a template role; null when the template leaves them alone. */
export function rolePermissions(role: TemplateRole): bigint | null {
  if (role.permissions === undefined) return null;
  return role.permissions.reduce((bits, name) => bits | PermissionFlagsBits[name], 0n);
}

export interface ResolvedAccess {
  view: Principal[];
  send: Principal[];
  manage: Principal[];
  /** Forum channels only; categories do not have it. */
  reply?: Principal[];
}

export function channelAccess(category: TemplateCategory, channel: TemplateChannel): ResolvedAccess {
  return {
    view: channel.view ?? category.view,
    send: channel.send ?? category.send,
    manage: channel.manage ?? category.manage,
    reply: channel.reply ?? [],
  };
}

function validate(t: Template): string[] {
  const errors: string[] = [];
  const noDuplicates = (label: string, keys: string[]) => {
    const seen = new Set<string>();
    for (const k of keys) {
      if (seen.has(k)) errors.push(`duplicate ${label} key "${k}"`);
      seen.add(k);
    }
  };
  noDuplicates(
    'role',
    t.roles.map((r) => r.key),
  );
  noDuplicates('category', [...t.categories.map((c) => c.key), t.allianceCategory.key]);
  noDuplicates(
    'channel',
    t.categories.flatMap((c) => c.channels.map((ch) => ch.key)),
  );
  noDuplicates(
    'alliance channel',
    t.allianceCategory.channels.map((ch) => ch.key),
  );

  const roleKeys = new Set(t.roles.map((r) => r.key));
  const check = (where: string, access: ResolvedAccess, allowOwn: boolean) => {
    const reply = access.reply ?? [];
    for (const p of [...access.view, ...access.send, ...access.manage, ...reply]) {
      if (OWN.has(p) && !allowOwn) errors.push(`${where}: "${p}" is only allowed in allianceCategory`);
      if ((p === 'guest' || p === 'diplomat' || p === 'moderator') && !roleKeys.has(p))
        errors.push(`${where}: role "${p}" is not defined`);
    }
    for (const p of access.send)
      if (!access.view.includes(p)) errors.push(`${where}: "${p}" can send but not view`);
    for (const p of access.manage)
      if (!access.send.includes(p)) errors.push(`${where}: "${p}" can manage but not send`);
    for (const p of reply)
      if (!access.view.includes(p)) errors.push(`${where}: "${p}" can reply but not view`);
  };
  const groups = [...t.categories.map((c) => ({ c, own: false })), { c: t.allianceCategory, own: true }];
  for (const { c, own } of groups) {
    check(`category ${c.key}`, c, own);
    for (const ch of c.channels) {
      check(`channel ${ch.key}`, channelAccess(c, ch), own);
      if (ch.type !== 'voice' && !/^[a-z0-9_{}-]+$/.test(ch.name)) {
        errors.push(`channel ${ch.key}: text channel names use lowercase letters, digits, "-" and "_"`);
      }
      if (ch.type !== 'forum' && (ch.reply || ch.tags || ch.allianceTags)) {
        errors.push(`channel ${ch.key}: reply, tags and allianceTags are only for forum channels`);
      }
      noDuplicates(`tag of channel ${ch.key}`, ch.tags ?? []);
    }
  }
  return [...new Set(errors)];
}

export function parseTemplate(source: string): Template {
  let raw: unknown;
  try {
    raw = parse(source);
  } catch (err) {
    throw new Error(`Invalid server template: ${err instanceof Error ? err.message : String(err)}`);
  }
  const result = templateSchema.safeParse(raw);
  if (!result.success) {
    const details = result.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`Invalid server template: ${details}`);
  }
  const errors = validate(result.data);
  if (errors.length > 0) throw new Error(`Invalid server template: ${errors.join('; ')}`);
  return result.data;
}

export function loadTemplate(configDir: string): Template {
  return parseTemplate(readFileSync(join(configDir, 'server-template.yaml'), 'utf8'));
}
