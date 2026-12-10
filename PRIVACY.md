# Privacy notes for operators

This file is for whoever runs an installation of Frostpact: what the bot stores, what leaves your server and how members
delete their data. You choose the modules and you answer to your members for them; in the European Union you are the
controller of their personal data under the GDPR. Tell your members what your installation does. This file is a starting
point, not legal advice.

## What the bot stores

In its PostgreSQL database:

- the Discord user IDs of the people it meets; the registrations of the members with their Player IDs and the game data
  read from Whiteout Stats (nickname, furnace level, state, alliance); their farm accounts;
- events, answers and attendance; tickets (the answers of their form; the transcript is not in the database, see below); suggestions and votes; gift code redemptions;
- translations, kept 30 days as a cache;
- a log of the requests to the AI (`ai_calls`): who asked, when, the feature, the model, the tokens, the cost and the outcome, with the languages of a translation and, for a draft of the writing help, whether it was new or an update, where it was asked (the portal or `/draft`), how many screenshots and questions it had and whether it was published, and never the text; it is kept 13 months, and the Admins see it in AI usage and can download it as CSV, with the id of the person and not the name;
- the drafts of the writing help (`writing_drafts`): the title, tags, messages and questions the assistant answered and, for an update, the messages of the post that were given to it; only the person who asked opens a draft, and it is deleted after 24 hours. The screenshots are not kept, and the notes are not either, except when `/draft` offers Try again (the assistant is busy, over its hourly limit or not answering): then the typed notes, title and language wait in `interaction_sessions` for 15 minutes: they are deleted when the button is used, and an expired row within the next hour;
- Ko-fi donations: the name and the message the donor chose to show, the amount, the currency and the tier (not the
  e-mail address);
- for the portal: sessions and personal links (only SHA-256 hashes of their tokens), push subscriptions, the calendar
  link of each person (hashed), notifications, preferences and the messages of the channels and forums linked to Discord (for a post of a
  forum also its title, tags and state, and the Discord user ID of who made it);
- an audit log of the actions of the staff and of some actions of the members, such as a registration deleted.

A post made from the portal is written on Discord with the webhook of the forum, under the name of the person; the
portal keeps that the person made it. The portal keeps which posts and forums a person follows, until they stop, the
post or forum is deleted or unlinked, or "Delete my data" (which also forgets which posts the person made).

On disk, in the media volume: images sent from the portal, until they reach Discord (an unused one goes after an hour),
and a cache of Discord attachments and emojis, capped by `PORTAL_MEDIA_CACHE_MB`.

The daily backups in `backups/` hold the whole database for 7 days; the dumps belong to root and have permissions 600. The
logs (the standard output of the container) carry IDs and events: the logger removes tokens, and the webhook listener never
logs bodies.

## What leaves your server

| Destination                                                       | What                                                                                                                                             | When                                  |
| ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------- |
| Discord                                                           | What the bot posts; the messages written in the chat of the portal, posted through webhooks with the author's name.                              | Always; the chat with `bridge`.       |
| Anthropic                                                         | The text of a message someone asks to translate and the target language, with the glossary of `translate.yaml`.                                  | `translate`                           |
| Anthropic (writing help)                                          | The notes and the screenshots a person gives it and, for an update, the text of the messages of the post, with the glossary of `translate.yaml`. | `writing`                             |
| The platform that hosts the installation                          | The credit spends of the writing help: an id, the action, the credits and the time; no personal data.                                            | Platform mode with `PLATFORM_TOKEN`.  |
| Whiteout Stats                                                    | Player IDs, to read the game data.                                                                                                               | `members`                             |
| The gift code service of the game                                 | Player IDs and gift codes.                                                                                                                       | `giftcodes` with `GIFTCODE_SIGN_KEY`  |
| whiteoutsurvival.dev                                              | Nothing personal: the bot only reads the list of codes.                                                                                          | `giftcodes`                           |
| Push services of the browsers (Google, Mozilla, Apple, Microsoft) | Encrypted notifications for the devices that subscribed.                                                                                         | `portal` with VAPID keys              |
| Calendar apps                                                     | The events, through the personal calendar link of a member.                                                                                      | When a member subscribes to the link. |
| Cloudflare                                                        | All the traffic of the panel, the portal and the webhooks.                                                                                       | With the Cloudflare Tunnel.           |

