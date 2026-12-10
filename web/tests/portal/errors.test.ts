import { describe, expect, it } from 'vitest';
import { ApiError } from '@shared/api/client';
import { portalErrorText } from '@portal/lib/errors';
import { translate, type MessageKey } from '@portal/i18n';

const t = (key: MessageKey, params?: Record<string, string | number>) => translate('en', key, params);

describe('portalErrorText', () => {
  it('uses the text of the catalog for the key of a service, with its params', () => {
    const err = new ApiError(422, 'rejected', 'server text', {
      key: 'account.tooManyFarms',
      params: { max: 3 },
    });
    expect(portalErrorText(err, t)).toBe('You already have 3 farm accounts, the maximum.');
    const one = new ApiError(422, 'rejected', 'server text', {
      key: 'account.tooManyFarms',
      params: { max: 1 },
    });
    expect(portalErrorText(one, t)).toBe('You already have 1 farm account, the maximum.');
  });

  it('says when the next ticket can be opened', () => {
    const err = new ApiError(422, 'rejected', 'server text', {
      key: 'tickets.tooSoon',
      params: { time: '2026-12-01T10:10:00.000Z' },
    });
    expect(portalErrorText(err, t)).toMatch(
      /^You can open one ticket every 10 minutes\. Try again after .*2026.*\.$/,
    );
  });

  it('ignores a key the catalog does not have', () => {
    const err = new ApiError(422, 'rejected', 'Server says no.', { key: 'nope.nothing' });
    expect(portalErrorText(err, t)).toBe('Server says no.');
  });

  it.each([
    ['portal_closed', 403, "The portal isn't open yet."],
    ['signed_out', 401, 'Your session has ended. Sign in again.'],
    ['link_expired', 410, 'This link has expired. Ask your alliance staff for a new one.'],
    ['rate_limited', 429, 'Slow down a little.'],
    ['forbidden', 403, "You can't do this here."],
    ['discord_unavailable', 503, "Discord isn't answering. Try again in a minute."],
    ['too_large', 413, 'The image is too large: at most 8 MB.'],
    ['unsupported', 415, 'Send a JPG, PNG, WebP or GIF image.'],
    ['network', 0, 'No connection. Check your internet and try again.'],
  ] as const)('maps the code %s', (code, status, text) => {
    expect(portalErrorText(new ApiError(status, code, 'server text'), t)).toBe(text);
  });

  it('says until when a silenced person cannot write', () => {
    const err = new ApiError(403, 'silenced', 'server text', {
      params: { time: '2026-11-28T10:00:00.000Z' },
    });
    // The catalog formats `time` as a date in the zone of the browser.
    expect(portalErrorText(err, t)).toMatch(/^You can't write until .*2026.*\.$/);
    expect(portalErrorText(err, t)).not.toContain('T10:00');
  });

  it('writes a date in `at` in the language, never as ISO text', () => {
    const err = new ApiError(422, 'rejected', 'server text', {
      key: 'register.tryAgainAfter',
      params: { at: '2026-11-28T10:00:00.000Z' },
    });
    expect(portalErrorText(err, t)).toMatch(
      /^Your last request was not accepted\. You can ask again from .*2026.*\.$/,
    );
    expect(portalErrorText(err, t)).not.toContain('2026-11-28T10:00');
  });

  it('writes the texts of the writing help codes', () => {
    const paused = new ApiError(503, 'ai_paused', 'server text', { params: { date: '2027-01-01' } });
    expect(portalErrorText(paused, t)).toBe('The writing help is paused until 2027-01-01.');
    const limit = new ApiError(429, 'ai_limit', 'server text', { params: { minutes: 5 } });
    expect(portalErrorText(limit, t)).toBe('You asked for many drafts in the last hour: try again in 5 min.');
    expect(portalErrorText(new ApiError(402, 'ai_no_credits', 'x'), t)).toBe(
      'This server has no writing credits left. An Admin can add more from the hosting platform.',
    );
    expect(portalErrorText(new ApiError(422, 'ai_refused', 'x'), t)).toBe(
      "The assistant couldn't help with this text.",
    );
    expect(portalErrorText(new ApiError(422, 'ai_invalid', 'x'), t)).toBe('Try again with shorter notes.');
    expect(portalErrorText(new ApiError(503, 'ai_unavailable', 'x'), t)).toBe(
      "The assistant didn't answer, try again.",
    );
    expect(portalErrorText(new ApiError(410, 'draft_expired', 'x'), t)).toBe('This draft expired.');
  });

  it('shows the message of the server for a rejected request without a key', () => {
    expect(portalErrorText(new ApiError(422, 'rejected', 'Pick another alliance.'), t)).toBe(
      'Pick another alliance.',
    );
  });

  it('falls back to the generic text for everything else', () => {
    expect(portalErrorText(new ApiError(500, 'error', 'boom (ref: x)'), t)).toBe(
      'Something went wrong. Try again in a minute.',
    );
    expect(portalErrorText(new Error('boom'), t)).toBe('Something went wrong. Try again in a minute.');
    expect(portalErrorText('weird', t)).toBe('Something went wrong. Try again in a minute.');
  });
});
