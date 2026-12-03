import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { bellText, maskUuids, pushBody, pushExcerpt } from '../../../src/modules/portal/push/excerpt.ts';
import type { PortalNames } from '../../../src/modules/portal/api/types.ts';

const names: PortalNames = {
  users: { '111111111111111111': 'Sasha' },
  roles: {},
  channels: { '222222222222222222': 'elm-chat' },
};
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

describe('pushExcerpt', () => {
  it('writes mentions as names, a stranger as "@member" (never its snowflake), a role and a channel', () => {
    expect(pushExcerpt('hi <@111111111111111111>', names)).toBe('hi @Sasha');
    expect(pushExcerpt('hi <@999999999999999999>', names)).toBe('hi @member');
    expect(pushExcerpt('hi <@999999999999999999>', names)).not.toContain('999999999999999999');
    expect(pushExcerpt('<@&333333333333333333> now', names)).toBe('@role now');
    expect(pushExcerpt('in <#222222222222222222>', names)).toBe('in #elm-chat');
    expect(pushExcerpt('in <#444444444444444444>', names)).toBe('in #channel');
  });

  it('never shows a uuid: a portal token is a generic name, a hand-written uuid is masked', () => {
    expect(pushExcerpt(`hi <portal:${randomUUID()}>`, names)).toBe('hi @portal member');
    expect(pushExcerpt(`id ${randomUUID()} end`, names)).toBe('id … end');
    for (let i = 0; i < 20; i++) {
      const out = pushExcerpt(
        `a ${randomUUID()} b <portal:${randomUUID()}> ${randomUUID().toUpperCase()}`,
        names,
      );
      expect(out).not.toMatch(UUID);
    }
  });

  it('writes a custom emoji by name and a timestamp as its day, without the hour', () => {
    expect(pushExcerpt('<:frost:123456789012345678> <a:wave:123456789012345678>', names)).toBe(
      ':frost: :wave:',
    );
    expect(pushExcerpt('on <t:1764532800:R>', names)).toBe('on 2025-11-30');
    expect(pushExcerpt('on <t:99999999999999:R>', names)).toBe('on …');
  });

  it('drops the markdown, folds the spaces and cuts at 160 characters', () => {
    expect(pushExcerpt('**ciao**', names)).toBe('ciao');
    expect(pushExcerpt('a  b\n\n c\td', names)).toBe('a b c d');
    const cut = pushExcerpt('x'.repeat(400), names);
    expect(cut).toHaveLength(160);
    expect(cut.endsWith('…')).toBe(true);
  });
});

describe('pushExcerpt: what must not reach a lock screen', () => {
  it('writes only the day of a timestamp, whatever its digits, and "…" for an impossible one', () => {
    expect(pushExcerpt('<t:000000001764532800:F>', names)).toBe('2025-11-30');
    expect(pushExcerpt('<t:100000000000000:R>', names)).toBe('…');
    expect(pushExcerpt(`<t:${'9'.repeat(40)}>`, names)).toBe('…');
  });

  it('removes invisible characters before masking, so a zero-width space does not hide a uuid', () => {
    const id = '123e4567-e89b-12d3-a456-426614174000';
    expect(pushExcerpt(`x ${id.slice(0, 10)}\u200b${id.slice(10)}`, names)).toBe('x …');
    expect(pushExcerpt('\u200b\u200b\u2060', names)).toBe('');
    expect(maskUuids(`a\u200b ${id}`)).toBe('a …');
    expect(pushBody('linked', { content: '\u200b\u200b', attachments: [] }, names, 'en')).toBe('New message');
  });

  it('hides a spoiler and drops the leftover markdown', () => {
    expect(pushExcerpt('the code is ||1234-secret||', names)).toBe('the code is …');
    expect(pushExcerpt('*~~||x||~~*', names)).toBe('…');
    expect(pushExcerpt('||a\nb|| and ||c||', names)).toBe('… and …');
    expect(pushExcerpt('> quote\n>>> more\n# head\n-# small\n## two', names)).toBe(
      'quote more head small two',
    );
    expect(pushExcerpt('*one* ~~two~~ _three_', names)).toBe('one two three');
  });

  it('cuts by grapheme: a flag and a family emoji are never split', () => {
    const flag = '🇮🇹';
    const family = '👨‍👩‍👧‍👦';
    const out = pushExcerpt(flag.repeat(300), names);
    expect(Array.from(new Intl.Segmenter().segment(out))).toHaveLength(160);
    expect(out.endsWith(`${flag}…`)).toBe(true);
    expect(pushExcerpt(family.repeat(300), names).endsWith(`${family}…`)).toBe(true);
  });

  it('drops the * of bold and italic in pairs, never a lone one (2*3 stays)', () => {
    expect(pushExcerpt('2*3 = 6', names)).toBe('2*3 = 6');
    expect(pushExcerpt('5 * 4 = 20', names)).toBe('5 * 4 = 20');
    expect(pushExcerpt('**bold *italic* bold**', names)).toBe('bold italic bold');
    expect(pushExcerpt('***both***', names)).toBe('both');
  });
});

describe('pushBody', () => {
  const row = (content: string, attachments = 0) => ({
    content,
    attachments: Array.from({ length: attachments }, (_, i) => ({
      id: String(i),
      name: 'a.png',
      size: 1,
      contentType: 'image/png',
      width: 1,
      height: 1,
      url: 'https://cdn.discordapp.com/a.png',
      description: null,
    })),
  });
  it('never shows the text of a ticket', () => {
    expect(pushBody('ticket', row('secret report'), names, 'en')).toBe('New message');
  });
  it('shows the text of a linked channel, an image, or the generic text', () => {
    expect(pushBody('linked', row('hello'), names, 'en')).toBe('hello');
    expect(pushBody('suggestion', row('', 1), names, 'en')).toBe('Sent an image');
    expect(pushBody('linked', row(''), names, 'en')).toBe('New message');
  });
});

describe('bellText (a reason in the bell)', () => {
  it('shows the text of a spoiler and keeps the lines and the asterisks of the text', () => {
    expect(bellText('Banned for ||cheating|| 5*3\nSee the rules')).toBe(
      'Banned for cheating 5*3\nSee the rules',
    );
  });

  it('writes the markup of Discord as the panel does, a member without a name never as the snowflake', () => {
    expect(bellText('ask <@111111111111111111> in <#222222222222222222>, <@&333333333333333333>')).toBe(
      'ask @member in #channel, @role',
    );
    expect(bellText('at <t:1764400000:F> **now**')).toBe('at 2025-11-29 07:06 UTC now');
    expect(bellText('<:pepe:123456789012345678> <a:dance:123456789012345678>')).toBe(':pepe: :dance:');
  });

  it('names the members it knows, the others as "member"', () => {
    const names = (id: string) => (id === '111111111111111111' ? 'Dax' : null);
    expect(bellText('ask <@111111111111111111> or <@!444444444444444444>', names)).toBe(
      'ask @Dax or @member',
    );
  });

  it('never shows "NaN" for an impossible timestamp', () => {
    expect(bellText('at <t:99999999999999999999:F>')).toBe('at …');
  });

  it('never shows a uuid, also split by an invisible character or in a portal token', () => {
    const id = randomUUID();
    expect(bellText(`ref ${id.slice(0, 8)}\u200b${id.slice(8)} <portal:${randomUUID()}>`)).toBe(
      'ref … @portal member',
    );
  });
});
