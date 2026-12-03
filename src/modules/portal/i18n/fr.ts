import type { ServerEntry, ServerKey } from './index.ts';

// French typography: a no-break space (\u00a0) before ":" and a narrow one (\u202f) before "!" and "?", written as
// escapes so that they show.
export const serverFr = {
  'push.mention.title': "{name} t'a mentionné dans #{channel}",
  'push.reply.title': "{name} t'a répondu dans #{channel}",
  'push.mention.image': 'A envoyé une image',
  'push.mention.hidden': 'Nouveau message',
  'push.someone': "Quelqu'un",
  'event.soon': {
    one: '{event} commence dans {count} minute',
    many: '{event} commence dans {count} minutes',
    other: '{event} commence dans {count} minutes',
  },
  'event.now': '{event} commence maintenant',
  'event.soonHours': {
    one: '{event} commence dans {count} heure',
    many: '{event} commence dans {count} heures',
    other: '{event} commence dans {count} heures',
  },
  'event.soonDays': {
    one: '{event} commence dans {count} jour',
    many: '{event} commence dans {count} jours',
    other: '{event} commence dans {count} jours',
  },
  'push.event.body': 'Ouvre le portail pour répondre.',
  'push.approved.title': 'Bienvenue dans {alliance}\u202f!',
  'push.approved.body': 'Ta demande a été acceptée. Ouvre le portail pour commencer.',
  'push.rejected.title': 'Ta demande pour rejoindre {alliance}',
  'push.rejected.body': "Elle n'a pas été acceptée\u00a0: {reason}",
  'push.staff.title': 'Nouvelle demande pour {alliance}',
  'push.staff.body': '{name} attend la réponse des responsables.',
  'ics.name': 'Événements {brand}',
  'ics.nameAlliance': 'Événements {brand} · {alliance}',
  'ics.description': 'Réponses et détails sur le portail\u00a0: {url}',
  'push.ticket.message': 'Nouveau message dans le ticket {ticket}',
  'push.ticket.body': 'Ouvre le portail pour le lire.',
  'push.ticket.closed': 'Le ticket {ticket} a été fermé',
  'push.ticket.closedBody': 'Ouvre le portail pour voir la raison.',
  'push.ticket.added': "On t'a ajouté au ticket {ticket}",
  'push.ticketStaff.title': 'Nouveau ticket {ticket}',
  'push.mention.ticketTitle': "{name} t'a mentionné dans le ticket {ticket}",
  'push.reply.ticketTitle': "{name} t'a répondu dans le ticket {ticket}",
  'push.mention.suggestionTitle': "{name} t'a mentionné dans la suggestion {suggestion}",
  'push.reply.suggestionTitle': "{name} t'a répondu dans la suggestion {suggestion}",
} satisfies Record<ServerKey, ServerEntry>;
