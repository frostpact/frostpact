import { EmbedBuilder } from 'discord.js';
import type { BotModule, ModuleContext } from '../../core/module.ts';
import { AllianceService } from './allianceService.ts';
import { DonationsService, registerDonationsPanel } from './donations.ts';
import { ChannelService } from './channelService.ts';
import { channelCommands, channelToolsButton, registerChannelHandlers } from './handlers/channels.ts';
import { donationsButton, registerDonationsHandlers } from './handlers/donations.ts';
import { registerTempHandlers, tempButton, tempCommands } from './handlers/temp.ts';
import { adminButtons, registerSetupHandlers, setupCommands } from './handlers/setup.ts';
import { structureStrings as s } from './strings.ts';
import { TempService } from './tempService.ts';

const BRAND_COLOR = 0x5865f2;

function definePanels(ctx: ModuleContext): void {
  ctx.panels.defineHeader('welcome', () =>
    new EmbedBuilder().setTitle(s.welcomeTitle).setDescription(s.welcomeBody).setColor(BRAND_COLOR),
  );
  ctx.panels.defineHeader('admin', () =>
    new EmbedBuilder().setTitle(s.adminPanelTitle).setDescription(s.adminPanelBody),
  );
  ctx.panels.defineHeader('staff', async ({ allianceId }) => {
    const alliance = allianceId === null ? null : await ctx.alliances.findById(allianceId);
    return new EmbedBuilder()
      .setTitle(s.staffPanelTitle(alliance?.tag ?? '?'))
      .setDescription(s.staffPanelBody);
  });
  ctx.panels.addButtons('admin', 10, () => adminButtons());
  ctx.panels.addButtons('admin', 20, () => [donationsButton()]);
  ctx.panels.addButtons('staff', 40, ({ allianceId }) => [tempButton(allianceId)]);
  ctx.panels.addButtons('staff', 50, ({ allianceId }) => [channelToolsButton(allianceId)]);
}

export function createStructureModule(): BotModule {
  return {
    name: 'structure',
    commands: [...setupCommands, ...channelCommands, ...tempCommands],
    register(ctx) {
      const alliances = new AllianceService({
        repo: ctx.alliances,
        setup: ctx.setup,
        audit: ctx.audit,
        gateway: ctx.gateway,
        managed: ctx.managed,
      });
      definePanels(ctx);
      registerSetupHandlers(ctx, alliances);
      const channels = new ChannelService({
        gateway: ctx.gateway,
        managed: ctx.managed,
        alliances: ctx.alliances,
        audit: ctx.audit,
      });
      registerChannelHandlers(ctx, channels);
      const temp = new TempService({
        db: ctx.db,
        gateway: ctx.gateway,
        managed: ctx.managed,
        alliances: ctx.alliances,
        audit: ctx.audit,
        scheduler: ctx.scheduler,
        identities: ctx.identities,
      });
      registerTempHandlers(ctx, temp);
      const donations = new DonationsService({ db: ctx.db, audit: ctx.audit, setup: ctx.setup });
      registerDonationsPanel(ctx.panels, donations, ctx.alliances);
      registerDonationsHandlers(ctx, donations);
    },
  };
}
