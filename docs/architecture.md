# Architecture

How Frostpact works inside: one process, one PostgreSQL database, one Discord server. To install it, see
[install.md](install.md); the YAML files are described in [configuration.md](configuration.md).

## Overview

```
                  Discord (gateway and REST API)
                                 ▲
                                 │ discord.js
  ┌──────────────────────────────┴─────────────────────────────┐
  │ One Node 26 process (src/index.ts, src/app.ts)             │
  │   core: configuration, scheduler, identities, sessions,    │
  │         audit, live bus, web security                      │
  │   modules: structure, members, events, tickets, …          │
  │   listeners:                                               │
  │     HTTP_PORT     webhooks (Ko-fi)                         │
  │     ADMIN_PORT    staff panel and its API                  │
  │     PORTAL_PORT   portal and its API                       │
  │     MONITOR_PORT  /healthz and /metrics, never published   │
  └──────────────────────────────┬─────────────────────────────┘
                                 │ pg, drizzle-orm
                           PostgreSQL 18
```

- Node 26 runs the TypeScript files of the bot directly (type stripping, `erasableSyntaxOnly`): the bot has no build
  step. The image runs `node src/index.ts`.
- The two web apps (`web/src/admin`, `web/src/portal`, with shared code in `web/src/shared`: React, TanStack Query,
  Vite) are built into `web/dist`, which the bot serves on the listeners of the panel and of the portal. The build
  uses relative paths (`base: './'`). When `ADMIN_PUBLIC_URL` has a path, the server strips it before its routes, puts
  it back in redirects, answers 404 outside it and writes `<base href>` in the entry pages
  (`src/core/web/basePath.ts`).
- `src/core` holds the shared services, `src/modules/<name>` one folder per module, `src/adapters` the clients of
  external services (Whiteout Stats, Anthropic, the gift code service of the game, the public list of gift codes),
  `src/core/db/schema.ts` the tables and `drizzle/` the SQL migrations generated from it.
- The requests to Whiteout Stats, to the public list of gift codes and to the gift code service of the game name
  themselves with the User-Agent `Frostpact/<sha> (+https://github.com/frostpact/frostpact; <purpose>)`
  (`src/core/userAgent.ts`).
- The logs are JSON lines (pino) on standard output, with `"service":"frostpact"`.

## Startup and shutdown

1. `src/index.ts` reads the configuration (`src/core/config.ts`, checked with zod); a wrong value stops the process with
   `Invalid configuration: …`, naming the variable.
2. The migrations of `drizzle/` run first, on a connection pool of their own without the time limit of the statements.
   The pool of the bot then limits every statement to 30 seconds.
3. The server template (`config/server-template.yaml` under `CONFIG_DIR`) is read, then every module of
   `ENABLED_MODULES` registers its handlers, jobs, panels, data erasers and web listeners. A module that misses another
   module or its key stops the start here (for example `The portal module needs the admin module`).
4. The modules subscribe to the events of the Discord client (the chat loads its linked channels here, before the
   login). The monitor listener opens on `MONITOR_PORT` (`GET /healthz` answers `503` until the first health check,
   `GET /metrics` already answers), then the client logs in with the intents the modules need: Guilds and GuildMembers
   always, the message and reaction intents for `bridge` and `translate` (`src/core/intents.ts`).
   The caches of discord.js keep no message, and the users who are not members leave them every hour
   (`src/core/discordCache.ts`): a module that listens to message or reaction events declares `Partials.Message` and
   `Partials.Reaction`, so the events of the messages the bot does not keep still reach it.
5. When Discord is ready, the bot fetches the server (`GUILD_ID`) and, in the background, leaves every other server it
   is in (a warning in the log and a line in `#bot-log` for each; a server it is added to later is left at once, or at the next start if it was added while the bot was disconnected from Discord,
   `src/core/foreignGuilds.ts`). It runs the `onReady` of the modules, checks its own permissions
   against `src/core/botPermissions.ts` (one warning in the log and in `#bot-log` that lists the missing ones),
   registers the commands on the server, refreshes the button panels (a failure is reported and the start goes
   on), and starts the scheduler. The log says `bot ready`.
6. Then the listeners of the panel and of the portal open: they need the server for every request. The webhook listener
   opens only if a module registered a route.
