# Changelog

All notable changes to Frostpact are listed here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the versions follow
[Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added

- The members' portal in German, French, Spanish, Brazilian Portuguese and Italian, picked from the language of the
  phone or in the profile. Migration `0020` widens the checks of the language columns: back up the database first.

### Changed

- The portal loads the texts of a language other than English only when it needs them: a smaller first page.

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
