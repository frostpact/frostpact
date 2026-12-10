<p align="center"><img src="docs/images/logo.svg" width="96" alt="Frostpact logo"></p>

# Frostpact

Frostpact is a Discord bot with a web panel for the staff and a web portal for the members of alliances in the mobile
game Whiteout Survival. One installation runs one Discord server with one or more alliances in it: a main alliance, its
sister alliances and an academy.

| Staff panel                                                        | Members' portal                                                       |
| ------------------------------------------------------------------ | --------------------------------------------------------------------- |
| ![The overview of the staff panel](docs/images/panel-overview.png) | ![The events of the portal on a phone](docs/images/portal-events.png) |
| ![The members in the staff panel](docs/images/panel-members.png)   | ![The chat of the portal on a phone](docs/images/portal-chat.png)     |

## What it does

- **Server structure.** Roles, categories, channels and button panels come from a YAML template (`/setup preview`,
  `/setup apply`); every alliance gets its roles and its category with `/alliance add`.
- **Members.** Players register with their in-game Player ID and the R4 and R5 approve them. The bot keeps roles and
  nicknames in line with the game data and handles farm accounts. Members can delete their data.
- **Events.** Alliance and state events from presets, with announcements, reminders, answers and attendance.
- **Tickets and suggestions.** Private tickets with transcripts, and a forum of suggestions with votes.
- **Gift codes.** New codes are announced; automatic redemption is opt-in (see "Gift codes" below).
- **Translation.** Messages translated on request, with a flag reaction or from the message menu, within a monthly
  budget; the Admins pick the model in the panel and see what it costs.
- **Writing help.** A forum post drafted from notes and screenshots of the game, in the portal and with `/draft`: the
  assistant asks what is missing and never posts.
- **Donations.** Ko-fi donations announced on the server, with a monthly goal.
- **Staff panel.** A web app for the R4, the R5 and the Admins: members and requests, diplomats, events and attendance,
  gift codes, donations, alliances, the channels and forums of the portal chat, the settings and the usage of the AI,
  activity.
- **Members' portal.** A web app members can install on their phone, in English, German, French, Spanish, Brazilian Portuguese, Italian, Russian, Turkish and Simplified Chinese:
  sign-in with Discord or with a personal link (no Discord account needed), events with a calendar link, push
  notifications, tickets, suggestions, gift codes (with `GIFTCODE_SIGN_KEY`), donations, and a chat linked both ways to Discord channels
  and forums, where members read, write and follow forum posts.

