import type {
  AnySelectMenuInteraction,
  ButtonInteraction,
  ChatInputCommandInteraction,
  Interaction,
  MessageContextMenuCommandInteraction,
  ModalSubmitInteraction,
} from 'discord.js';
import { newErrorRef, UserFacingError } from '../errors.ts';
import type { Logger } from '../logger.ts';
import { coreStrings } from '../strings.ts';
import { decodeId } from './customId.ts';
import { keepReply, respond } from './respond.ts';

export type ComponentInteraction = ButtonInteraction | AnySelectMenuInteraction | ModalSubmitInteraction;
export type CommandHandler = (interaction: ChatInputCommandInteraction) => Promise<void>;
/** A command of the message menu (Apps → …): Discord gives it the message it was used on. */
export type MessageCommandHandler = (interaction: MessageContextMenuCommandInteraction) => Promise<void>;
export type ComponentHandler = (interaction: ComponentInteraction, args: string[]) => Promise<void>;

export class InteractionRouter {
  private readonly logger: Logger;
  private readonly commands = new Map<string, CommandHandler>();
  private readonly messageCommands = new Map<string, MessageCommandHandler>();
  private readonly components = new Map<string, ComponentHandler>();

  constructor(logger: Logger) {
    this.logger = logger;
  }

  command(name: string, handler: CommandHandler): void {
    if (this.commands.has(name)) throw new Error(`Duplicate command handler: ${name}`);
    this.commands.set(name, handler);
  }

  messageCommand(name: string, handler: MessageCommandHandler): void {
    if (this.messageCommands.has(name)) throw new Error(`Duplicate message command handler: ${name}`);
    this.messageCommands.set(name, handler);
  }

  component(route: string, handler: ComponentHandler): void {
    if (this.components.has(route)) throw new Error(`Duplicate component handler: ${route}`);
    this.components.set(route, handler);
  }

  async dispatch(interaction: Interaction): Promise<void> {
    try {
      if (interaction.isChatInputCommand()) {
        const handler = this.commands.get(interaction.commandName);
        if (!handler) throw new UserFacingError(coreStrings.unknownInteraction);
        await handler(interaction);
        return;
      }
      if (interaction.isMessageContextMenuCommand()) {
        const handler = this.messageCommands.get(interaction.commandName);
        if (!handler) throw new UserFacingError(coreStrings.unknownInteraction);
        await handler(interaction);
        return;
      }
      if (interaction.isButton() || interaction.isAnySelectMenu() || interaction.isModalSubmit()) {
        // A private reply someone clicks on is in use: it stays until the bot answers on it again.
        if (interaction.message) keepReply(interaction.message.id);
        const decoded = decodeId(interaction.customId);
        const handler = decoded ? this.components.get(decoded.route) : undefined;
        if (!decoded || !handler) throw new UserFacingError(coreStrings.unknownInteraction);
        await handler(interaction, decoded.args);
      }
    } catch (err) {
      await this.report(interaction, err);
    }
  }

  private async report(interaction: Interaction, err: unknown): Promise<void> {
    if (!interaction.isRepliable()) {
      this.logger.error({ err }, 'interaction failed');
      return;
    }
    if (err instanceof UserFacingError) {
      await respond(interaction, { content: err.message }).catch((e: unknown) =>
        this.logger.warn({ err: e }, 'could not deliver error message'),
      );
      return;
    }
    const ref = newErrorRef();
    this.logger.error({ err, ref, type: interaction.type }, 'interaction failed');
    await respond(interaction, { content: coreStrings.genericError(ref) }).catch((e: unknown) =>
      this.logger.error({ err: e, ref }, 'could not deliver error message'),
    );
  }
}