The writing help sends to Anthropic the notes and the screenshots a person gives it and, for an update, the text of
the messages of the post. The draft it answers stays in the database for 24 hours and only the person who asked opens
it; the notes are not kept, except that `/draft` holds them for 15 minutes when it offers Try again. `ai_calls`
keeps for 13 months who asked for a draft, when, with how many screenshots and questions, what it cost and whether it
was published, never the text; the Admins read it in AI usage. Delete my data
deletes the drafts of the person and unlinks them from the rows of `ai_calls`, which stay for the costs.

The bot sends pushes only to `fcm.googleapis.com`, `updates.push.services.mozilla.com`, `web.push.apple.com` and the
hosts under `notify.windows.com`. Whoever has a calendar link sees the events in it; Profile → New calendar link makes a new link and
the old one stops at once. Ko-fi sends the donations to the bot; the bot sends nothing to Ko-fi. The address of a visitor, read from
`CF-Connecting-IP`, is used only by the rate limit, in memory, and is not saved.

## How members delete their data

On Discord with `/unregister` or Delete my data under `/profile`; in the portal with More → Delete my data (the page of a person who is not approved yet has the same button). The bot
deletes:

- the registration and the game accounts;
- their votes on suggestions, their answers to events and their attendance marks, their place in tickets, their gift
  code redemptions, their translations and translation requests, their drafts of the writing help;
- their link to the rows of the log of the AI requests: the rows stay, without the person, for the costs;
- in the portal: sessions (also those of the staff panel opened from the portal), push subscriptions, the calendar link,
  notifications, personal links, preferences and pending requests to link Discord;
- the messages they wrote in the chat and in the forums of the portal: from the database at once, from Discord through a background job
  that tries again when Discord fails.

Delete my data is refused for 24 hours after a registration was rejected; the member can try again after that.

What stays:

- the totals shown in the announcements of events that are already over: they are numbers, without names, and are not
  redrawn when an answer is deleted;
- the identity, with the Discord user ID of a person who has Discord (a person without Discord is closed and cannot sign
  in again); the audit log points to it;
- tickets, with the answers of their form (`form_data`), and suggestions, with their title, text and author name;
- the transcripts of closed tickets: the bot posts them in `#ticket-logs` (`#bot-log` for reports) and sends them to the
  author in a direct message. They are messages of the bot, which the member cannot delete alone, and neither can the
  bot on their behalf;
- what they wrote directly on Discord, the posts of a linked forum included (Discord's own tools delete it; the portal
  follows);
- the entries of the audit log, and the backups until they rotate out after 7 days;
- the rows of the log of the AI requests, without the person, until they are 13 months old.

## How long things stay

| Data                                | How long                                                   |
| ----------------------------------- | ---------------------------------------------------------- |
| Personal links of the portal        | 7 days, or until used.                                     |
| Sessions of the staff panel         | 7 days without use, 30 days at most.                       |
| Sessions of the portal              | 90 days without use.                                       |
| Images sent from the portal         | Until they reach Discord; an unused one, an hour.          |
| Translations                        | 30 days.                                                   |
| Drafts of the writing help          | 24 hours.                                                  |
| Try again notes of `/draft`         | 15 minutes, deleted when used; an expired row, an hour.    |
| Log of the AI requests (`ai_calls`) | 13 months.                                                 |
| Cache of Discord media              | Until the cap of `PORTAL_MEDIA_CACHE_MB`.                  |
| Backups made by the compose file    | 7 days.                                                    |
| Logs of the container               | Docker keeps 3 files of 10 MB (`json-file`).               |
| Messages of the portal chat         | No expiry, until deleted or the author deletes their data. |
| Posts of the linked forums          | Until deleted on Discord or the forum is unlinked.         |
| Events, answers, attendance         | No expiry.                                                 |
| Tickets and suggestions             | No expiry.                                                 |
| Registrations of members who left   | No expiry, until they delete their data.                   |
| Audit log                           | No expiry.                                                 |

## Your checklist

- Tell your members which modules you run and what they send out (the table above).
- Give the Anthropic key a spend limit and keep the monthly budgets of the translations and of the writing help low (`TRANSLATE_MONTHLY_BUDGET_USD`, `WRITING_MONTHLY_BUDGET_USD`, or Settings → AI in the panel).
- Keep `.env.production` and `backups/` readable only by you, and copy the backups to a safe place.
- Serve the panel and the portal over HTTPS only.
