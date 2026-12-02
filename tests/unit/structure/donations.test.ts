import { describe, expect, it } from 'vitest';
import {
  DONATION_LINKS_INPUT_MAX,
  donationButtons,
  formatDonationLinks,
  MAX_DONATION_LINKS,
  MAX_LINK_URL_LENGTH,
  parseCoffeePrice,
  parseDonationLinks,
  parseMonthlyGoal,
  renderDonationsEmbed,
} from '../../../src/modules/structure/donations.ts';
import { structureStrings as s } from '../../../src/modules/structure/strings.ts';

describe('parseDonationLinks', () => {
  it('reads one "Label | URL" per line, ignoring blank lines', () => {
    expect(
      parseDonationLinks('Ko-fi | https://ko-fi.com/example\n\n PayPal|https://paypal.me/example '),
    ).toEqual({
      ok: true,
      links: [
        { label: 'Ko-fi', url: 'https://ko-fi.com/example' },
        { label: 'PayPal', url: 'https://paypal.me/example' },
      ],
    });
  });
  it('accepts an empty list', () => {
    expect(parseDonationLinks('  ')).toEqual({ ok: true, links: [] });
  });
  it('reports every bad line', () => {
    expect(parseDonationLinks('nothing here\nKo-fi | http://ko-fi.com/example\n | https://x.io')).toEqual({
      ok: false,
      errors: [
        'Line 1: use the format "Label | https://…".',
        'Line 2: only https:// links are allowed.',
        'Line 3: the label must be 1–80 characters.',
      ],
    });
  });
  it('rejects links longer than 512 characters', () => {
    const url = (len: number) => `https://x.io/${'a'.repeat(len - 'https://x.io/'.length)}`;
    expect(parseDonationLinks(`L | ${url(513)}`)).toEqual({
      ok: false,
      errors: ['Line 1: the link must be at most 512 characters.'],
    });
    expect(parseDonationLinks(`L | ${url(512)}`)).toMatchObject({ ok: true });
  });
  it('rejects links that are not a plain https://host/… address', () => {
    const notHttps = 'Line 1: only https:// links are allowed.';
    const invalid =
      'Line 1: that link is not valid. Use a plain https:// address, without spaces or a user:password@ part.';
    // `new URL('https:foo')` would read it as https://foo/.
    expect(parseDonationLinks('L | https:foo')).toEqual({ ok: false, errors: [notHttps] });
    // A space is rejected rather than percent-encoded into a different link.
    expect(parseDonationLinks('L | https://example.com/a b')).toEqual({ ok: false, errors: [invalid] });
    expect(parseDonationLinks('L | https://user:pw@evil.example/')).toEqual({ ok: false, errors: [invalid] });
    expect(parseDonationLinks('L | https://user@evil.example/')).toEqual({ ok: false, errors: [invalid] });
  });
  it('stores the canonical form of the link and limits that form to 512 characters', () => {
    expect(parseDonationLinks('Ko-fi | HTTPS://Ko-Fi.com\nX | https://x.io/élx')).toEqual({
      ok: true,
      links: [
        { label: 'Ko-fi', url: 'https://ko-fi.com/' },
        { label: 'X', url: 'https://x.io/%C3%A9lx' },
      ],
    });
    // 113 characters as written, 613 once encoded.
    expect(parseDonationLinks(`L | https://x.io/${'é'.repeat(100)}`)).toEqual({
      ok: false,
      errors: ['Line 1: the link must be at most 512 characters.'],
    });
  });
  it('allows at most five links', () => {
    const six = Array.from({ length: 6 }, (_, i) => `L${i} | https://x.io/${i}`).join('\n');
    expect(parseDonationLinks(six)).toEqual({ ok: false, errors: ['At most 5 links.'] });
  });
});

