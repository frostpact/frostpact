import type {
  OpenTicketBody,
  PortalPersonPick,
  PortalTicketForm,
  PortalTicketRole,
  PortalTicketStatus,
  PortalTicketType,
} from '@api/portal';
import type { MessageKey } from '@portal/i18n';

/** The limits of the forms of the bot (src/modules/tickets/forms.ts, ui.ts): the page stops before the server says 422. */
export const TICKET_LIMITS = { topic: 100, description: 1000, what: 1000, reason: 500 } as const;

export const ticketTypeKey = (type: PortalTicketType) => `tickets.type.${type}` as const satisfies MessageKey;
export const ticketStatusKey = (status: PortalTicketStatus) =>
  `tickets.status.${status}` as const satisfies MessageKey;
export const ticketRoleKey = (role: PortalTicketRole) => `tickets.role.${role}` as const satisfies MessageKey;

/** The fields of a ticket as rows of the details, in the order of the card on Discord. Values are plain text. */
export function ticketFormRows(form: PortalTicketForm): { label: MessageKey; value: string }[] {
  switch (form.type) {
    case 'support':
      return [
        { label: 'tickets.field.topic', value: form.topic },
        { label: 'tickets.field.description', value: form.description },
      ];
    case 'report':
      return [
        { label: 'tickets.field.reported', value: form.reported },
        { label: 'tickets.field.what', value: form.what },
      ];
    case 'diplomacy':
      return [
        { label: 'tickets.field.allianceState', value: form.allianceState },
        { label: 'tickets.field.topic', value: form.topic },
        { label: 'tickets.field.message', value: form.message },
      ];
    case 'application':
      return [
        { label: 'tickets.field.fid', value: form.fid },
        { label: 'tickets.field.why', value: form.why },
      ];
  }
}

export interface TicketDraft {
  type: 'support' | 'report';
  topic: string;
  description: string;
  person: PortalPersonPick | null;
  what: string;
}

const fits = (text: string, max: number) => text.trim().length >= 1 && text.trim().length <= max;

/** The body of the tickets route POST, or null while the form is not complete. */
export function openTicketBody(d: TicketDraft): OpenTicketBody | null {
  if (d.type === 'support') {
    if (!fits(d.topic, TICKET_LIMITS.topic) || !fits(d.description, TICKET_LIMITS.description)) return null;
    return { type: 'support', topic: d.topic.trim(), description: d.description.trim() };
  }
  if (d.person === null || !fits(d.what, TICKET_LIMITS.what)) return null;
  return { type: 'report', person: d.person.token, what: d.what.trim() };
}

// Direction marks and overrides (LRM, RLM, ALM, LRE..RLO, LRI..PDI): a name or a field must not reorder the line around it.
const BIDI_CONTROLS = /[؜‎‏‪-‮⁦-⁩]/g;

/** Text typed by a person, for display: the bidi controls are taken out (the element also isolates the text). */
export const plainText = (text: string): string => text.replace(BIDI_CONTROLS, '');

/** The search of the people starts when the text has rested this long. */
export const SEARCH_DELAY_MS = 300;
