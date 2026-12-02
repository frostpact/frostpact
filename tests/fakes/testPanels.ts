import { EmbedBuilder } from 'discord.js';
import { PanelRegistry } from '../../src/core/panels.ts';

export function testPanels(kinds: string[] = ['welcome', 'donations', 'admin', 'staff']): PanelRegistry {
  const panels = new PanelRegistry();
  for (const kind of kinds) {
    panels.defineHeader(kind, (ctx) => new EmbedBuilder().setTitle(`${kind}:${ctx.allianceId ?? '-'}`));
  }
  return panels;
}
