import { ERROR_KEYS } from '../../core/errorKeys.ts';
import { UserFacingError } from '../../core/errors.ts';
import { parseFid, parseFurnace } from '../members/rules.ts';
import { ticketsStrings as s } from './strings.ts';
import type { OpenInput, SimpleForm } from './types.ts';

export interface FieldSpec {
  label: string;
  max: number;
}

/** The free-text fields of the open forms: the modal and the validation use the same limits. */
export const FIELDS = {
  why: { label: 'Why do you want to join?', max: 1000 },
  topic: { label: 'Topic', max: 100 },
  description: { label: 'Description', max: 1000 },
  allianceState: { label: 'Your alliance & state', max: 100 },
  message: { label: 'Message', max: 1000 },
  what: { label: 'What happened?', max: 1000 },
} as const satisfies Record<string, FieldSpec>;

/** A required text: trimmed, from 1 to `max` characters. Stored raw, shown with plain(). */
export function requiredText(input: string, field: FieldSpec): string {
  const value = input.trim();
  if (value.length < 1 || value.length > field.max)
    throw new UserFacingError(s.fieldLength(field.label, field.max), {
      key: ERROR_KEYS.ticketFieldLength,
      params: { max: field.max },
    });
  return value;
}

/** Support, diplomacy and report forms: only text to check. */
export function simpleForm(input: Exclude<OpenInput, { type: 'application' }>): SimpleForm {
  switch (input.type) {
    case 'support':
      return {
        type: 'support',
        topic: requiredText(input.topic, FIELDS.topic),
        description: requiredText(input.description, FIELDS.description),
      };
    case 'diplomacy':
      return {
        type: 'diplomacy',
        allianceState: requiredText(input.allianceState, FIELDS.allianceState),
        topic: requiredText(input.topic, FIELDS.topic),
        message: requiredText(input.message, FIELDS.message),
      };
    case 'report': {
      // A person of the portal without Discord is kept by identity, never as a mention.
      if (input.reportedIdentityId) {
        return {
          type: 'report',
          reportedUserId: '',
          reportedIdentityId: input.reportedIdentityId,
          what: requiredText(input.what, FIELDS.what),
        };
      }
      if (!input.reportedUserId) {
        throw new UserFacingError(s.pickReportedUser, { key: ERROR_KEYS.ticketPickReported });
      }
      return {
        type: 'report',
        reportedUserId: input.reportedUserId,
        what: requiredText(input.what, FIELDS.what),
      };
    }
  }
}

export interface ApplicationInput {
  allianceId: number;
  fid: string;
  furnaceLevel: number | null;
  why: string;
}

/** The application form, with the same Player ID and furnace rules as the registration. */
export function applicationInput(input: Extract<OpenInput, { type: 'application' }>): ApplicationInput {
  return {
    allianceId: input.allianceId,
    fid: parseFid(input.fid),
    furnaceLevel: parseFurnace(input.furnace),
    why: requiredText(input.why, FIELDS.why),
  };
}
