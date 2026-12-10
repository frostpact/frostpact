import { ApiError } from '@shared/api/client';
import { isMessageKey, type Translate } from '../i18n';

/**
 * The text of an error for the person. The texts of the server are written for Discord, so the
 * portal shows its own: the key of a service error, then the code; a rejected request without a key shows the
 * message of the server (it is meant to be read); anything else says "Something went wrong".
 */
export function portalErrorText(err: unknown, t: Translate): string {
  if (!(err instanceof ApiError)) return t('error.generic');
  if (err.key !== undefined && isMessageKey(err.key)) return t(err.key, err.params);
  switch (err.code) {
    case 'portal_closed':
      return t('error.portalClosed');
    case 'signed_out':
      return t('error.signedOut');
    case 'link_expired':
      return t('error.linkExpired');
    case 'rate_limited':
      return t('error.rateLimited');
    case 'slowmode':
      return t('forums.slowmode', { seconds: Number(err.params?.seconds ?? 0) });
    case 'forbidden':
      return t('error.forbidden');
    case 'network':
      return t('error.network');
    case 'silenced':
      return t('chat.silenced', { time: err.params?.time ?? '' });
    case 'discord_unavailable':
      return t('error.discordUnavailable');
    case 'too_large':
      return t('upload.tooBig', { max: 8 });
    case 'unsupported':
      return t('upload.type');
    case 'ai_paused':
      return t('writing.paused', { date: String(err.params?.date ?? '') });
    case 'ai_limit':
      return t('writing.limit', { minutes: Number(err.params?.minutes ?? 60) });
    case 'ai_no_credits':
      return t('writing.noCredits');
    case 'ai_refused':
      return t('writing.refused');
    case 'ai_invalid':
      return t('writing.invalid');
    case 'ai_unavailable':
      return t('writing.unavailable');
    case 'draft_expired':
      return t('writing.expired');
    case 'rejected':
      return err.message;
    default:
      return t('error.generic');
  }
}
