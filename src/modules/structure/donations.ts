import { ButtonBuilder, ButtonStyle, EmbedBuilder } from 'discord.js';
import { eq } from 'drizzle-orm';
import type { AuditLog } from '../../core/audit.ts';
import type { Db } from '../../core/db/client.ts';
import { donationsPanel, type DonationLink } from '../../core/db/schema.ts';
import { UserFacingError } from '../../core/errors.ts';
import type { PanelRegistry } from '../../core/panels.ts';
import type { Actor } from '../../core/permissions.ts';
import { coreStrings } from '../../core/strings.ts';
import type { AllianceRepo } from './allianceRepo.ts';
import type { SetupService } from './setupService.ts';
import { structureStrings as s } from './strings.ts';

export const MAX_DONATION_LINKS = 5;
export const MAX_LINK_URL_LENGTH = 512;

/**
 * The links field of the form: Discord allows up to 4000 characters, and five links of the longest label (80) and
 * URL (512) take about 3000 once written back as "Label | URL" lines.
 */
export const DONATION_LINKS_INPUT_MAX = 4000;

export interface DonationsContent {
  description: string;
  monthlyCosts: string;
  links: DonationLink[];
  /** As shown in the form: "20.00 EUR", or '' without a goal. */
  monthlyGoal: string;
  /** As shown in the form: "3.00", or '' without a price. */
  coffeePrice: string;
}

