import {
  SlashCommandBuilder,
  type ModalSubmitInteraction,
  type RepliableInteraction,
  type RESTPostAPIChatInputApplicationCommandsJSONBody,
} from 'discord.js';
import { UserFacingError } from '../../../core/errors.ts';
import type { Person } from '../../../core/identity/types.ts';
import { optionalTextValue } from '../../../core/interactions/modalFields.ts';
import { deferEphemeral, respond } from '../../../core/interactions/respond.ts';
import type { ModuleContext } from '../../../core/module.ts';
import { isRank, type Actor } from '../../../core/permissions.ts';
import { coreStrings } from '../../../core/strings.ts';
import { membersStrings } from '../../members/strings.ts';
import type { AcceptService } from '../acceptService.ts';
import type { CloseService } from '../closeService.ts';
import { ticketsStrings as s } from '../strings.ts';
import type { TicketService } from '../ticketService.ts';
import { isTicketType, type OpenInput, type TicketType } from '../types.ts';
import { acceptModal, addUserModal, closeModal, openModal, REASON_MAX } from '../ui.ts';

export const ticketCommands: RESTPostAPIChatInputApplicationCommandsJSONBody[] = [
  new SlashCommandBuilder()
    .setName('ticket')
    .setDescription('Support tickets')
    .addSubcommand((sub) =>
      sub
        .setName('open')
        .setDescription('Open a ticket (opens the form)')
        .addStringOption((o) =>
          o
            .setName('type')
            .setDescription('What the ticket is about')
            .setRequired(true)
            .addChoices(
              { name: 'Apply to join', value: 'application' },
              { name: 'Member support', value: 'support' },
              { name: 'Diplomacy', value: 'diplomacy' },
              { name: 'Report to staff', value: 'report' },
            ),
        ),
    )
    .addSubcommand((sub) => sub.setName('claim').setDescription('Take charge of this ticket (staff)'))
    .addSubcommand((sub) =>
      sub
        .setName('add')
        .setDescription('Let someone see this ticket (staff)')
        .addUserOption((o) => o.setName('user').setDescription('Who to add').setRequired(true)),
    )
    .addSubcommand((sub) =>
      sub
        .setName('close')
        .setDescription('Close this ticket and save its transcript')
        .addStringOption((o) =>
          o.setName('reason').setDescription('Why it is closed').setRequired(true).setMaxLength(REASON_MAX),
        ),
    )
    .addSubcommand((sub) =>
      sub.setName('accept').setDescription('Accept & register the applicant of this ticket (staff)'),
    )
    .toJSON(),
];

export interface TicketServices {
  tickets: TicketService;
  close: CloseService;
  accept: AcceptService;
}

function typeArg(arg: string | undefined): TicketType {
  if (arg === undefined || !isTicketType(arg)) throw new UserFacingError(coreStrings.unknownInteraction);
  return arg;
}

function idArg(arg: string | undefined): number {
  const id = Number(arg);
  if (!Number.isInteger(id) || id <= 0) throw new UserFacingError(coreStrings.unknownInteraction);
  return id;
}

/** The open form, field by field: the service checks the values. */
function readOpenInput(i: ModalSubmitInteraction, type: TicketType): OpenInput {
  const text = (id: string) => i.fields.getTextInputValue(id);
  switch (type) {
    case 'application':
      return {
        type,
        allianceId: Number(i.fields.getStringSelectValues('alliance')[0]),
        fid: text('fid'),
        furnace: text('furnace'),
        why: text('why'),
      };
    case 'support':
      return { type, topic: text('topic'), description: text('description') };
    case 'diplomacy':
      return { type, allianceState: text('allianceState'), topic: text('topic'), message: text('message') };
    case 'report':
      return {
        type,
        reportedUserId: i.fields.getSelectedUsers('reported', true).first()?.id ?? null,
        what: text('what'),
      };
  }
}

