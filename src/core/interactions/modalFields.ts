import type { ModalSubmitInteraction } from 'discord.js';

/** Values of an optional select menu in a modal: a missing or empty field reads as no choice. */
export function optionalSelectValues(i: ModalSubmitInteraction, id: string): readonly string[] {
  try {
    return i.fields.getStringSelectValues(id);
  } catch {
    return [];
  }
}

/** Value of a text input that a modal may not have: a missing field reads as an empty string. */
export function optionalTextValue(i: ModalSubmitInteraction, id: string): string {
  try {
    return i.fields.getTextInputValue(id);
  } catch {
    return '';
  }
}
