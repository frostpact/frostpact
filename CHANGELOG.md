# Changelog

All notable changes to Frostpact are listed here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the versions follow
[Semantic Versioning](https://semver.org/).

## [Unreleased]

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

### Changed

- The portal loads the texts of a language other than English only when it needs them: a smaller first page.
- Translations on Claude Sonnet 5.5 or Opus 5.5 ask Anthropic for its fallback model when the model refuses.
- Portal channels lists the forum of the suggestions, switched off: its own page shows it in the portal.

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

[Unreleased]: https://github.com/frostpact/frostpact/compare/v0.1.0...HEAD
[0.1.0]: https://github.com/frostpact/frostpact/releases/tag/v0.1.0