Every part is a module that you turn on with `ENABLED_MODULES`: see [docs/install.md](docs/install.md#modules).

## Requirements

- A Linux host with Docker Engine and the Compose plugin. The image is `ghcr.io/frostpact/frostpact`.
- PostgreSQL 18, which the compose file runs for you.
- A Discord application and a Discord server where you have the Administrator permission.
- For the panel, the portal and Ko-fi: public HTTPS addresses, through the Cloudflare Tunnel or your own reverse proxy.
- To develop: Node 26 and pnpm 9 ([CONTRIBUTING.md](CONTRIBUTING.md)).

## Quick start

```sh
mkdir -p /opt/frostpact/config /opt/frostpact/backups && cd /opt/frostpact
chmod 700 /opt/frostpact/backups
base=https://raw.githubusercontent.com/frostpact/frostpact/main
curl -fsSLO "$base/deploy/docker-compose.prod.yml"
curl -fsSL -o .env.production "$base/deploy/.env.production.example"
for f in server-template.yaml event-presets.yaml translate.yaml; do curl -fsSL -o "config/$f" "$base/config/$f"; done
chmod 600 .env.production
```

Edit `.env.production`: at least `POSTGRES_PASSWORD`, `DISCORD_TOKEN`, `GUILD_ID`, `ADMIN_ROLE_ID`,
`WHITEOUTSTATS_API_KEY`, and `ANTHROPIC_API_KEY` unless you remove `translate` from `ENABLED_MODULES`. Then:

```sh
docker compose -f docker-compose.prod.yml --env-file .env.production up -d
docker compose -f docker-compose.prod.yml --env-file .env.production logs -f bot
```

When the log says `bot ready`, run `/setup preview` and `/setup apply` on Discord, then `/alliance add` for each alliance.
The whole path, from the Discord application to the portal, is in [docs/install.md](docs/install.md).

## Verifying the image

The CI signs every image it publishes with [cosign](https://docs.sigstore.dev/cosign/), without a key: Sigstore
certifies that the signature comes from the workflow `.github/workflows/ci.yml` of this repository, on `main` or on a
version tag, and its public log records it. With cosign 3 or later:

```sh
cosign verify ghcr.io/frostpact/frostpact:latest \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com \
  --certificate-github-workflow-repository frostpact/frostpact \
  --certificate-github-workflow-trigger push \
  --certificate-identity-regexp '^https://github\.com/frostpact/frostpact/\.github/workflows/ci\.yml@refs/(heads/main|tags/v[0-9]+\.[0-9]+\.[0-9]+)$'
```

The command fails for an image that this CI did not build and sign. The two extra flags pin the repository and the
event, so a workflow of another repository that calls this one cannot pass for it. A deployment verifies the tag it
uses, the one in `IMAGE`: `:latest` by default. The images of 0.3.0 and before, and the builds of `main` before signing
started, have no signature.

## Documentation

- [docs/install.md](docs/install.md): the Discord application, the server, every variable, the services, the backups.
- [docs/configuration.md](docs/configuration.md): the server template, the event presets, the translation settings.
- [docs/architecture.md](docs/architecture.md): modules, identities, the chat bridge, sessions, security, limits.
- [deploy/README.md](deploy/README.md): everyday commands with Docker Compose.
- [CONTRIBUTING.md](CONTRIBUTING.md), [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md), [SECURITY.md](SECURITY.md),
  [PRIVACY.md](PRIVACY.md), [ACCESSIBILITY.md](ACCESSIBILITY.md), [CHANGELOG.md](CHANGELOG.md).

## Gift codes

The `giftcodes` module announces new gift codes in `#gift-codes` as soon as the public list of
[whiteoutsurvival.dev](https://whiteoutsurvival.dev) shows them. It can also redeem them for every registered account
that has gift codes turned on.

Automatic redemption talks to the gift code service of the game through an API that is not public. Frostpact is not
affiliated with, endorsed or approved by Century Games, and it does not ship the signing key that service expects:
redemption stays off unless you provide your own key in `GIFTCODE_SIGN_KEY`. If you turn it on, you are responsible for
using it in line with the terms of the game. Without the key the module only announces the codes, and the Turn on
button, `/account giftcodes` and the panel say that automatic redemption is not set up on your installation. What
happens to the codes gathered before a key is added is in [docs/install.md](docs/install.md#gift-codes-giftcodes).

## Services it talks to

| Service                           | When                                 | What you need                                                                     |
| --------------------------------- | ------------------------------------ | --------------------------------------------------------------------------------- |
| Discord                           | always                               | A bot application ([docs/install.md](docs/install.md#2-the-discord-application)). |
| Whiteout Stats API                | `members`                            | Your own API key; the bot stays inside its rate limits.                           |
| Anthropic API                     | `translate`, `writing`               | Your own API key and a spending budget.                                           |
| Ko-fi                             | `donations`                          | The verification token of your Ko-fi page.                                        |
| whiteoutsurvival.dev              | `giftcodes`                          | Nothing: the bot reads the public list of gift codes.                             |
| The gift code service of the game | `giftcodes` with `GIFTCODE_SIGN_KEY` | Your own signing key (see "Gift codes").                                          |
| Push services of the browsers     | `portal` with VAPID keys             | A key pair made by the bot.                                                       |
| Cloudflare                        | optional tunnel                      | A Cloudflare account.                                                             |

What leaves your server, and how members delete their data, is in [PRIVACY.md](PRIVACY.md).

## Support the project

Frostpact is free and developed in the open. If it is useful to your alliance, you can support its development on
[Ko-fi](https://ko-fi.com/frostpact), or from the "Support Frostpact" entry in the staff panel. The donations of your
own alliance's members are a different thing: they go through the `donations` module, with the Ko-fi of each alliance.

## Credits

The list of gift codes comes from [whiteoutsurvival.dev](https://whiteoutsurvival.dev), credited as its API asks. Player data comes
from the [Whiteout Stats](https://api.whiteoutstats.com) API. The
fonts Lilita One, Inter and Manrope are under the SIL Open Font License 1.1. Details in [NOTICE](NOTICE).

## Not affiliated

Frostpact is an independent project. It is not affiliated with, endorsed, sponsored or approved by Century Games.
Whiteout Survival is a trademark of its owner, named here only to say which game the project works with.

## License

Copyright (C) 2026 Alessandro Vettor and Frostpact contributors

Frostpact is free software: you can redistribute it and modify it under the terms of the GNU Affero General Public
License, version 3 only (`AGPL-3.0-only`), in [LICENSE](LICENSE). If you run a modified version for other people over a
network, the license asks you to offer them its source code.

Additional terms under section 7(b) apply, as written in [NOTICE](NOTICE): every copy and every modified version of this
program that offers a user interface must keep the notice "Powered by Frostpact", with its link to
<https://frostpact.com>, where the staff panel and the members' portal show it today, or in an equally visible place.
