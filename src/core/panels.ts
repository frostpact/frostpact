import { ActionRowBuilder, type ButtonBuilder, type EmbedBuilder } from 'discord.js';
import type { MessagePayloadLike } from './gateway/types.ts';

export interface PanelContext {
  allianceId: number | null;
}

export type PanelHeader = (ctx: PanelContext) => EmbedBuilder | Promise<EmbedBuilder>;
export type PanelButtons = (ctx: PanelContext) => ButtonBuilder[] | Promise<ButtonBuilder[]>;

export class PanelRegistry {
  private readonly headers = new Map<string, PanelHeader>();
  private readonly buttons = new Map<string, { order: number; build: PanelButtons }[]>();

  defineHeader(kind: string, header: PanelHeader): void {
    if (this.headers.has(kind)) throw new Error(`Duplicate panel header: ${kind}`);
    this.headers.set(kind, header);
  }

  addButtons(kind: string, order: number, build: PanelButtons): void {
    const list = this.buttons.get(kind) ?? [];
    list.push({ order, build });
    list.sort((a, b) => a.order - b.order);
    this.buttons.set(kind, list);
  }

  kinds(): ReadonlySet<string> {
    return new Set(this.headers.keys());
  }

  async render(kind: string, ctx: PanelContext): Promise<MessagePayloadLike> {
    const header = this.headers.get(kind);
    if (!header) throw new Error(`Unknown panel "${kind}"`);
    const embed = await header(ctx);
    const buttons: ButtonBuilder[] = [];
    for (const contribution of this.buttons.get(kind) ?? []) buttons.push(...(await contribution.build(ctx)));
    if (buttons.length > 25) throw new Error(`Panel "${kind}" has ${buttons.length} buttons (max 25)`);
    const components: ActionRowBuilder<ButtonBuilder>[] = [];
    for (let i = 0; i < buttons.length; i += 5) {
      components.push(new ActionRowBuilder<ButtonBuilder>().addComponents(buttons.slice(i, i + 5)));
    }
    return { embeds: [embed], components, allowedMentions: { parse: [] } };
  }
}
