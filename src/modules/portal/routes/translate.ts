import { zValidator } from '@hono/zod-validator';
import type { Hono } from 'hono';
import { ApiError, invalidHook } from '../../../core/web/errors.ts';
import { viewerOf } from '../../bridge/access.ts';
import type { TranslateOutcome } from '../../translate/types.ts';
import { rowIdOf } from '../chat/ids.ts';
import { messageParam, translateBody } from '../api/schemas.ts';
import type { PortalLanguage, PortalTranslation } from '../api/types.ts';
import { requireApproved, type PortalEnv } from '../auth/session.ts';
import { portalStrings } from '../strings.ts';
import { requireChat, type PortalServices } from './services.ts';

/** The English name Translate wants for each language of the portal. */
export const TRANSLATE_LANGUAGE: Record<PortalLanguage, string> = {
  en: 'English',
  ru: 'Russian',
  tr: 'Turkish',
  'zh-CN': 'Simplified Chinese',
  de: 'German',
  fr: 'French',
  es: 'Spanish',
  'pt-BR': 'Brazilian Portuguese',
  it: 'Italian',
};

/** What the portal is told: `translated` without the `cached` flag, every other outcome as it is. */
export function toPortalTranslation(outcome: TranslateOutcome): PortalTranslation {
  switch (outcome.kind) {
    case 'translated':
      return { kind: 'translated', text: outcome.text, sourceLanguage: outcome.sourceLanguage };
    default:
      return { kind: outcome.kind };
  }
}

/** Requests of one person that wait for the one in progress; more than this and the answer is 429. */
const MAX_WAITING = 3;

/** Translate a message of the chat with the service of the translate module. */
export function mountTranslateRoutes(app: Hono<PortalEnv>, s: PortalServices): void {
  const { deps } = s;
  // The hourly limit counts a request before the call and reads the count before that, so requests that arrive together
  // could all pass it. One at a time for each person, here: the next one starts when the one before has ended (and
  // so counts it), up to MAX_WAITING waiting; the rest is 429. Only this process: the Discord handlers do not wait.
  const tails = new Map<string, Promise<unknown>>();
  const waiting = new Map<string, number>();
  const oneAtATime = async <T>(key: string, run: () => Promise<T>): Promise<T> => {
    const queued = waiting.get(key) ?? 0;
    if (queued >= MAX_WAITING)
      throw new ApiError(429, 'rate_limited', portalStrings.slowDown, { retryAfter: 1 });
    waiting.set(key, queued + 1);
    const before = tails.get(key) ?? Promise.resolve();
    const mine = before.then(run, run);
    const tail = mine.catch(() => undefined);
    tails.set(key, tail);
    try {
      return await mine;
    } finally {
      const left = (waiting.get(key) ?? 1) - 1;
      if (left <= 0) waiting.delete(key);
      else waiting.set(key, left);
      if (tails.get(key) === tail) tails.delete(key);
    }
  };
  app.post(
    '/api/portal/messages/:id/translate',
    zValidator('param', messageParam, invalidHook),
    zValidator('json', translateBody, invalidHook),
    async (c) => {
      const { who } = requireApproved(c);
      const chat = requireChat(s);
      if (deps.translate === null) throw new ApiError(404, 'not_found', portalStrings.moduleOff);
      const rowId = rowIdOf(c.req.valid('param').id);
      const row = rowId === null ? null : await chat.bridge.repo.message(rowId);
      const viewer = viewerOf(who);
      // Only a sent message of a channel the person sees; one answer for every other case.
      if (!row || row.status !== 'sent' || !(await chat.bridge.access.inChannel(viewer, row.channelId))) {
        throw new ApiError(403, 'forbidden', portalStrings.forbidden);
      }
      const language = (await deps.prefs.language(who.person.id)) ?? c.req.valid('json').language;
      const author =
        row.authorIdentityId ??
        (row.authorDiscordId !== null ? await deps.identities.forDiscord(row.authorDiscordId) : null);
      const view = await deps.gateway().permissionView();
      const translate = deps.translate;
      // The viewer with the person: a ticket reached through ticket_participants is named too.
      const text = await chat.names.plain(row.content, (id) => chat.bridge.access.canView(view, viewer, id));
      const outcome = await oneAtATime(who.person.id, () =>
        translate.translate({
          identityId: who.person.id,
          mode: 'portal',
          text,
          targetLanguage: TRANSLATE_LANGUAGE[language],
          // The cache of Discord, by the Discord id; a message of another webhook is not kept.
          ...(author !== null &&
            row.discordMessageId !== null && { message: { id: row.discordMessageId, authorId: author } }),
        }),
      );
      return c.json({ translation: toPortalTranslation(outcome) });
    },
  );
}
