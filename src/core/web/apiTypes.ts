// Types shared by every web area and by web/: only types, no values, no imports of
// the bot. web/ imports this file with `import type` through the alias @api/core.

export type ISO = string;
export type Id = string;
export type SubjectKind = 'discord' | 'portal_member';
export type Verdict = { ok: true } | { ok: false; reason: string };
export type ApiErrorCode =
  | 'invalid'
  | 'signed_out'
  | 'forbidden'
  | 'csrf'
  | 'not_found'
  | 'rejected'
  | 'too_large'
  | 'unsupported'
  | 'rate_limited'
  | 'slowmode'
  | 'starting'
  | 'portal_closed'
  | 'silenced'
  | 'discord_unavailable'
  | 'link_expired'
  | 'ai_paused'
  | 'ai_limit'
  | 'ai_no_credits'
  | 'ai_refused'
  | 'ai_invalid'
  | 'ai_unavailable'
  | 'draft_expired'
  | 'error';
export interface ApiErrorBody {
  error: {
    code: ApiErrorCode;
    message: string;
    ref?: string;
    fields?: Record<string, string>;
    /** The key of the portal text for an error of a service, and the values of its placeholders. */
    key?: string;
    params?: Record<string, string | number>;
  };
}
export interface ActionResult {
  message: string;
  notes: string[];
}
export interface PersonRef {
  /** The uuid of the identity of the person, or 'system' for the bot. */
  id: Id | 'system';
  name: string;
}
/** The data of the `invalidate` event of a stream: the query groups to read again, nothing else. */
export interface LiveInvalidate {
  groups: string[];
}