export function registerTicketHandlers(ctx: ModuleContext, services: TicketServices): void {
  const { router, actors } = ctx;
  const { tickets, close, accept } = services;

  // Anyone in the server can be added: a person the bot has not met yet gets an identity.
  const discordPerson = async (discordUserId: string): Promise<Person> => ({
    id: await ctx.identities.forDiscord(discordUserId),
    discordUserId,
  });

  // The checks run before the form, so nobody fills it in for nothing.
  const showOpenForm = async (i: RepliableInteraction, type: TicketType) => {
    if (!i.isButton() && !i.isChatInputCommand()) return;
    const alliances = await tickets.prepareOpen(await actors.fromInteraction(i), type);
    await i.showModal(openModal(type, alliances));
  };

  // After a Close the channel is gone, and the private reply with it: only a kept channel gets an answer.
  const closeTicket = async (i: RepliableInteraction, actor: Actor, ticketId: number, reason: string) => {
    const { channelDeleted } = await close.close(actor, ticketId, reason);
    if (!channelDeleted) await respond(i, { content: s.channelKept });
  };

  router.component('tickets:open', async (i, [arg]) => {
    if (i.isButton()) await showOpenForm(i, typeArg(arg));
  });

  router.component('tickets:open-submit', async (i, [arg]) => {
    if (!i.isModalSubmit()) return;
    await deferEphemeral(i);
    const actor = await actors.fromInteraction(i);
    const ticket = await tickets.open(actor, readOpenInput(i, typeArg(arg)));
    await respond(i, { content: s.opened(ticket.channelId) });
  });

  router.component('tickets:claim', async (i, [arg]) => {
    if (!i.isButton()) return;
    await deferEphemeral(i);
    await tickets.claim(await actors.fromInteraction(i), idArg(arg));
    await respond(i, { content: s.claimed });
  });

  router.component('tickets:add', async (i, [arg]) => {
    if (!i.isButton()) return;
    const ticket = await tickets.handled(await actors.fromInteraction(i), idArg(arg));
    await i.showModal(addUserModal(ticket.id));
  });

  router.component('tickets:add-submit', async (i, [arg]) => {
    if (!i.isModalSubmit()) return;
    await deferEphemeral(i);
    const userId = i.fields.getSelectedUsers('user', true).first()?.id;
    if (!userId) throw new UserFacingError(membersStrings.userNotInServer);
    const target = await discordPerson(userId);
    await tickets.addUser(await actors.fromInteraction(i), idArg(arg), target);
    await respond(i, { content: s.added(await ctx.identities.discordText(target)) });
  });

  router.component('tickets:close', async (i, [arg]) => {
    if (!i.isButton()) return;
    const ticket = await tickets.closable(await actors.fromInteraction(i), idArg(arg));
    await i.showModal(closeModal(ticket.id));
  });

  router.component('tickets:close-submit', async (i, [arg]) => {
    if (!i.isModalSubmit()) return;
    await deferEphemeral(i);
    const actor = await actors.fromInteraction(i);
    await closeTicket(i, actor, idArg(arg), i.fields.getTextInputValue('reason'));
  });

  router.component('tickets:accept', async (i, [arg]) => {
    if (!i.isButton()) return;
    const id = idArg(arg);
    await i.showModal(acceptModal(id, await accept.form(await actors.fromInteraction(i), id)));
  });

  router.component('tickets:accept-submit', async (i, [arg]) => {
    if (!i.isModalSubmit()) return;
    await deferEphemeral(i);
    const actor = await actors.fromInteraction(i);
    const rank = i.fields.getStringSelectValues('rank')[0] ?? '';
    if (!isRank(rank)) throw new UserFacingError(coreStrings.noPermission);
    const { who, allianceTag, notes } = await accept.accept(
      actor,
      idArg(arg),
      rank,
      optionalTextValue(i, 'nickname'),
    );
    await respond(i, { content: membersStrings.withNotes(s.accepted(who, allianceTag, rank), notes) });
  });

  router.command('ticket', async (i) => {
    const sub = i.options.getSubcommand();
    if (sub === 'open') {
      await showOpenForm(i, typeArg(i.options.getString('type', true)));
      return;
    }
    const actor = await actors.fromInteraction(i);
    // The other subcommands act on the ticket of the channel they are used in.
    const ticket = await tickets.inChannel(i.channelId);
    if (sub === 'accept') {
      await i.showModal(acceptModal(ticket.id, await accept.form(actor, ticket.id)));
      return;
    }
    await deferEphemeral(i);
    switch (sub) {
      case 'claim':
        await tickets.claim(actor, ticket.id);
        await respond(i, { content: s.claimed });
        return;
      case 'add': {
        const target = await discordPerson(i.options.getUser('user', true).id);
        await tickets.addUser(actor, ticket.id, target);
        await respond(i, { content: s.added(await ctx.identities.discordText(target)) });
        return;
      }
      case 'close':
        await closeTicket(i, actor, ticket.id, i.options.getString('reason', true));
        return;
    }
    throw new UserFacingError(coreStrings.unknownInteraction);
  });
}