7. Every 30 seconds the bot checks its health (`src/core/health.ts`): the start is over, the connection to Discord is
   ready, and the database answers `select 1` within 10 seconds (one query at a time; one slower than the interval
   counts as down). `GET /healthz` answers from the last check: `200` when all three hold, else `503` with the parts
   that fail (`503` with `{"status":"stale"}` when the last check is more than three intervals old, `503` with
   `{"status":"starting"}` before the first one). After a good check the bot also touches `/tmp/heartbeat` (deprecated, read by the health check of earlier
   compose files) and, when `UPTIME_PUSH_URL` is set, calls it.

`GET /metrics` (`src/core/metrics.ts`, @prometheus-io/client) answers in the Prometheus text format: the process (memory, CPU,
event loop, garbage collection), the build, the parts of the last health check, the latency and the rate limits of
Discord, the lines of the log at `warn`, `error` and `fatal`, the entries of the caches of discord.js
(`src/core/discordCache.ts`), and what the core and the modules add through `ctx.metrics`. A value read from the
database is kept for a minute and given up after 5 seconds; a read that fails leaves only its own metric out of the
answer. The list is in [install.md](install.md#health-check-and-metrics).

On `SIGTERM` (or `SIGINT`) the health checks stop and the monitor listener closes, then the listeners of the panel and
of the portal (their live streams end first), then the webhook listener. The scheduler takes no new job and waits up to 20 seconds for the round under
way. Then each module stops, for 5 seconds at most: the portal stops its event listeners and waits for the pushes on
their way, and the chat ends the waits between attempts and finishes the message it is sending (a message still
`sending` is failed at the next start). Last, the Discord client and the database pool close.

## Modules

Every part is a module (`src/modules/index.ts`), turned on by `ENABLED_MODULES`. The table of what each module needs to
start is also in [install.md](install.md#modules).

| Module | What it does | Needs | Jobs and listeners |
| --- | --- | --- | --- |
| `structure` | Applies `config/server-template.yaml` (`/setup preview`, `/setup apply`), manages the alliances (`/alliance`), the channel tools, temporary channels and the donations panel. | always on | `structure.temp_warning`, `structure.temp_archive` |
| `members` | Registration with the Player ID, approvals, game accounts and farms, roles and nicknames from the game data, `/profile`, Delete my data. | `WHITEOUTSTATS_API_KEY` | `members.sync_main` (daily), `members.sync_farms` (weekly), `members.reconcile_roles` (every 6 hours and at start), `members.pending_reminder` |
| `events` | Events from presets, announcements, reminders, answers, attendance. | | `events.post_occurrence`, `events.remind`, `events.cleanup` |
| `tickets` | Private tickets with transcripts. | `members` | `tickets.inactivity` |
| `suggestions` | The forum of suggestions and its votes. | a Community server | |
| `giftcodes` | Reads the public list of codes every 20 minutes and announces the new ones; redeems them only with `GIFTCODE_SIGN_KEY`. | `members` | `giftcodes.poll_source`, `giftcodes.redeem_batch` |
| `translate` | Translations on request, with the model, the effort, the monthly budget and the hourly limit of Settings → AI. | `ANTHROPIC_API_KEY` | `translate.delete_reply`, `translate.purge_cache` (daily) |
| `writing` | Writing help for forum posts: Help me write and Update with AI in the portal, `/draft` on Discord. | `ANTHROPIC_API_KEY`; the portal part needs `portal` and `bridge` | `writing.purge_drafts` (hourly) |
| `donations` | Ko-fi webhooks and their announcements. | `KOFI_VERIFICATION_TOKEN` | `POST /webhooks/kofi` on `HTTP_PORT`, `donations.announce` |
| `admin` | The staff panel and its API. | `members`, `DISCORD_CLIENT_SECRET`, `ADMIN_PUBLIC_URL` | `ADMIN_PORT` |
| `portal` | The members' portal and its API. | `admin`, `members`, `DISCORD_CLIENT_SECRET`, `PORTAL_PUBLIC_URL` | `PORTAL_PORT`, `portal.purge_links` (daily), `portal.purge_notifications` (daily) |
| `bridge` | The chat of the portal, linked to Discord channels. | `members`, `DISCORD_CLIENT_SECRET`, a writable `PORTAL_MEDIA_DIR` | `bridge.purge_uploads` (every 10 minutes), `bridge.trim_media` (hourly), `bridge.delete_on_discord` |

The writing help (`src/modules/writing`) drafts forum posts. `ClaudeWriter` sends the notes, the screenshots (base64)
and, for an update, the messages of the post, with a cached system prompt and a structured answer; `WritingService`
applies the settings of Settings → AI, the monthly budget and its alerts (`AiAlerts`, shared with the translations),
the hourly limit of the person (counted on `ai_calls`) and one request at a time per person, checks the answer
against the rules of a post (`checkAnswer`) and keeps the draft in `writing_drafts` for 24 hours. `/draft` and the
portal (`DraftWriter`) are its two ways in; Save of an update writes the messages through the outbox of the chat
(`ChatWriter.applyUpdate`). The model never posts. When `/draft` gets no answer it keeps the typed notes in a session
of 15 minutes for Try again; the hourly purge job of the module deletes the expired sessions.

With `PLATFORM_TOKEN` the writing help also costs credits (`src/core/credits/`, `src/adapters/platformCredits.ts`). The
table `credit_balance` holds one row: `balance`, `reserved` (the credits of drafts in progress) and `synced_at`; the table
`credit_spends` holds one row per draft written: `id` (uuid), `action`, `credits`, `at` and `sent_at`, null until the
platform accepts it, with no identity. A draft reserves its credits before the model is called, the spend is written
when the draft is saved, and any other end gives the credits back. The jobs `credits.sync` (every 60 seconds) and
`credits.sync.now` (after each spend) send the spends not yet accepted to the platform and set the balance from its
answer: an id missing from `accepted` is a temporary error of the platform (it records every well-formed spend, even
beyond its balance), so it is sent again in the next round. At start the reserved credits go back to the balance.
`frostpact_credits_balance` and `frostpact_credits_unsent` are the metrics. The contract is in
[install.md](install.md#platform-mode).

The core registers two more jobs for every installation: `web.purge_sessions` (daily) and `ai.purge_calls` (daily: the rows of `ai_calls` older than 13 months).

A module receives the shared services in its context (`src/core/module.ts`): the erasers of Delete my data
(`src/core/userData.ts`), the sections of `/profile`, the button panels, the notices for the portal and the live bus go
through it. The AI features share their settings (Settings → AI) and the log of their requests (`ai_calls`, `ai_usage`) through `ctx.ai` (`src/core/ai/`). A module that works on the data of another builds that module's services from the same context (for example
`giftcodes` turns gift codes on and off through the account service of `members`). The bridge, the portal and the panel
share one set of chat services per process (`bridgeServices`, `src/modules/bridge/services.ts`).

### The scheduler

Jobs are rows of the `jobs` table (`src/core/scheduler.ts`). The scheduler reads the due ones 15 seconds after each
round ends, at most 10 a round, takes them with `for update skip locked` and runs them in the order they were due; a row
taken more than 5 minutes ago and never closed is taken again. A job has 3 attempts by default: after a failure it runs
again after 1 minute, then 5, then 25 for any later attempt. A job that fails its last attempt is reported in
`#bot-log`. Recurring jobs use their type as the dedupe key, so each has one pending row; the next row is written in the
transaction that closes the run. When the bot stops, the jobs taken but not started are released.

### Gift codes with and without a key

The project ships no signing key for the gift code service of the game (`src/modules/giftcodes/`).

- **Without `GIFTCODE_SIGN_KEY`**, the module only announces: every new code of the public list, or added by the staff,
  is posted in `#gift-codes`. Turn on and Turn off answer that redemption is not configured and change nothing; the
  panel shows no queue and no results, the portal has no gift codes page, `/profile` has no gift codes section. A
  redemption job left from a start with the key ends at once.
- **With the key**, a new code is first tried on one account (`GIFTCODE_CANARY_FID`, else the first account with gift
  codes on), then redeemed for every account with gift codes on, one request at a time, `GIFTCODE_DELAY_MS` apart. Every
  answer is saved before the next request, so a restart goes on from the first pending row; the queue pauses itself
  after repeated unknown answers, and an Admin can pause it.

The switch is `giftcodeRedeemOn` in `src/core/config.ts`: the members module, the panel and the portal read it.

## Identities

Every person is a row of `identities` with a uuid (`src/core/identity/identityRepo.ts`). A person with Discord has a
unique `discord_user_id`; the bot creates the row the first time it meets them. A person without Discord gets a row when
they register from the portal or when the staff add them from the panel. The records about people (registrations, game
accounts, tickets, suggestions, the portal sessions, the author of each row of the audit log) point to the uuid; a
Discord user ID is stored elsewhere only where it describes Discord itself: the author of a chat message that came from
Discord, a form in progress on Discord, a link request, a panel session opened with Discord.

- **Personal links.** A person without Discord signs in with a personal link (`src/core/web/loginLinks.ts`): 32 random
  bytes, valid 7 days, used once; the database keeps only its SHA-256, and a new link deletes the unused older ones.
  Links come from `/portal` (for an approved member), from the staff in the panel, and from Add member without Discord.
  Opening the link only hands the code to the page in the URL fragment: the session starts with the `POST` of its Sign
  in button, so the preview of a chat app cannot use the link up.
- **Registration from the portal.** The routes of the registration are public; a new person gets an identity, which is
  removed if the registration fails, and a session once the request is saved.
- **Linking Discord later.** When someone registers on Discord with the Player ID of an approved member of the portal,
  the bot opens a link request, valid 24 hours (`src/core/identity/linkRequests.ts`): the person confirms it in the
  portal, or the staff link it. Linking never merges data: the identity that held the Discord ID goes only if nothing
  refers to it, otherwise the link is refused.
- **Roles.** Admin: the role `ADMIN_ROLE_ID` or the Administrator permission of Discord, so only with Discord. R4 and
  R5: the alliance roles; for a person without Discord, the roles the sync would give (`src/core/actor.ts`). The staff
  panel is for Admins and for R4 and R5; an R4 or R5 without Discord reaches it from the portal. The panel and the
  portal rebuild the person on every request: with Discord they must still be on the server.
- **Closed portal.** With `PORTAL_OPEN=false` only the Admins get in; registration and personal links answer that the
  portal is closed.
- **Delete my data.** `/unregister`, Delete my data under `/profile`, or Profile → Delete my data in the portal run the
  eraser of every module (`src/core/userData.ts`), then delete the registration, then run the erasers once more for what
  a request on its way may have written. If an eraser fails, the registration stays and the failure is in the audit log.

## Sessions

- Sessions are rows of `web_sessions` (`src/core/web/sessions.ts`): a token of 32 random bytes in the cookie, its
  SHA-256 in the database, at most 10 sessions per person in each area (the oldest go). Staff panel: 7 days without use,
  30 days at most. Portal: 90 days without use. A request extends a session only when it was last seen more than 5
  minutes before.
- Cookies (`src/core/web/cookies.ts`): `__Host-admin` and `__Host-portal` for the sessions, `__Host-admin_oauth` and
  `__Host-portal_oauth` for a Discord sign-in in progress. All `HttpOnly`, `Secure`, `SameSite=Lax`, `Path=/`.
- Every request checks the person again; a person who no longer qualifies loses the session and gets `401 signed_out`.
- **Sign-in with Discord** (`src/modules/admin/auth/discordLogin.ts`, used by both areas). OAuth2 authorization code
  with the scope `identify` and `prompt=none`. The `state` (32 random bytes, 10 minutes) lives in a cookie signed with
  HMAC-SHA256, checked in constant time; the key is derived with HKDF-SHA256 from `DISCORD_CLIENT_SECRET` and
  `admin oauth-state` or `portal oauth-state`. The access token is revoked right after reading the user ID: the bot
  keeps only the ID. A Discord user who is not on the server never gets an identity from a sign-in.
- **Signing out.** Sign out ends the session of the browser. "Sign out everywhere" in the panel ends every panel session
  of the person, the ones opened with Discord and the ones opened from the portal. "Sign out other devices" in the
  portal ends the other portal sessions and every panel session opened from the portal.
- **From the portal to the panel.** A member of the staff opens the panel from the portal with a code of 60 seconds,
  used once (`login_links` with the purpose `staff`), consumed by `GET /auth/portal/:code` on the listener of the panel.
  A browser that already has a live panel session of the same person keeps it.
- **Platform identities** (`src/core/web/platformToken.ts`; section "Platform mode" of docs/install.md). When
  `PLATFORM_PUBLIC_KEY` and `PLATFORM_URL` are set, a platform signs who signed in: an EdDSA JWT (Ed25519, 60 seconds
  at most) whose `aud` is the exact address of the area and whose `sub` is the Discord user ID. `Config.platform` is
  the one place that decides the mode; it holds one public key, or two during a rotation (a token signed by either
  passes). The panel reads the token from the header `Frostpact-Identity` on every request and decides each time
  whether the person is staff, so it keeps no session and sets no cookie: the proxy of the platform removes every
  cookie, and the identity must come from the platform on every request, not from a state kept here. A subject it
  refuses (outside the server, not staff) stays refused for 30 seconds in memory, so a good token of a stranger does
  not cost a call to Discord on every request. Only the API of the panel is guarded (`401 signed_out`); its pages are
  served without the header. The portal starts the sign-in itself (`/auth/platform/login`): a signed cookie with a
  random nonce ties the code the platform sends back to `/auth/platform/callback` to the browser that started it
  (against login CSRF); it accepts each `jti` once and then opens its usual session. The streams check the person
  again and close with `signed_out`. Without the two variables none of this is mounted.

## The chat bridge

The `bridge` module (`src/modules/bridge/`) links Discord channels to the chat of the portal, both ways.

- **Linking a channel.** An Admin links a text, announcement, forum or media channel in which the bot has View Channel, Manage
  Webhooks and Read Message History. The bot creates one webhook per channel, named `{brand} Portal` after `BRAND_NAME`
  (`webhookName`, `src/modules/bridge/strings.ts`), and loads the last 100 messages. With `portal` and `tickets` on, the
  channel of every open ticket links itself; the thread of a suggestion is linked when its page is opened and uses the
  webhook of the forum.
- **Forums.** A forum or a media channel is linked with its posts. The row of the forum keeps the webhook its posts
  share; each post is a place of its own (`portal_channels` with `kind = 'forum'` and the forum as parent), with its
  title, state and tags in `forum_posts` (`src/modules/bridge/forumPosts.ts`). The panel answers at once and the posts
  load in the background, the newest first: an active post gets its last 100 messages and the bot joins it, an archived
  one keeps its first message until its page is opened or it comes back. The events of the threads (`ThreadCreate`,
  `ThreadUpdate`, `ChannelUpdate`) keep them current, and `ForumSync` (`src/modules/bridge/forumSync.ts`) reads every
  forum again: completely at the start, the active posts and those archived since the last reading every 10 minutes
  (job `bridge.sync_forums`); each reading of a forum joins the active posts the bot is not in. A post leaves the
  portal only when Discord says it is gone. The Chat shows a forum as one entry with the sums of its posts; writing in
  a post needs Send Messages in Threads, a locked post is read-only, and a closed post is opened before a message from
  the portal goes. The forum of #suggestions keeps its own page.
- **Writing in forums.** `ForumPosting` writes the posts of the linked forums: a new post goes with the webhook of the
  forum (`thread_name`, `applied_tags`), is linked at once, with the person who wrote it in the portal as its author, and its first message
  becomes a message of the portal (`BridgeOutbox.adopt`); the rest of a long text goes through the outbox, in order.
  If the answer of Discord to a new post is lost, the post is looked for before the portal says it was not made.
  Changes and deletes go to Discord first; the portal applies what Discord says afterwards (`getPost`, then
  `ForumSync.updated`, the same code the Discord events use). `portal_follows` keeps who follows a post or a forum; `FollowPushes`
  pushes the new messages and posts.
- **Webhook tokens** are stored encrypted with AES-256-GCM (a random 12-byte IV, the channel as associated data:
  `src/core/secretBox.ts`, `src/modules/bridge/vault.ts`). The key is derived with HKDF from `DISCORD_CLIENT_SECRET` and
  `bridge-webhook`: with a new secret the old tokens no longer open, and the bot creates the webhook again once.
- **From the portal to Discord** (`src/modules/bridge/outbox.ts`). A message is saved as `sending`, then goes into an
  in-memory queue per channel, in order (`src/modules/bridge/queue.ts`); it is not a job of the scheduler. It is sent
  through the webhook with the name of the author followed by ` · portal` (at most 80 characters). Three attempts, 2 and
  8 seconds apart; then it is `failed`, with Retry and Delete for its author. After an error that may have hidden a
  delivery, the bot looks for the message on Discord before sending it again. Messages still `sending` at start become
  `failed`.
- **From Discord to the portal** (`src/modules/bridge/inbox.ts`, `discordEvents.ts`). The gateway events of messages
  (create, update, delete, bulk delete), of reactions and of deleted channels and threads, only for linked channels of
  the server. At start the live events wait while the bot reads, for each channel, the messages written after the last
  one it saw, the newest 500 at most; a channel with more gets a note in `#bot-log`, and the oldest are missed. A queue
  per channel keeps the order.
- **Edits, deletes, replies.** Edits go through the webhook; deletes through the webhook or, when it cannot, the bot.
  Reactions from Discord arrive as counts; the portal cannot add reactions. A webhook makes no real replies: a reply
  from the portal starts with a quoted line and a link to the original. A message from the portal is at most 2000
  characters, a reply 1700 (the quoted line takes the rest). Forwarded messages are marked.
- **Mentions.** Discord users are mentioned as Discord mentions; a person of the portal as a plain `@nickname`. Roles
  are never mentioned; `@everyone` and `@here` only for who has Mention Everyone; at most 100 users per message.
- **Images from the portal** (`src/modules/bridge/uploads.ts`). JPEG, PNG, WebP or GIF, recognised from their bytes, up
  to 8 MB, at most 4 per message; the metadata is removed. An image is kept for an hour or until its message is on
  Discord.
- **Media from Discord** (`src/modules/bridge/media.ts`). The portal shows attachments and emojis through the bot, for
  phones that cannot reach the Discord CDN: only from `cdn.discordapp.com` and `media.discordapp.net`, up to 25 MB, for
  people who see the channel. Files are cached under `PORTAL_MEDIA_DIR/cache` (default `/var/cache/frostpact-media`) up
  to `PORTAL_MEDIA_CACHE_MB`; after every new file and every hour, the least used go until the cache is at 90% of the
  cap. The database keeps only the names of the files, relative to the folder. Folders `0700`, files `0600`; the module
  refuses to start when it cannot write there. Only the four image types are shown; any other file is served as a
  download.
- **Who sees what** (`src/modules/bridge/access.ts`, `src/core/discordPermissions.ts`). The portal applies the
  permission rules of Discord to the roles of the person: viewing needs View Channel and Read Message History, writing
  also Send Messages (Send Messages in Threads in a thread), images also Attach Files. A person without Discord is never
  an Administrator. Only approved members use the chat; writing also respects the silences of the portal and the
  timeouts of Discord.
- **Live updates.** An in-process bus (`src/core/live.ts`) tells the open browsers what changed, through server-sent
  events (`src/core/web/sse.ts`); no content travels on the bus. The panel receives only which data to load again; the
  portal also receives the chat events of the channels the person sees, the changes of the forums they see (`forum`), and on reconnection up to 200 missed messages
  (`Last-Event-ID`).

## Name and icons of an installation

- **`BRAND_NAME`** (default `Frostpact`, at most 40 characters, no control characters, never "discord" or "clyde", which
  Discord refuses in the name of a webhook) is read at start. The server writes it into the entry pages of `web/dist` at
  every answer (`brandPage`, `src/core/web/brand.ts`): the `<title>` (`{brand} Admin`, `{brand} Portal`) and
  `<meta name="brand">`, both escaped, which the web apps read before their first render
  (`web/src/shared/lib/brand.ts`). The portal serves its manifest from a route (`/portal/manifest.webmanifest`,
  `src/modules/portal/manifest.ts`): `{brand} Portal`, and the name alone under the icon of the home screen. The same
  name is in the calendar of the portal and in the webhooks of the chat.
- **Icons.** An installation can replace four icons by putting files in `config/brand/` under `CONFIG_DIR`
  (`src/core/web/brandIcons.ts`): `favicon.svg`, `icon-192.png`, `icon-512.png`, `icon-maskable-512.png`. Only these
  names are served, before the files of the build, read at every request (no restart). A missing file falls back to the
  icon of the build; a folder in its place, a file over 1 MB or an unreadable one also falls back, with one warning in
  the log (`readBrandIcon`). The avatar of the chat webhooks is `icon-192.png` of the folder, else the one of the build
  (`webhookAvatar`, `src/modules/bridge/services.ts`); it is read when a webhook is created, so a new icon reaches only
  the webhooks created after it.
- **Service worker.** `web/public/portal/sw.js` caches the shell of the portal and the hashed assets, never the API, in
  the cache `portal-v3`; the portal registers it with the name of the installation for its notifications.

## Security

- **CSRF.** Every `POST`, `PUT`, `PATCH` and `DELETE` of the API and of Sign out needs the header `X-Admin: 1` (panel)
  or `X-Portal: 1` (portal) and an `Origin` equal to the public origin; a request without `Origin` is refused
  (`csrfGuard`, `src/core/web/security.ts`). Bodies are JSON only, up to 64 KB in the panel and 16 KB in the portal
  (64 KB for a new forum post and for the notes of the writing help); the upload of an image is the one form, with its
  own limit.
- **Content Security Policy.** Panel: `default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:;
  font-src 'self'; connect-src 'self'; manifest-src 'self'; worker-src 'none'; object-src 'none'; base-uri 'self';
  form-action 'self'; frame-ancestors 'none'`. The portal adds `blob:` to `img-src` (previews of images about to be
  sent) and allows `worker-src 'self'` for its service worker.
- **Other headers.** `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, `X-Content-Type-Options: nosniff`,
  `Strict-Transport-Security: max-age=31536000`, `Cross-Origin-Opener-Policy` and `Cross-Origin-Resource-Policy`
  `same-origin`, a `Permissions-Policy` that turns off camera, microphone and geolocation. The API and the sign-in
  answer `Cache-Control: no-store`; the HTML `no-cache, no-transform`; the hashed assets under `/assets/` are immutable
  for a year.
- **Rate limits** (in memory, per process; the main ones):

  | What | Limit |
  | --- | --- |
  | Changes per session, panel and portal | 60 a minute |
  | Single attendance marks per session, panel | 300 a minute |
  | Sign-ins per visitor, panel and portal | 20 a minute |
  | Personal links per visitor | 20 a minute |
  | Registration from the portal: look-ups and requests per visitor | 5 an hour each |
  | Chat messages per person | 5 every 10 seconds |
  | Image uploads per person | 20 an hour |
  | People search per session, panel and portal | 30 a minute |
  | Calendar file per visitor | 30 a minute |
  | Emojis from Discord per session | 120 a minute |
  | Live streams | 3 per session, 100 per area, 10 opened a minute per session |
  | Pushes sent at the same time | 8 |

  The address of a visitor is the header `CF-Connecting-IP` (`clientIp`, `src/core/web/security.ts`): the Cloudflare
  Tunnel or a reverse proxy must set it, and the ports must not be reachable directly
  ([install.md](install.md#7-bringing-the-traffic-in)). Without the header every visitor shares one counter.
- **Validation.** zod checks the configuration and the bodies, queries and parameters of the API routes.
- **Guards toward Discord.** The bot never asks for Administrator and reports at start the permissions it lacks.
  `/setup` stops on roles above the role of the bot and on permissions the bot cannot give. The sync of roles adds and
  removes only the roles the bot manages; the channels of the template are protected from the channel tools. A uuid of
  the portal can never reach Discord as a user, a mention, a role, a webhook name or a file name
  (`src/core/gateway/userIds.ts`, checked by the gateway before every call). Notes in `#bot-log` never mention anyone.
- **Logs** (`src/core/logger.ts`). The logger removes the request bodies of discord.js errors, the tokens in webhook and
  interaction URLs, the parameters of failed queries and the values quoted by database errors. A web request is logged
  as its method, route, status and time, never its query string, headers, cookies or body; the webhook listener never
  logs bodies, query strings or headers; the sign-in never logs the code, the state or the token.
- **Pushes** (`src/modules/portal/push/`). Web Push with VAPID; the payload is encrypted for the browser; the bot posts
  only to the push services of Google, Mozilla, Apple and Microsoft. A subscription belongs to a session and goes with
  it.
- **Calendar.** `/cal/<token>.ics` with a token of 32 random bytes, stored as SHA-256; Reset makes a new one and the old
  one stops at once; any unknown token gets `404`, and the token is never logged.
- **Ko-fi.** The verification token is compared in constant time; a wrong one gets `401`; bodies are capped at 16 KB and
  never logged.
- **Monitor listener.** `MONITOR_PORT` serves `GET /healthz` and `GET /metrics` without authentication, on every
  interface of the container: the compose file does not publish it, and no tunnel or proxy may route it. Its answers
  hold no personal data and no name of the server; like the webhook listener it logs no body, query or header.
- **Secrets.** `DISCORD_CLIENT_SECRET` is the root of the derived keys: the sign-in state of each area, the webhook
  tokens and the tokens of the people search of the portal. The database keeps the SHA-256 of the tokens it hands out
  (sessions, personal links, calendar addresses), never the tokens.

## Limits

- One Discord server per installation (`GUILD_ID`): the commands are registered there, the listeners of members,
  messages and reactions skip the events of other servers, and the bot leaves any other server it is added to (at once, or at the next start if it was added while it was disconnected from Discord).
- The portal speaks English, German, French, Spanish, Brazilian Portuguese, Italian, Russian, Turkish and Simplified Chinese; the panel and the texts on Discord are in English.
- Sizes: images from the portal 8 MB, Discord media 25 MB, a chat message 2000 characters (a reply 1700), JSON bodies
  16 KB (portal; 64 KB for a new forum post and for the notes of the writing help) and 64 KB (panel), Ko-fi bodies
  16 KB.
- Times: 30 seconds per database statement (the migrations have no limit), 5 minutes before a stuck job of the chat
  stops holding its channel, 10 minutes to catch up one channel, 30 seconds to receive a request on the listeners of the
  panel and the portal (10 seconds on the webhook listener).
- Edits and deletes made on Discord while the bot is off are not recovered: the catch-up reads new messages only.
- The rate limits, the queues of the chat and the live bus live in memory: one process per installation.
- External services: Whiteout Stats (`members`), Anthropic (`translate`, `writing`), Ko-fi (`donations`), the public list of gift
  codes and, with a key, the gift code service of the game (`giftcodes`), the push services of the browsers (`portal`),
  the Discord CDN (`bridge`). What leaves the server is listed in [PRIVACY.md](../PRIVACY.md).

## Checks of the public tree

The repository is public, so the CI checks that it names no installation and holds no secret, besides the tests.

- **`scripts/check-neutral.sh [folder]`** reads the tracked files of a git work tree (or every file of a plain folder)
  and fails when a file names the installation the project comes from, its servers or its people, or refers to internal
  documents. It prints one `[rule] path:line:text` per finding and exits 1 with findings, 2 when it cannot read the
  tree. The rules and their few exceptions, each with its reason, are in the script.
- **`scripts/check-licenses.ts`** reads `pnpm licenses list --prod --json` for the bot and for `web/` and fails when a
  production dependency, direct or not, has a licence that a work under AGPL-3.0-only cannot include
  (`ALLOWED_LICENSES`). In an SPDX expression one allowed side of an `OR` is enough and every side of an `AND` must be
  allowed; anything else is left to a person.
- **`.gitleaks.toml`** extends the default rules of gitleaks with an allowlist of the exact fake values of the tests,
  the ones written to look like secrets to prove that logs and errors never carry one.
- **CI** (`.github/workflows/ci.yml`):

  | Job | When | What it runs |
  | --- | --- | --- |
  | `neutral` | pushes to `main`, version tags, pull requests | `scripts/check-neutral.sh`, then gitleaks on every commit (a pinned version checked by SHA-256) |
  | `check` | pushes to `main`, version tags, pull requests | lint, types and format of the bot, unit tests, integration tests on PostgreSQL 18; types, lint, tests, build and size of `web/`; `scripts/check-licenses.ts` |
  | `e2e` | pushes to `main`, version tags, pull requests | the Playwright stories on Chromium against the built web apps |
  | `compat` | pushes to `main`, version tags, pull requests | against the release before this commit: `scripts/check-migrations.ts`, then `scripts/check-rollback.sh` (CONTRIBUTING.md, "Migrations") |
  | `image-check` | pull requests | builds the image without pushing it |
  | `image` | `main` and the tags `vX.Y.Z` on `main`, after the four checks | builds and pushes `ghcr.io/frostpact/frostpact` with the commit, and `latest` or the version, then signs it with cosign, keyless (README.md, "Verifying the image") |

  The token of every job can only read, except `image` (packages, and the identity token that signs); the actions are
  pinned to a commit, and the checkouts keep no credentials.