describe('donations rendering', () => {
  it('round-trips links through the edit form', () => {
    const links = [{ label: 'Ko-fi', url: 'https://ko-fi.com/example' }];
    expect(parseDonationLinks(formatDonationLinks(links))).toEqual({ ok: true, links });
  });
  it('uses the main alliance tag, defaults and an optional costs field', () => {
    const embed = renderDonationsEmbed({ description: '', monthlyCosts: 'VPS 5€' }, 'ELM').toJSON();
    expect(embed.title).toBe('Support ELM');
    expect(embed.description).toMatch(/real costs/);
    expect(embed.fields).toEqual([{ name: 'Monthly costs', value: 'VPS 5€' }]);
    expect(renderDonationsEmbed({ description: 'Hi', monthlyCosts: '' }, null).toJSON()).toMatchObject({
      title: 'Support the server',
      description: 'Hi',
    });
  });
  it('turns links into link buttons', () => {
    const [button] = donationButtons([{ label: 'Ko-fi', url: 'https://ko-fi.com/example' }]);
    expect(button?.toJSON()).toMatchObject({ label: 'Ko-fi', url: 'https://ko-fi.com/example' });
  });
});

describe('the links field of the donations form', () => {
  it('fits five links of the longest allowed label and URL', () => {
    const url = `https://ko-fi.com/${'a'.repeat(MAX_LINK_URL_LENGTH - 'https://ko-fi.com/'.length)}`;
    const text = Array.from(
      { length: MAX_DONATION_LINKS },
      (_, n) => `${String(n).padEnd(80, 'x')} | ${url}`,
    ).join('\n');
    const parsed = parseDonationLinks(text);
    if (!parsed.ok) throw new Error(parsed.errors.join('; '));
    const prefill = formatDonationLinks(parsed.links);
    expect(prefill.length).toBeGreaterThan(1000);
    expect(prefill.length).toBeLessThanOrEqual(DONATION_LINKS_INPUT_MAX);
  });
});

describe('parseMonthlyGoal', () => {
  it('reads an amount and a currency', () => {
    expect(parseMonthlyGoal('20 EUR')).toEqual({ ok: true, goal: { amount: '20.00', currency: 'EUR' } });
    expect(parseMonthlyGoal(' 12,5usd ')).toEqual({ ok: true, goal: { amount: '12.50', currency: 'USD' } });
    expect(parseMonthlyGoal('7.05 gbp')).toEqual({ ok: true, goal: { amount: '7.05', currency: 'GBP' } });
  });
  it('treats an empty field as no goal', () => {
    expect(parseMonthlyGoal('  ')).toEqual({ ok: true, goal: null });
  });
  it('refuses other formats and a zero goal', () => {
    for (const bad of ['20', 'EUR', '€20', '20 EURO', '1.234 EUR', '1234567 EUR']) {
      expect(parseMonthlyGoal(bad)).toEqual({ ok: false, error: s.goalFormat });
    }
    expect(parseMonthlyGoal('0 EUR')).toEqual({ ok: false, error: s.goalPositive });
  });
});

describe('parseCoffeePrice', () => {
  it('reads a price with up to two decimals', () => {
    expect(parseCoffeePrice('3')).toEqual({ ok: true, price: '3.00' });
    expect(parseCoffeePrice('2,5')).toEqual({ ok: true, price: '2.50' });
    expect(parseCoffeePrice('0.50')).toEqual({ ok: true, price: '0.50' });
    expect(parseCoffeePrice('1000')).toEqual({ ok: true, price: '1000.00' });
  });
  it('treats an empty field as no price', () => {
    expect(parseCoffeePrice('')).toEqual({ ok: true, price: null });
  });
  it('refuses other formats and prices out of range', () => {
    for (const bad of ['three', '3 EUR', '-1', '3.505']) {
      expect(parseCoffeePrice(bad)).toEqual({ ok: false, error: s.coffeeFormat });
    }
    for (const out of ['0.49', '1000.01'])
      expect(parseCoffeePrice(out)).toEqual({ ok: false, error: s.coffeeRange });
  });
});
