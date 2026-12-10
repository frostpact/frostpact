# Changelog

All notable changes to Frostpact are listed here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the versions follow
[Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.6.0] - 2026-12-10

### Added

- Credits for the writing help in platform mode: with `PLATFORM_TOKEN` set, a draft costs 1 credit (2 with a screenshot),
  charged only when the draft is saved. The installation sends its spends (id, action, credits, time; nothing personal)
  to the platform every minute and takes its balance back; with the platform down it keeps spending the local balance.
  The metrics `frostpact_credits_balance` and `frostpact_credits_unsent`, and the balance in Settings → AI. Translations
  stay free. Without `PLATFORM_TOKEN` nothing changes.

## [0.5.0] - 2026-12-10

### Added

- The staff panel can live under a path of its address (`ADMIN_PUBLIC_URL=https://example.org/panel`), behind a proxy
  that passes the path on. Without a path nothing changes.
- Platform mode: with `PLATFORM_PUBLIC_KEY` and `PLATFORM_URL` set, a platform that hosts the installation signs who
  signed in with a short EdDSA token. The panel reads it from the header `Frostpact-Identity` on every request, with no
  session and no cookie; the portal starts the sign-in at `/auth/platform/login`, which gives the browser a nonce, and
  accepts the token once, on `/auth/platform/callback`, only from the browser that holds that nonce.
  `PLATFORM_PUBLIC_KEY` takes a second key, separated by a comma, while the platform rotates its key. Without the two
  variables nothing changes. See "Platform mode" in docs/install.md.

### Changed

- The Content-Security-Policy of the panel and the portal allows a `<base>` of the same origin (`base-uri 'self'`): the
  entry pages now carry one, written by the server. A proxy that adds its own Content-Security-Policy with
  `base-uri 'none'` now breaks the panel and the portal, also at the root (the build uses relative paths and the
  `<base>`).

## [0.4.0] - 2026-12-10

### Added

- `frostpact_discord_cache_entries{cache}` on `/metrics`: what discord.js keeps in memory (`guilds`, `channels`,
  `threads`, `members`, `users`, `messages`).
- `scripts/discord-cache-memory.ts` measures the memory of those caches for a server of a given size.
- The CI checks that the latest release still works on the database of a new version: the new migrations only add
  (`scripts/check-migrations.ts`), and the end-to-end stories of that release pass on the new schema
  (`scripts/check-rollback.sh`). The rule is in CONTRIBUTING.md, "Migrations"; deploy/README.md says how to go back to
  the release before.
- The images that the CI publishes are signed with cosign, without a key: README.md, "Verifying the image", has the
  command that checks them.

### Changed

- The bot keeps no Discord message in memory. discord.js kept the last 200 messages of every channel and thread, so a
  busy server made the bot grow, by about 30 MB for 80 busy channels. Every handler reads a message from its event or
  fetches it from Discord, as it already did for older messages. The users who are not members of the server leave
  the memory every hour. Members, channels and roles are all kept, as before.

## [0.3.0] - 2026-12-09

Before you update: (a) if `HTTP_PORT`, or `ADMIN_PORT` or `PORTAL_PORT` with its module on, is `8083`: with the new
compose file, set `MONITOR_PORT` to a free port in `.env.production` before updating, or the bot refuses to start
(the file always passes `MONITOR_PORT`, so the value counts as set); with the old compose file, or without Docker and
with `MONITOR_PORT` unset, the bot starts but the monitor listener stays off, with a warning in the log, until you set
`MONITOR_PORT`. (b) Without Docker, the new listener listens on all interfaces on `MONITOR_PORT` (`8083` by default):
keep that port free and closed in the firewall.
(c) The first start after the update leaves every server other than `GUILD_ID`, and leaving cannot be undone: the
bot's role and its channel permissions in those servers are lost. Each installation needs a Discord application of
its own.

### Added

