import type { ForumTagSpec } from '../../core/gateway/types.ts';
import type { ObjectRef } from '../../core/managed.ts';

export interface AllianceRef {
  id: number;
  tag: string;
}

export type TargetRef =
  { type: 'everyone' } | { type: 'bot' } | { type: 'role'; key: string; allianceId: number | null };

export interface DesiredOverwrite {
  target: TargetRef;
  allow: bigint;
  deny: bigint;
}

export type PlanOp =
  | { op: 'create_role'; ref: ObjectRef; name: string; permissions: bigint }
  /** The server-level permissions of a role whose permissions the template sets. */
  | { op: 'set_role_permissions'; ref: ObjectRef; name: string; permissions: bigint }
  | { op: 'create_category'; ref: ObjectRef; name: string; overwrites: DesiredOverwrite[] }
  | {
      op: 'create_channel';
      ref: ObjectRef;
      name: string;
      type: 'text' | 'voice' | 'forum';
      parent: ObjectRef;
      overwrites: DesiredOverwrite[];
    }
  | { op: 'set_overwrites'; ref: ObjectRef; overwrites: DesiredOverwrite[] }
  /** The whole tag list of a forum channel: kept tags with their id, new ones without. */
  | { op: 'set_forum_tags'; ref: ObjectRef; name: string; tags: ForumTagSpec[] }
  /** In a forum channel (inForum) the panel is a pinned, locked post. */
  | { op: 'post_panel'; ref: ObjectRef; panel: string; channel: ObjectRef; inForum: boolean };

export interface PlanIssue {
  blocking: boolean;
  message: string;
}

export interface Plan {
  ops: PlanOp[];
  issues: PlanIssue[];
  unmanaged: { channels: string[]; roles: string[] };
}
