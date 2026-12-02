import { ButtonBuilder, ButtonStyle, EmbedBuilder } from 'discord.js';
import { describe, expect, it } from 'vitest';
import { PanelRegistry } from '../../../src/core/panels.ts';

const button = (label: string) =>
  new ButtonBuilder().setCustomId(`t:${label}:v1`).setLabel(label).setStyle(ButtonStyle.Secondary);
const labels = (payload: Awaited<ReturnType<PanelRegistry['render']>>) =>
  (payload.components ?? []).map((row) => row.components.map((b) => (b.data as { label?: string }).label));

describe('PanelRegistry', () => {
  it('renders the header and the buttons of every module in order, five per row', async () => {
    const panels = new PanelRegistry();
    panels.defineHeader('staff', (ctx) => new EmbedBuilder().setTitle(`Staff ${ctx.allianceId}`));
    panels.addButtons('staff', 20, () => ['f', 'g'].map(button));
    panels.addButtons('staff', 10, () => ['a', 'b', 'c', 'd', 'e'].map(button));
    const payload = await panels.render('staff', { allianceId: 3 });
    expect(payload.embeds?.[0]?.data.title).toBe('Staff 3');
    expect(labels(payload)).toEqual([
      ['a', 'b', 'c', 'd', 'e'],
      ['f', 'g'],
    ]);
    expect(payload.allowedMentions).toEqual({ parse: [] });
  });

  it('reports the kinds it can render', () => {
    const panels = new PanelRegistry();
    panels.defineHeader('welcome', () => new EmbedBuilder());
    expect([...panels.kinds()]).toEqual(['welcome']);
  });

  it('refuses unknown panels, duplicate headers and more than 25 buttons', async () => {
    const panels = new PanelRegistry();
    await expect(panels.render('nope', { allianceId: null })).rejects.toThrow(/Unknown panel/);
    panels.defineHeader('big', () => new EmbedBuilder());
    expect(() => panels.defineHeader('big', () => new EmbedBuilder())).toThrow(/Duplicate/);
    panels.addButtons('big', 0, () => Array.from({ length: 26 }, (_, i) => button(String(i))));
    await expect(panels.render('big', { allianceId: null })).rejects.toThrow(/max 25/);
  });
});