export function parseDonationLinks(
  text: string,
): { ok: true; links: DonationLink[] } | { ok: false; errors: string[] } {
  const lines = text
    .split('\n')
    .map((line, index) => ({ line: line.trim(), n: index + 1 }))
    .filter(({ line }) => line.length > 0);
  if (lines.length > MAX_DONATION_LINKS) return { ok: false, errors: [s.linkTooMany] };
  const links: DonationLink[] = [];
  const errors: string[] = [];
  for (const { line, n } of lines) {
    const sep = line.indexOf('|');
    if (sep < 0) {
      errors.push(s.linkLineFormat(n));
      continue;
    }
    const label = line.slice(0, sep).trim();
    const raw = line.slice(sep + 1).trim();
    let url: URL | null = null;
    try {
      url = new URL(raw);
    } catch {
      errors.push(s.linkLineFormat(n));
      continue;
    }
    // `https:foo` parses as https://foo/, so the written form is checked too.
    if (url.protocol !== 'https:' || !/^https:\/\//i.test(raw)) errors.push(s.linkNotHttps(n));
    // A space would be percent-encoded into a different, likely broken, link: ask instead of guessing.
    else if (/\s/.test(raw) || url.hostname === '' || url.username !== '' || url.password !== '')
      errors.push(s.linkInvalid(n));
    else if (url.href.length > MAX_LINK_URL_LENGTH) errors.push(s.linkTooLong(n));
    else if (label.length < 1 || label.length > 80) errors.push(s.linkLabelLength(n));
    // The canonical form is what Discord receives, so that is what gets stored.
    else links.push({ label, url: url.href });
  }
  return errors.length > 0 ? { ok: false, errors } : { ok: true, links };
}

export function formatDonationLinks(links: readonly DonationLink[]): string {
  return links.map((l) => `${l.label} | ${l.url}`).join('\n');
}

export interface MonthlyGoal {
  /** Two decimals, e.g. "20.00". */
  amount: string;
  /** Three capital letters, e.g. "EUR". */
  currency: string;
}

const GOAL_PATTERN = /^(\d{1,6})(?:[.,](\d{1,2}))?\s?([A-Za-z]{3})$/;
const PRICE_PATTERN = /^(\d{1,4})(?:[.,](\d{1,2}))?$/;
const MIN_COFFEE_CENTS = 50;
const MAX_COFFEE_CENTS = 100_000;

function decimal(whole: string, fraction: string | undefined): { text: string; cents: number } {
  const cents2 = (fraction ?? '').padEnd(2, '0');
  return { text: `${String(Number(whole))}.${cents2}`, cents: Number(whole) * 100 + Number(cents2) };
}

/** "20 EUR", "12,5usd": the monthly goal of the donations announcements; empty = no goal. */
export function parseMonthlyGoal(
  text: string,
): { ok: true; goal: MonthlyGoal | null } | { ok: false; error: string } {
  const t = text.trim();
  if (t.length === 0) return { ok: true, goal: null };
  const m = GOAL_PATTERN.exec(t);
  if (!m) return { ok: false, error: s.goalFormat };
  const amount = decimal(m[1] ?? '0', m[2]);
  if (amount.cents === 0) return { ok: false, error: s.goalPositive };
  return { ok: true, goal: { amount: amount.text, currency: (m[3] ?? '').toUpperCase() } };
}

/** "3", "2,50": the price of one coffee on Ko-fi; empty = announcements do not count coffees. */
export function parseCoffeePrice(
  text: string,
): { ok: true; price: string | null } | { ok: false; error: string } {
  const t = text.trim();
  if (t.length === 0) return { ok: true, price: null };
  const m = PRICE_PATTERN.exec(t);
  if (!m) return { ok: false, error: s.coffeeFormat };
  const price = decimal(m[1] ?? '0', m[2]);
  if (price.cents < MIN_COFFEE_CENTS || price.cents > MAX_COFFEE_CENTS)
    return { ok: false, error: s.coffeeRange };
  return { ok: true, price: price.text };
}

export function renderDonationsEmbed(
  content: Pick<DonationsContent, 'description' | 'monthlyCosts'>,
  mainTag: string | null,
): EmbedBuilder {
  const embed = new EmbedBuilder()
    .setTitle(s.donationsTitle(mainTag))
    .setDescription(content.description || s.donationsDefaultBody)
    .setFooter({ text: s.donationsFooter });
  if (content.monthlyCosts) embed.addFields({ name: s.donationsCostsField, value: content.monthlyCosts });
  return embed;
}

export function donationButtons(links: readonly DonationLink[]): ButtonBuilder[] {
  return links.map((l) => new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel(l.label).setURL(l.url));
}

export class DonationsService {
  private readonly deps: { db: Db; audit: AuditLog; setup: SetupService };

  constructor(deps: { db: Db; audit: AuditLog; setup: SetupService }) {
    this.deps = deps;
  }

  async get(): Promise<DonationsContent> {
    const [row] = await this.deps.db.select().from(donationsPanel).where(eq(donationsPanel.id, 1));
    if (!row) return { description: '', monthlyCosts: '', links: [], monthlyGoal: '', coffeePrice: '' };
    return {
      description: row.description,
      monthlyCosts: row.monthlyCosts,
      links: row.links,
      monthlyGoal:
        row.monthlyGoal !== null && row.goalCurrency !== null ? `${row.monthlyGoal} ${row.goalCurrency}` : '',
      coffeePrice: row.coffeePrice ?? '',
    };
  }

  async update(
    actor: Actor,
    input: {
      description: string;
      monthlyCosts: string;
      linksText: string;
      goalText: string;
      coffeeText: string;
    },
  ): Promise<void> {
    if (!actor.isAdmin) throw new UserFacingError(coreStrings.noPermission);
    const parsed = parseDonationLinks(input.linksText);
    if (!parsed.ok) throw new UserFacingError(s.donationsInvalid(parsed.errors.join('\n')));
    const goal = parseMonthlyGoal(input.goalText);
    const coffee = parseCoffeePrice(input.coffeeText);
    if (!goal.ok || !coffee.ok) {
      const errors = [goal, coffee].flatMap((r) => (r.ok ? [] : [r.error]));
      throw new UserFacingError(s.donationsFieldsInvalid(errors.join('\n')));
    }
    const values = {
      description: input.description.trim(),
      monthlyCosts: input.monthlyCosts.trim(),
      links: parsed.links,
      monthlyGoal: goal.goal?.amount ?? null,
      goalCurrency: goal.goal?.currency ?? null,
      coffeePrice: coffee.price,
      updatedBy: actor.identityId,
      updatedAt: new Date(),
    };
    const [previous] = await this.deps.db.select().from(donationsPanel).where(eq(donationsPanel.id, 1));
    await this.deps.db
      .insert(donationsPanel)
      .values({ id: 1, ...values })
      .onConflictDoUpdate({ target: donationsPanel.id, set: values });
    try {
      // The panel renders from the saved row, so it is saved first and put back if Discord refuses it:
      // content that cannot be published must not stay in the database for every later refresh.
      await this.deps.setup.refreshPanel('donations', null);
    } catch {
      if (previous) await this.deps.db.update(donationsPanel).set(previous).where(eq(donationsPanel.id, 1));
      else await this.deps.db.delete(donationsPanel).where(eq(donationsPanel.id, 1));
      throw new UserFacingError(s.donationsPublishFailed);
    }
    await this.deps.audit.record({
      actorId: actor.identityId,
      action: 'donations.update',
      target: '#donations',
      details: { links: parsed.links.length },
    });
  }
}

export function registerDonationsPanel(
  panels: PanelRegistry,
  service: DonationsService,
  alliances: AllianceRepo,
): void {
  panels.defineHeader('donations', async () =>
    renderDonationsEmbed(await service.get(), (await alliances.findMain())?.tag ?? null),
  );
  panels.addButtons('donations', 10, async () => donationButtons((await service.get()).links));
}
