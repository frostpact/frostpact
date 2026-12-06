# Configuration files

Three YAML files configure what an installation looks like. They live in `CONFIG_DIR` (`/app/config` in the image,
`./config` next to the compose file). The bot reads them when it starts: after a change, restart it. A file that breaks a
rule stops the bot with a message such as `Invalid server template: <path>: <rule>`.

| File | Read by | Required |
| --- | --- | --- |
| `server-template.yaml` | the bot, at every start | always |
| `event-presets.yaml` | the modules `events` and `admin` | with either of them |
| `translate.yaml` | the modules `translate` and `writing` (its glossary) | with either of them |
| `brand/` (icons) | the panel, the portal and the bridge | no |

## server-template.yaml

The roles, categories, channels and panels of the server. `/setup preview` shows what would change and `/setup apply`
applies it. The bot creates the roles, categories and channels that are missing, puts back the permissions it manages, the
tags of the forums and the panels; it never deletes or renames a channel or a role. On a server that already exists,
Discord puts new categories at the bottom, in the order of the template.

```yaml
version: 1
roles: [...]
allianceRoles: { member: '{TAG}', r4: '{TAG} R4', r5: '{TAG} R5' }
categories: [...]
allianceCategory: { ... }
```

### roles

The roles of the whole server: `key` (lowercase letters, digits and dashes), `name` (up to 100 characters) and, optionally,
`permissions`: names of `PermissionFlagsBits` of discord.js that the bot gives the role on the server and puts back when
someone changes them. A role without `permissions` keeps whatever the server gives it. The keys `guest`, `diplomat` and
`moderator` are the roles the code knows; the Moderator role is given by the Admins by hand.

### allianceRoles

The names of the three roles of each alliance. `{TAG}` becomes the tag of the alliance.

### categories and allianceCategory

A category has `key`, `name`, `view`, `send`, `manage` and `channels`. `allianceCategory` is the category every alliance
gets, once per alliance; there `{TAG}` is the tag and `{tag}` the tag in lowercase.

A channel has `key`, `name`, `type` (`text`, the default, `voice` or `forum`), optionally `panel` and its own `view`, `send`
and `manage`, which replace those of the category. A forum channel can also have `reply` (who writes in the posts; in a
forum `send` means creating posts), `tags` (up to 20, at most 20 characters each, applied only by the bot) and
`allianceTags: true` (one more tag per alliance). Text channel names use lowercase letters, digits, `-` and `_`.

`view`, `send`, `manage` and `reply` are lists of principals:

| Principal | Who |
| --- | --- |
| `everyone` | Everyone on the server. |
| `guest`, `diplomat`, `moderator` | The roles of the same keys. |
| `members`, `r4`, `r5` | The members, R4 or R5 of every active alliance. |
| `own-members`, `own-r4`, `own-r5` | Only in `allianceCategory`: the members, R4 or R5 of the alliance of that category. |

Rules: whoever sends must view, whoever manages must send, whoever replies must view.

### Keys the code uses

The bot finds these channels by their `key`: keep the keys when you edit the template.

| Key | Where | Used for |
| --- | --- | --- |
| `bot-log` | `categories` | Notes for the Admins and the panel of the Admins. |
| `ticket-logs` | `categories` | Transcripts of the tickets of the alliances and of the applications. |
| `gift-codes` | `categories` | New gift codes and the progress of the redemptions. |
| `supporters` | `categories` | Ko-fi donations. |
| `suggestions` | `categories` (a forum) | The posts of the suggestions. |
| `events` | `categories` and `allianceCategory` | Announcements of state and alliance events. |
| `tickets` | a category | The channels of the tickets, one per ticket. |
| `staff` | `allianceCategory` | The panel and the requests for the R4 and R5 of the alliance. |
| `chat` | `allianceCategory` | The welcome of a new member. |

### Panels

A channel with `panel` gets a message with buttons; the modules add their own buttons to it:

| Panel | Buttons from |
| --- | --- |
| `welcome` | `members` (registration) |
| `staff` | `members`, `events`, `structure` (temporary channels and channel tools) |
| `admin` | `structure` (Setup preview, Setup apply, Add alliance, Bot status, Edit donations), `events` |
| `donations` | `structure` (the donation links) |
| `giftcodes` | `giftcodes` |
| `tickets` | `tickets` |
| `suggestions` | `suggestions` |

## event-presets.yaml

The catalog of the "New event" menu, on Discord and in the panel. A preset proposes values; the R4 confirms or changes
them when creating the event, and events already created do not change.

| Field | Rule |
| --- | --- |
| `key` | 1 to 30 lowercase letters, digits and dashes; unique; `custom` and `custom-state` are reserved. |
| `name` | Up to 50 characters. |
| `emoji` | Up to 10 characters. |
| `description` | Up to 100 characters; shown in the menu. |
| `scope` | `alliance` (an event of one alliance) or `state` (an event of the whole state). |
| `default_recurrence` | `{ kind: once }`, `{ kind: every_n_days, interval_days: N }` with N from 1 to 365, or `{ kind: weekly, weekdays: [tue, thu] }` (`sun` to `sat`; without `weekdays`, the day of the first date). |
| `duration_minutes` | 1 to 1440. |
| `reminder_offsets_min` | Up to 5 different values, 0 to 1440 minutes before the start. |
| `rsvp_options` | Up to 4 different answers of up to 80 characters; `[]` for no buttons; left out: `Yes`, `No`, `Maybe`. |
| `post_ahead_hours` | 0 to 168, default 24: how long before the start the event is announced. |

The file has `version: 1` and 1 to 23 presets (the menu holds 25 options: the presets and the two custom ones).

## translate.yaml

```yaml
version: 1
flags:
  '🇮🇹': Italian
glossary:
  - { term: R4, meaning: alliance officer }
```

- `flags`: a flag emoji (a country or a subdivision flag) and the English name of a language, as the model reads it
  (`^[A-Z][A-Za-z ()-]{1,39}$`, for example `Brazilian Portuguese`). At least one. A reaction with a flag that is not
  listed does nothing; a language may have more flags. The same English name as a language of Discord shares the cache
  with "Translate to my language".
- `glossary`: up to 60 terms of the game that the translation (and the writing help) keeps as written, each `term` up to 40 characters with an
  optional `meaning` up to 100 characters for the model. A term may appear once.

## Icons

The folder `brand/` inside the configuration folder (`CONFIG_DIR`, mounted on `/app/config`: with the compose file of this
repository, `config/brand/` next to it) replaces the icons of the image with your own. The folder and every file in it
are optional.

| File | Used for |
| --- | --- |
| `favicon.svg` | The favicon of the staff panel and of the portal. |
| `icon-192.png` | The icon of the portal app, 192 px. It is also the avatar of the webhooks the bridge creates on Discord. |
| `icon-512.png` | The icon of the portal app, 512 px. |
| `icon-maskable-512.png` | The maskable icon of Android, 512 px: keep the drawing inside the central 80%, because Android crops the rest. |

- **When a file is not used.** A file that is missing is skipped and the icon of the image is served instead. A file that
  is not a regular file (a folder, for example), is larger than 1 MB or cannot be read writes a warning in the log, once
  per file, and the icon of the image is used.
- **Updating.** The files are read at every request: replace the file, no restart needed (the avatar of webhooks the bridge already created stays as it was: webhooks already created keep their avatar). Apps already installed change
  their icon on their own schedule: Android when it checks the manifest again; iOS never, because it takes the icon once,
  when the app is installed.
- **Public.** The content of these files is served to everyone, also when the file is a symbolic link: never point one at
  something private.
