import type { Interaction } from 'discord.js';

export interface FakeCall {
  method: 'reply' | 'editReply' | 'followUp' | 'deferReply' | 'deferUpdate' | 'showModal';
  payload: unknown;
}

/** The message a message command was used on: what the handlers read of it. */
export interface FakeTargetMessage {
  id: string;
  channelId: string;
  content: string;
  author: { id: string; bot: boolean };
}

interface FakeOptions {
  kind: 'command' | 'messageCommand' | 'button' | 'select' | 'modal';
  commandName?: string;
  customId?: string;
  deferred?: boolean;
  userId?: string;
  subcommand?: string;
  /**
   * Command options by name: strings, booleans, numbers, `{ id }` for users and channels, `{ url, name, contentType, size }`
   * for attachments.
   */
  options?: Record<string, unknown>;
  /** Modal fields by custom id: text inputs are strings, select menus (user selects too) string arrays. */
  fields?: Record<string, string | string[]>;
  /** The message a component (or a modal sent from it) belongs to. */
  messageId?: string;
  /** Values picked in a select menu. */
  values?: string[];
  /** A modal opened from a message component (true) or from a slash command (false, the default). */
  fromMessage?: boolean;
  /** The channel the interaction happened in. */
  channelId?: string;
  /** Message commands only: the message it was used on. */
  targetMessage?: FakeTargetMessage;
  /** The language of the user's Discord client (default en-US). */
  locale?: string;
}

const TYPES = { command: 2, messageCommand: 2, button: 3, select: 3, modal: 5 } as const;

export function fakeInteraction(opts: FakeOptions): { interaction: Interaction; calls: FakeCall[] } {
  const calls: FakeCall[] = [];
  const state = { deferred: opts.deferred ?? false, replied: false };
  const options = opts.options ?? {};
  const fields = opts.fields ?? {};
  const field = (id: string): string[] => {
    const value = fields[id];
    if (value === undefined) throw new Error(`Missing modal field ${id}`);
    return Array.isArray(value) ? value : [value];
  };
  const fake = {
    commandName: opts.commandName,
    customId: opts.customId,
    channelId: opts.channelId ?? null,
    message: opts.messageId === undefined ? null : { id: opts.messageId },
    targetMessage: opts.targetMessage ?? null,
    locale: opts.locale ?? 'en-US',
    type: TYPES[opts.kind],
    user: { id: opts.userId ?? 'user-1' },
    get deferred() {
      return state.deferred;
    },
    get replied() {
      return state.replied;
    },
    isChatInputCommand: () => opts.kind === 'command',
    isMessageContextMenuCommand: () => opts.kind === 'messageCommand',
    isButton: () => opts.kind === 'button',
    isAnySelectMenu: () => opts.kind === 'select',
    isStringSelectMenu: () => opts.kind === 'select',
    isFromMessage: () => opts.fromMessage ?? false,
    values: opts.values ?? [],
    isModalSubmit: () => opts.kind === 'modal',
    isRepliable: () => true,
    options: {
      getSubcommand: () => opts.subcommand ?? '',
      getString: (name: string) => {
        const value = options[name];
        return typeof value === 'string' ? value : null;
      },
      getBoolean: (name: string) => {
        const value = options[name];
        return typeof value === 'boolean' ? value : null;
      },
      getInteger: (name: string) => {
        const value = options[name];
        return typeof value === 'number' ? value : null;
      },
      getUser: (name: string) => options[name] ?? null,
      getChannel: (name: string, required?: boolean) => {
        const value = options[name];
        if (value === undefined && required) throw new Error(`Missing option ${name}`);
        return value ?? null;
      },
      getAttachment: (name: string) => options[name] ?? null,
    },
    fields: {
      getTextInputValue: (id: string) => field(id)[0] ?? '',
      getStringSelectValues: (id: string) => field(id),
      getSelectedUsers: (id: string) => {
        const ids = field(id);
        return { size: ids.length, first: () => (ids[0] === undefined ? undefined : { id: ids[0] }) };
      },
    },
    reply: async (payload: unknown) => {
      calls.push({ method: 'reply', payload });
      state.replied = true;
    },
    editReply: async (payload: unknown) => {
      calls.push({ method: 'editReply', payload });
    },
    followUp: async (payload: unknown) => {
      calls.push({ method: 'followUp', payload });
    },
    deferReply: async (payload: unknown) => {
      calls.push({ method: 'deferReply', payload });
      state.deferred = true;
    },
    deferUpdate: async () => {
      calls.push({ method: 'deferUpdate', payload: undefined });
      state.deferred = true;
    },
    showModal: async (payload: unknown) => {
      calls.push({ method: 'showModal', payload });
      state.replied = true;
    },
  };
  return { interaction: fake as unknown as Interaction, calls };
}