- `GET /healthz` and `GET /metrics` on a listener of their own, on the new variable `MONITOR_PORT` (default `8083`; off when that
  default is taken by another listener and the variable is unset), for the compose network only: the compose file does
  not publish it. `/healthz` answers `200` once the start is over, the bot is connected to Discord and the database
  answers, and `503` with the parts that fail otherwise (`{"status":"stale"}` when the last health check is more than
  90 seconds old). `/metrics` gives the metrics of the process and of the bot in the Prometheus text format, without personal data or the name of
  the server; the list is in [docs/install.md](docs/install.md#health-check-and-metrics).
- The bot leaves every server other than `GUILD_ID`: at the start every other server it is in (the first start after
  the update included), then any server it is added to: at once, or at the next start if it was added while the bot was disconnected from
  Discord. Each one is logged with its ID and announced in `#bot-log`. Each installation needs a Discord application of its own.

### Changed

- The health check of the bot in `deploy/docker-compose.prod.yml` calls `/healthz` instead of reading `/tmp/heartbeat`.
  Take the new file when you update ([deploy/README.md](deploy/README.md#updates)); the old one keeps working.

### Deprecated

- `/tmp/heartbeat`. The bot still touches it every 30 seconds while it is healthy, for the compose files of earlier
  releases; a later release removes it. A health check of your own should call `/healthz`.

## [0.2.1] - 2026-12-07

Fixes to the forums in the portal and to the writing help. No migration and no new variable: pull the new image
(`latest`, or `0.2.1` to stay on this release) and recreate the bot, or let watchtower do it.

### Changed

- The questions and changes of the writing help are cut at 300 characters, so a reply of `/draft` fits a message of
  Discord.
- When the assistant is busy, over its hourly limit or not answering, `/draft` offers Try again with the form filled
  in, so the notes are not typed again.
- Update with AI marks the messages of the post that have images, since Save leaves the images where they are.

### Fixed

- A message sent from the portal to a closed forum post that moderators had locked meanwhile could reopen it: the lock is
  now read from Discord, not from a cached copy of the post.
- A new forum post of 10,000 characters in Chinese, Japanese or Korean was refused as too large.
- A forum post the bot could not join when it was linked stayed without new messages in the portal until it was archived
  and reopened: the bot now joins the active posts it is not in at each reading of the forums.
- When Discord's answer was lost after it made a post from the portal, the portal said "Try again" and a second try made
  a duplicate post: the portal now finds the post that was made.
- Two Saves of an AI update at the same time could add the new messages twice; now one runs at a time per post and the
  second finds the post changed.

## [0.2.0] - 2026-12-06

The forums of Discord in the portal, the writing help of forum posts, the settings and the usage of the AI in the staff
panel, and five more languages of the portal. Migrations `0020` to `0024` run when the bot starts: back up the database
before the update. The new variables (`TRANSLATE_MODEL`, `TRANSLATE_EFFORT` and the four `WRITING_` ones) are optional;
to set them, take the new `docker-compose.prod.yml` (see [deploy/README.md](deploy/README.md#updates)).

### Added

- The members' portal in German, French, Spanish, Brazilian Portuguese and Italian, picked from the language of the
  phone or in the profile. Migration `0020` widens the checks of the language columns: back up the database first.
- Settings → AI in the staff panel: the Admins choose the model of the translations (Claude Haiku 5.5, Sonnet 5.5 or
  Opus 5.5), its effort, the monthly budget and the hourly limit of each person. The environment gives the starting
  values, with the new variables `TRANSLATE_MODEL` and `TRANSLATE_EFFORT`; a value saved in the panel wins.
- AI usage in the staff panel: the spending of the month against the budget, the spending and the requests of the last
  30, 90 or 365 days in charts with their data, statistics by feature and model, the people who use the AI most, and the
  calls as CSV.
- A log of the requests to the AI (`ai_calls`), kept 13 months. Migration `0021` adds it and `ai_settings`, and keeps
  the spending of `ai_usage` per month and feature: back up the database first.
- The forums and the media channels of Discord in the portal. An Admin links them in Portal channels like a text
  channel, and their posts load in the background. Members find a forum in the Chat, read its posts as a list or a
  gallery, filter them by tag, search them and answer where Discord lets them, with unread counts, mentions and their
  pushes. Migration `0022` adds the table `forum_posts`: back up the database first, and unlink the forums before going
  back to an older version, which does not know them.
- Forums in the portal: write and moderate. Who may create a post on Discord (Send Messages in the forum) writes a new
  post from the portal: a title, tags, a text of up to 10,000 characters split into Discord messages at its
  paragraphs, up to 4 images and mentions; at most 10 new posts an hour per person; a draft stays in the browser. The author changes the title and the tags and closes
  or reopens the post; who has Manage Threads pins, locks, closes, edits and deletes any post, each action in Activity.
  The slow mode of Discord counts in the portal too. A post or a forum can be followed (a push for every message, or
  for every new post) and a post muted: muting a post or its forum wins over following, and pushes go only to people who can see the post.
  Migration `0023` (additive): `portal_follows`.
- Writing help for forum posts (module `writing`, optional, needs `ANTHROPIC_API_KEY`): from notes in any language and
  up to 5 screenshots of the game, the assistant drafts a post: title, tags, messages of Discord and questions about
  what is missing. It adds nothing that is not in the notes or the screenshots, and never posts. In the portal, Help me
  write on the New post page fills the form; Update with AI on a post shows the differences message by message and
  saves them on a post whose messages its author wrote in the portal, or gives them to copy. On Discord, `/draft` asks
  in a private form and answers privately, with Open in portal for a linked forum. Settings → AI sets its model,
  effort, budget and hourly limit (`WRITING_MODEL`, default `claude-sonnet-5-5`; `WRITING_EFFORT`, default `high`;
  `WRITING_MONTHLY_BUDGET_USD`, default 10; `WRITING_USER_LIMIT_PER_HOUR`, default 10); AI usage counts its requests.
  Drafts stay 24 hours. Migration `0024` (additive): `writing_drafts`.
- A link to the chat of the portal in the staff panel, in More and on Portal channels, when `portal` and `bridge` are
  on: the chat is only in the portal.
- An accessibility statement (`ACCESSIBILITY.md`, WCAG 2.2 level AA as the target) and a code of conduct
  (`CODE_OF_CONDUCT.md`, the Contributor Covenant 2.1).
- axe in the end-to-end stories of the CI: the pages of the panel and of the portal, in both themes, on a phone and on a
  desktop.

### Changed

- The portal loads the texts of a language other than English only when it needs them: a smaller first page.
- Translations on Claude Sonnet 5.5 or Opus 5.5 ask Anthropic for its fallback model when the model refuses.
- Portal channels lists the forum of the suggestions, switched off: its own page shows it in the portal.
- Sign out asks first for a member without Discord, who can come back only with a new personal link; Sign in says to
  ask the staff of the alliance for one.
- The panel and the portal follow the reduced motion setting of the system, and start from its light or dark theme
  until a theme is chosen.

### Fixed

- Accessibility of the panel and the portal: the contrast of the text colours in both themes (WCAG AA), names of the
  controls that contain their visible text, a focused control no longer hidden under the bars fixed over the page,
  links of the chat that say they open a new tab, and the descriptions of Discord images as their alt text in the chat.
- The GIF of a donation on Discord has a text alternative, and its embed shows the monthly goal in words.

## [0.1.0] - 2026-12-02

The first public release.

### Added

- A Discord bot with eleven modules, turned on with `ENABLED_MODULES`: `structure`, `members`, `events`, `tickets`,
  `suggestions`, `giftcodes`, `translate`, `donations`, `admin`, `portal` and `bridge`.
- The server template, the event presets and the translation settings as YAML files in `config/`.
- The staff panel for the R4, the R5 and the Admins.
- The members' portal, installable on phones, in English, Russian, Turkish and Simplified Chinese: sign-in through
  Discord or a personal link, push notifications, a calendar link and a chat linked to Discord.
- `BRAND_NAME`, the name of the installation in every text.
- Gift codes: announcements of new codes; automatic redemption only with a signing key of your own
  (`GIFTCODE_SIGN_KEY`).
- The Docker image `ghcr.io/frostpact/frostpact` and a Docker Compose setup in `deploy/`.
- Documentation: installation, configuration, architecture and privacy notes for operators.

[Unreleased]: https://github.com/frostpact/frostpact/compare/v0.6.0...HEAD
[0.6.0]: https://github.com/frostpact/frostpact/compare/v0.5.0...v0.6.0
[0.5.0]: https://github.com/frostpact/frostpact/compare/v0.4.0...v0.5.0
[0.4.0]: https://github.com/frostpact/frostpact/compare/v0.3.0...v0.4.0
[0.3.0]: https://github.com/frostpact/frostpact/compare/v0.2.1...v0.3.0
[0.2.1]: https://github.com/frostpact/frostpact/compare/v0.2.0...v0.2.1
[0.2.0]: https://github.com/frostpact/frostpact/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/frostpact/frostpact/releases/tag/v0.1.0
