# Installing Frostpact

This guide goes from nothing to a running installation: the Discord application, the server, the host, every variable,
the optional services and the backups. The short sheet of everyday commands is [deploy/README.md](../deploy/README.md),
the YAML files are described in [configuration.md](configuration.md), and how the parts work together is in
[architecture.md](architecture.md).

## 1. What you need

- A Discord server where you have the Administrator permission. One installation serves one server.
- A Linux host with Docker Engine and the Compose plugin.
- For the staff panel, the portal and Ko-fi: public HTTPS addresses, through the Cloudflare Tunnel or your own reverse
  proxy (section 7).
- The keys of the services of the modules you turn on: Whiteout Stats (`members`), Anthropic (`translate`, `writing`), Ko-fi
  (`donations`).

## 2. The Discord application

1. Open the Discord Developer Portal (<https://discord.com/developers/applications>) and create an application.
2. **Bot**: reset the token and keep it for `DISCORD_TOKEN`. Under Privileged Gateway Intents turn on:
   - **Server Members Intent**: always needed; without it the login fails.
   - **Message Content Intent**: needed by `bridge` (it asks for it at login, so the login fails without it), by the
     transcripts of `tickets` and by `translate`, which read the text of messages.

   Turning **Public Bot** off keeps the bot in your servers only. If it is added to a server other than `GUILD_ID`
   anyway, it leaves that server (at once, or at the next start if it was added while the bot was disconnected from Discord) and says so in `#bot-log`. Each installation needs a Discord application of
   its own: the bot leaves every server other than `GUILD_ID`, so two installations sharing an application would make
   it leave each other's servers.
3. **OAuth2** (for the modules `admin`, `portal` and `bridge`): reset the client secret and keep it for
   `DISCORD_CLIENT_SECRET`. Add one redirect for each public address:
   - `ADMIN_PUBLIC_URL` followed by `/auth/discord/callback`, for example `https://admin.example.org/auth/discord/callback`;
   - `PORTAL_PUBLIC_URL` followed by `/auth/discord/callback`, for example `https://portal.example.org/auth/discord/callback`.

   Sign-in asks Discord only for the `identify` scope, and the bot revokes the access token right after reading the
   user ID.
4. **Invite the bot.** From a clone of this repository, after `pnpm install`:

   ```sh
   node scripts/invite-url.ts <APPLICATION_ID>
   ```

   It prints the invitation link with the scopes `bot` and `applications.commands` and the permissions of
   `src/core/botPermissions.ts` (the integer `1495591808082`): View Channels, Send Messages, Send Messages in Threads,
   Create Public Threads, Create Private Threads, Manage Threads, Embed Links, Attach Files, Read Message History, Add
   Reactions, Use External Emojis, Mention @everyone, @here and All Roles, Manage Messages, Manage Roles, Manage
   Channels, Manage Nicknames, Manage Webhooks, Kick Members, Timeout Members, Connect, Speak. Never Administrator. Kick
   Members and Timeout Members are there only so that the bot can give them to the Moderator role. Open the link and add
   the bot to your server.

## 3. The Discord server

- **IDs.** Turn on Developer Mode (User Settings → Advanced). Right-click the server → Copy Server ID: that is
  `GUILD_ID`.
- **The Admin role.** Create a role for the Admins of the bot (or pick an existing one) and copy its ID: that is
  `ADMIN_ROLE_ID`. An Admin is a member with this role or with the Administrator permission of Discord. Admins run
  `/setup` and `/alliance`, manage the alliances and the linked channels, and are the only ones who can use the portal
  while it is closed.
- **Community.** The forum of suggestions needs the Community feature (Server Settings → Enable Community). Without it,
  `/setup preview` says so and `/setup apply` creates everything else.
- **The role of the bot.** The bot can only manage roles below its own. After the first `/setup apply`, keep the role of
  the bot above Guest, Diplomat, Moderator and the roles of the alliances; `/setup preview` names any role that is above
  it.

## 4. The host

Pick a folder, for example `/opt/frostpact`, and put the files of the release in it:

```sh
mkdir -p /opt/frostpact/config /opt/frostpact/backups
chmod 700 /opt/frostpact/backups
cd /opt/frostpact
base=https://raw.githubusercontent.com/frostpact/frostpact/main
curl -fsSLO "$base/deploy/docker-compose.prod.yml"
curl -fsSL -o .env.production "$base/deploy/.env.production.example"
for f in server-template.yaml event-presets.yaml translate.yaml; do curl -fsSL -o "config/$f" "$base/config/$f"; done
chmod 600 .env.production
```

The bot runs as the user `node` (uid 1000) inside the container: the files of `config/` must be readable by it.

To use your own icons, put them in `config/brand/` (optional; see [Icons](configuration.md#icons)).

## 5. Configuration

Edit `.env.production` on the host with a text editor. Never paste a secret into a chat, a ticket or a log. The bot checks
every variable when it starts: a wrong value stops it with `Invalid configuration: NAME: rule` in its log, and Docker
starts it again until you fix the value.

### Variables of the compose file

| Variable            | Default                              | What it does                                                                                 |
| ------------------- | ------------------------------------ | -------------------------------------------------------------------------------------------- |
| `COMPOSE_PROFILES`  | empty                                | Optional services: `tunnel`, `autoupdate`, comma-separated.                                  |
| `IMAGE`             | `ghcr.io/frostpact/frostpact:latest` | The image of the bot.                                                                        |
| `TZ`                | `UTC`                                | Time zone of the names of the backups and of the logs of watchtower.                         |
| `POSTGRES_USER`     | `frostpact` in the example           | User of the database.                                                                        |
| `POSTGRES_PASSWORD` | none: required                       | Password of the database (secret). Use only letters and digits, for example `openssl rand -hex 32`: `$`, `#`, a space, `/`, `?`, `@` and `%` break `.env.production` or `DATABASE_URL`. PostgreSQL does not start without it.                     |
| `POSTGRES_DB`       | `frostpact` in the example           | Name of the database.                                                                        |
| `TUNNEL_TOKEN`      | empty                                | The token of the Cloudflare Tunnel (secret), with the profile `tunnel`.                      |

A secret of any other variable that contains `$`, `#` or a space goes between single quotes in `.env.production`, for example `WHITEOUTSTATS_API_KEY='ab$c #d'`: Compose reads an unquoted `$` as a variable and an unquoted ` #` as the start of a comment, and it interprets nothing inside single quotes. The password of the database is the exception: it takes only letters and digits (see above).

### Variables of the bot

All of them come from `src/core/config.ts`. "Required with" names the module that needs the variable.

| Variable | Required | Default | What it does |
| --- | --- | --- | --- |
| `BRAND_NAME` | no | `Frostpact` | The name of your installation, 1 to 40 characters, without control characters and without "discord" or "clyde" in any capitalization (Discord refuses them in the name of a webhook): the titles of the panel and the portal, the name of the portal app, the calendar, the name of the chat webhooks and the messages on Discord. |
| `DISCORD_TOKEN` | yes | | The token of the bot (secret). |
| `GUILD_ID` | yes | | The ID of your Discord server. |
| `ADMIN_ROLE_ID` | yes | | The ID of the role of the Admins of the bot. |
| `DATABASE_URL` | yes | built by the compose | A `postgres://` URL. The compose builds it from `POSTGRES_USER`, `POSTGRES_PASSWORD` and `POSTGRES_DB`. |
| `ENABLED_MODULES` | no | `structure,members,events,tickets,suggestions,giftcodes,translate` | The modules, comma-separated; `structure` is always needed. See "Modules" below. |
| `LOG_LEVEL` | no | `info` | `fatal`, `error`, `warn`, `info`, `debug`, `trace` or `silent`. The logs are JSON lines on standard output. |
| `GIT_SHA` | no | `dev` | Shown as Version by the Bot status button. The Docker image sets it to the commit it was built from. |
| `CONFIG_DIR` | no | `config` | The folder of the three YAML files. The Docker image sets it to `/app/config`. |
| `UPTIME_PUSH_URL` | no | | A URL the bot calls with GET every 30 seconds while it is healthy (a push monitor, for example of Uptime Kuma). |
| `WHITEOUTSTATS_API_KEY` | with `members` | | The key of the Whiteout Stats API (secret). |
| `MAX_FARM_ACCOUNTS` | no | `5` | The farm accounts a member may add, 0 to 10. |
| `GIFTCODE_SIGN_KEY` | no | | The signing key of the automatic redemption of gift codes (secret). Without it the `giftcodes` module collects and announces new codes but does not redeem them; when the key arrives later it checks the codes gathered meanwhile (section 8, "Gift codes"). |
| `GIFTCODE_CANARY_FID` | no | the first account with gift codes on | The Player ID (6 to 12 digits) a new code is tried on first. |
| `GIFTCODE_DELAY_MS` | no | `2000` | The shortest pause between two redemption requests, 1000 to 60000 ms. |
| `GIFTCODE_BACKFILL_DAYS` | no | `14` | A new account gets the active codes up to this many days old, 0 to 60. |
| `ANTHROPIC_API_KEY` | with `translate` or `writing` | | The key of the Anthropic API (secret). |
| `TRANSLATE_MONTHLY_BUDGET_USD` | no | `20` | The spending on translations allowed in a calendar month (UTC), in US dollars, up to 1000. The starting value: Settings → AI in the panel can change it. |
| `TRANSLATE_USER_LIMIT_PER_HOUR` | no | `30` | The calls to the model one user can cause in an hour, 1 to 1000. The starting value: Settings → AI in the panel can change it. |
| `TRANSLATE_MODEL` | no | `claude-haiku-5-5` | The model of the translations: `claude-haiku-5-5`, `claude-sonnet-5-5` or `claude-opus-5-5`. The starting value: Settings → AI in the panel can change it. |
| `TRANSLATE_EFFORT` | no | `low` | How much the model thinks on a translation: `low`, `medium` or `high` (`xhigh` and `max` take too long for the 30-second limit of a request). The starting value: Settings → AI in the panel can change it. |
| `TRANSLATE_PUBLIC_TTL_MIN` | no | `10` | The minutes a public translation (a flag reaction) stays before the bot deletes it, 1 to 60. |
| `WRITING_MONTHLY_BUDGET_USD` | no | `10` | The spending on the writing help allowed in a calendar month (UTC), in US dollars, up to 1000. The starting value: Settings → AI in the panel can change it. |
| `WRITING_USER_LIMIT_PER_HOUR` | no | `10` | The drafts one person can ask for in an hour, 1 to 1000. The starting value: Settings → AI in the panel can change it. |
| `WRITING_MODEL` | no | `claude-sonnet-5-5` | The model of the writing help: `claude-haiku-5-5`, `claude-sonnet-5-5` or `claude-opus-5-5`. The starting value: Settings → AI in the panel can change it. |
| `WRITING_EFFORT` | no | `high` | How much the model thinks on a draft: `low`, `medium` or `high`. The starting value: Settings → AI in the panel can change it. |
| `KOFI_VERIFICATION_TOKEN` | with `donations` | | The verification token of the Ko-fi webhooks (secret). |
| `HTTP_PORT` | no | `8080` | The port of the webhook listener (Ko-fi). |
| `DISCORD_CLIENT_SECRET` | with `admin`, `portal`, `bridge` | | The OAuth2 client secret (secret). The bot also derives from it the keys of the sign-in state and of the stored chat webhooks: after a change, sign-ins in progress fail once and the bot creates the webhooks again. |
| `ADMIN_PUBLIC_URL` | with `admin` | | The public address of the staff panel: an origin, for example `https://admin.example.org`, or an origin and a path, for example `https://example.org/panel`, when a proxy serves the panel under that path and passes it on as it is. `http` only for `localhost`. Never the origin of `PORTAL_PUBLIC_URL`: the bot refuses it. The redirect of Discord is this address followed by `/auth/discord/callback`. |
| `ADMIN_PORT` | no | `8081` | The port of the panel; different from `HTTP_PORT`. |
| `PORTAL_PUBLIC_URL` | with `portal` | | The origin of the portal, for example `https://portal.example.org`; also the base of the personal links. |
| `PORTAL_PORT` | no | `8082` | The port of the portal; different from `HTTP_PORT` and `ADMIN_PORT`. |
| `PLATFORM_PUBLIC_KEY` | with `PLATFORM_URL` | | Platform mode (section 7, "Platform mode"): the Ed25519 public key of the platform that signs who signed in, 32 bytes in base64url (the `x` of its JWK); during a rotation two keys separated by a comma, the current one and the next. Set both or neither. |
| `PLATFORM_URL` | with `PLATFORM_PUBLIC_KEY` | | Platform mode: the origin of the platform, for example `https://platform.example.org` (`http` only for `localhost`). |
| `PLATFORM_TOKEN` | no | | Platform mode: the token of this installation at the platform (secret, at least 16 characters). It turns the credits of the writing help on (section 7, "Platform mode", "Credits"); it needs `PLATFORM_PUBLIC_KEY` and `PLATFORM_URL` too. Without it the writing help has no credits. |
| `MONITOR_PORT` | no | `8083` | The port of the health check (`GET /healthz`) and of the metrics (`GET /metrics`). When set, it must differ from `HTTP_PORT`, `ADMIN_PORT` and `PORTAL_PORT` (of the panel and the portal only when their modules are on), or the bot refuses to start. The official compose file always passes it (`8083` when you leave it out of `.env.production`), so it counts as set: if `8083` is taken, set it to a free port before updating. Only when it is unset or empty (the old compose file, or no Docker) and `8083` is used by one of those listeners does the monitor listener stay off, with a warning in the log, while the bot starts; set `MONITOR_PORT` to a free port to serve them. For the compose network only: the compose file does not publish it, and no tunnel or proxy may route it. |
| `PORTAL_OPEN` | no | `false` | `false`: only the Admins use the portal, everyone else reads "The portal isn't open yet.". `true`: open to the members. |
| `PORTAL_MEDIA_DIR` | no | `/var/cache/frostpact-media` | An absolute folder, writable by the bot, where the chat keeps `uploads/` and `cache/`. With Docker keep the default: the compose mounts the volume `media` there. |
| `PORTAL_MEDIA_CACHE_MB` | no | `2048` | The cap of the cache of Discord media, 64 to 100000 MB; the least used files go first. |
| `VAPID_PUBLIC_KEY` | no | | The public Web Push key of the portal; set together with `VAPID_PRIVATE_KEY` (section 8). |
| `VAPID_PRIVATE_KEY` | no | | The private Web Push key (secret). Without the pair the pushes are off. |

### Modules

`ENABLED_MODULES` lists the modules to run. The bot refuses to start when a module misses another one or its key.

| Module | What it does | Needs |
| --- | --- | --- |
| `structure` | Builds roles, categories, channels and panels from `config/server-template.yaml` (`/setup preview`, `/setup apply`), manages the alliances (`/alliance`), temporary channels and the donations panel. | Always on. |
| `members` | Registration with the in-game Player ID, approval by the R4 and R5, game accounts and farms, roles and nicknames from the game data, `/profile`, Delete my data. | `WHITEOUTSTATS_API_KEY` |
| `events` | Alliance and state events from `config/event-presets.yaml`, announcements, reminders, answers and attendance. | |
| `tickets` | Private tickets for support and applications, with transcripts. | `members`, Message Content Intent |
| `suggestions` | A forum of suggestions with votes and statuses. | A Community server |
| `giftcodes` | Announces new gift codes; redeems them only with a signing key (README, "Gift codes"). | `members` |
| `translate` | Translations of messages on request: a flag reaction or "Translate to my language". | `ANTHROPIC_API_KEY`, `config/translate.yaml`, Message Content Intent |
| `writing` | Writing help for forum posts: Help me write and Update with AI in the portal, `/draft` on Discord. | `ANTHROPIC_API_KEY`, `config/translate.yaml` (its glossary); the portal part needs `portal` and `bridge` |
| `donations` | Ko-fi donations announced in `#supporters`, with a monthly goal. | `KOFI_VERIFICATION_TOKEN`, a public address for the webhook |
| `admin` | The staff panel for the R4, the R5 and the Admins. | `members`, `DISCORD_CLIENT_SECRET`, `ADMIN_PUBLIC_URL`, a public address |
| `portal` | The members' portal, an installable web app in English, German, French, Spanish, Brazilian Portuguese, Italian, Russian, Turkish and Simplified Chinese. | `admin`, `members`, `PORTAL_PUBLIC_URL`, `DISCORD_CLIENT_SECRET`, a public address |
| `bridge` | The chat of the portal, linked both ways to Discord channels. | `members`, `DISCORD_CLIENT_SECRET`, Message Content Intent |

## 6. First start

```sh
cd /opt/frostpact
docker compose -f docker-compose.prod.yml --env-file .env.production up -d
docker compose -f docker-compose.prod.yml --env-file .env.production logs -f bot
```

The migrations of the database run first; the log then says `bot ready`, and `ps` shows the bot `healthy` within about a
minute. Then, on Discord, as an Admin:

1. `/setup preview` lists what the bot would create or fix; `/setup apply` creates the roles, the categories, the channels
   and the panels of the template. `#bot-log` gets the panel of the Admins, with Setup preview, Setup apply, Add alliance
   and Bot status.
2. `/alliance add` for each alliance: the tag (2 to 5 letters or digits), the name, the kind (`main`, `sister` or
   `academy`) and the state number of the game. The bot creates the three roles of `allianceRoles` (with the template of
   the repository: `TAG`, `TAG R4`, `TAG R5`) and the category of the alliance with its channels.
3. Give the R4 and R5 roles of each alliance to its officers. The members register from `#welcome`.

## 7. Bringing the traffic in

The panel (`ADMIN_PORT`), the portal (`PORTAL_PORT`) and the Ko-fi webhooks (`HTTP_PORT`) need HTTPS addresses. The compose
publishes them only on `127.0.0.1`. The health check and the metrics (`MONITOR_PORT`, section 8) are not published at
all: no tunnel hostname and no proxy route goes to them.

The bot limits requests per visitor by reading the header `CF-Connecting-IP`. Whatever brings the traffic in must set it
to the address of the visitor; never expose the ports directly, or every visitor could choose its own address.

If the panel lives under a path (`ADMIN_PUBLIC_URL=https://example.org/panel`), the proxy forwards `/panel/…` to the
panel without stripping the path. The panel does not answer outside the path.

The cookies of the panel are `__Host-` cookies, which the prefix forces to `Path=/`: every page of that host receives
the session and can drive the panel. Serve a panel under a path only on a host where everything is trusted (never the
origin of the portal, which the bot refuses), and run one panel per host: two panels on one host share the cookie name
and sign each other out.

### Platform mode

A platform that hosts Frostpact for other people can sign in its users itself and tell each installation who they are.
Set `PLATFORM_PUBLIC_KEY` and `PLATFORM_URL` (both or neither) and the installation trusts that platform: without them
nothing here applies and every sign-in works as described above. `DISCORD_CLIENT_SECRET` stays required: nobody signs
in with Discord through the bot any more, but the bot still derives its keys from it (the cookie of a sign-in of the
portal, the people search, the webhooks of the chat).

**The keys.** `PLATFORM_PUBLIC_KEY` holds one Ed25519 public key, or two separated by a comma (no spaces): the current
one and the next. A token signed by either is accepted. To rotate the key of the platform, set both, restart the bot,
let the platform sign with the next key, then leave only that one.

**The token.** A JWT `header.payload.signature`, each part in base64url. The header is
`{"alg":"EdDSA","typ":"JWT"}` and the signature is Ed25519 over `header.payload`, made with the private key that goes
with one of the keys of `PLATFORM_PUBLIC_KEY`. The claims:

- `aud`: the public address of the area the token is for, exactly: `ADMIN_PUBLIC_URL` for the panel,
  `PORTAL_PUBLIC_URL` for the portal (lowercase, no trailing `/`). A token for one installation or area is refused by
  every other;
- `sub`: the Discord user ID, a snowflake of 17 to 20 digits;
- `iat` and `exp`, in whole seconds, with `exp - iat` at most 60. An `iat` up to 30 seconds ahead of the clock of the
  bot is accepted and `exp` must still be ahead of it, so keep the clocks of the platform and of the installations in
  sync (NTP);
- `jti`: 16 to 64 characters of `[A-Za-z0-9_-]`, random and unique for every token (for example 16 random bytes in
  base64url);
- `nonce`, only in a code for the portal: the value of the `nonce` parameter of the sign-in, unchanged (16 to 64
  characters of `[A-Za-z0-9_-]`).

**Where the platform sends the browser.** Sign in opens `${PLATFORM_URL}/auth/sign-in` with the parameters below; Sign
out opens `${PLATFORM_URL}/auth/sign-out`, a plain navigation (`GET`) after which the person's session at the platform
is over.

- `to` names the area the person signs in to. Accept only the address of an area the platform hosts, looked up in the
  platform's own records (the `ADMIN_PUBLIC_URL` or `PORTAL_PUBLIC_URL` of an installation), never a URL taken from the
  request as it is; the `aud` of the token comes from the same record.
- `returnTo` is the page to come back to: a path with exactly one leading `/` (not `//`), with no `\` and no control
  characters. Drop any other value and use the start page of the area. The platform sends the browser back to the
  address of the area followed by `returnTo`. For the panel the path is relative to `ADMIN_PUBLIC_URL` without its own
  path: the web sends `returnTo=/admin/members`, and the browser goes back to `ADMIN_PUBLIC_URL` + `/admin/members`
  (`https://platform.example.org/s/abc/admin/members`).

**The panel.** The platform forwards every request to `ADMIN_PUBLIC_URL`, with its path, adding the header
`Frostpact-Identity: <token>` (at most 4096 characters; a longer one is refused). The bot decides on each request
whether the person is staff. There is no session and no cookie, no Discord sign-in, no `/auth/logout` and no hand-off
from the portal. Only the API (`/api/admin/*`) is guarded: without a valid token, or from someone who is not staff, it
answers `401` with the error code `signed_out` (while the bot is starting it answers `503` with `starting` first). A
person the bot finds outside the server or without a staff role is refused again for 30 seconds without a new check.
The pages and files of the panel are served without the header, so the web can load and show Sign in. An open stream
(the live updates, `/api/admin/stream`) checks the person again and closes with `signed_out` when they are no longer
staff; signing out at the platform does not close a stream while the person is still staff. Settings has no "Sign out
everywhere": the panel has no sessions to end. The page carries two tags, which the web uses for its Sign in and Sign
out buttons:

- `<meta name="sign-in">`: `${PLATFORM_URL}/auth/sign-in?to=<ADMIN_PUBLIC_URL>`, with the address percent-encoded (one
  with a path arrives encoded); the web adds `returnTo`;
- `<meta name="sign-out">`: `${PLATFORM_URL}/auth/sign-out`.

**The portal.** A code of the platform is tied to the browser that started the sign-in, so that nobody can sign another
person's browser in with a code made for themselves:

1. Sign in opens `<PORTAL_PUBLIC_URL>/auth/platform/login?returnTo=<path>` (the `<meta name="sign-in">` of the portal).
   The portal sets a signed cookie with a random nonce for 10 minutes and sends the browser to
   `${PLATFORM_URL}/auth/sign-in?to=<PORTAL_PUBLIC_URL>&returnTo=<path>&nonce=<nonce>`, the values percent-encoded.
2. After the sign-in the platform sends the browser back to
   `<PORTAL_PUBLIC_URL>/auth/platform/callback?code=<token>&returnTo=<path>`, with a token for the portal as the `code`
   (at most 4096 characters) and the `nonce` it received in its `nonce` claim.
3. The portal accepts the code only from a browser whose cookie holds that nonce, and each `jti` once; then it opens
   its usual session. A refused code goes to Sign in with an error, and changes nothing in that browser.

Sign out ends the session of the portal, then goes to `${PLATFORM_URL}/auth/sign-out` (the `<meta name="sign-out">` of
the portal). Personal links still work. The staff hand-off from the portal opens `<ADMIN_PUBLIC_URL>/admin/…`
directly: a person of the staff without Discord has no way into the panel in this mode, and the hand-off answers them
`403` with the reason.

**What the platform's proxy must do.**

- pass the path and the `Origin` of the browser unchanged (the `Host` may change: the panel does not read it);
- remove `Cookie` from the requests, so that the cookies of the platform never reach the installation, and remove any
  `Frostpact-Identity` the browser sent;
- remove every `Set-Cookie` from the responses;
- stream `/api/admin/stream` (`text/event-stream`) as it comes, without buffering it;
- send the health probes to the monitor port (`MONITOR_PORT`; the panel answers `404` outside its path).

**One origin for many panels.** When the panels of several installations sit on one origin of the platform
(`https://platform.example.org/s/abc`, `…/s/xyz`), the browser treats them as one site. Code that runs on that origin
can call the API of any installation behind it, and the proxy adds the identity of the person to that request too; the
check of `Origin` on the writes cannot tell one installation from another. The proxy does not keep them apart from such
code. So every installation behind a shared origin, and every page of the platform on it, must be trusted code: only
unmodified release images of Frostpact, and no files uploaded by users. Giving each installation an origin of its own
(`https://abc.platform.example.org`) avoids the problem; `aud` already holds the full address, so nothing else changes.

A refused token logs only the reason, and the Discord user ID where the bot logs it today; never the token, the nonce
or the `jti`.

**Credits.** A platform can also meter the writing help. Set `PLATFORM_TOKEN` (a secret of at least 16 characters, with
`PLATFORM_PUBLIC_KEY` and `PLATFORM_URL`) and every draft costs credits; without it nothing is counted and nothing is
sent.

- A draft costs 1 credit, 2 when the person gave it a screenshot. Translations cost no credits: they keep their own
  monthly budget in dollars and hourly limit.
- The order of the checks is: the monthly budget in dollars, the hourly limit of the person, then the credits are
  reserved, then the model is called. The credits are charged only when the draft is written and saved; a draft that
  fails, is refused or is not written gives them back.
- With no credits left, Discord says that the credits of the writing help are over and that an Admin adds more at the
  platform; the portal answers `402` with the error code `ai_no_credits`.
- The installation keeps a balance (`credit_balance`) and a ledger of spends (`credit_spends`). A spend holds an id (a
  UUID), the action (`writing` or `writing_screenshot`), the credits and the time, and nothing about who asked. Settings
  → AI in the panel shows the balance and the last sync to the Admins, and the spends not yet accepted and the credits
  reserved only when they are more than 0.
- **The sync.** Every 60 seconds, and right after each spend, the installation sends
  `POST ${PLATFORM_URL}/api/instance/credits` with `Authorization: Bearer <PLATFORM_TOKEN>`,
  `Content-Type: application/json` and the body
  `{"spends":[{"id":"<uuid>","action":"writing","credits":1,"at":"<ISO 8601>"}]}`: the spends the platform has not
  accepted yet, 0 to 100, the oldest first (with none it just reads the balance). The answer is `200` with
  `{"accepted":["<uuid>"],"balance":<integer, 0 or more>}`: the ids the platform has recorded, now or before (the same
  id twice counts once), and its balance after them. The platform authenticates this API with the bearer only, never
  with cookies, and its proxy never forwards `/api/instance/*` to an installation.
- **What a missing id means.** The platform records every well-formed spend with a new id, even beyond its balance
  (which then stays at 0): a spend is never refused for good. An id is left out of `accepted` only for a temporary
  error, and the installation sends it again in the next round, oldest first.
- After a good answer the local balance is the balance of the platform less the credits of the spends it did not
  accept, less the credits reserved by drafts in progress, never below 0. The request has a 10-second timeout and
  follows no redirect, so the token never goes to another address.
- **The platform down.** Any other answer, a timeout or a network error changes nothing: the bot keeps spending the
  local balance, never below 0, and the next round sends the spends again. At start the credits reserved by a draft the
  last run did not finish go back to the balance (one bot per database).
- `/metrics` has `frostpact_credits_balance` and `frostpact_credits_unsent` when the credits are on.

### Cloudflare Tunnel

1. Cloudflare dashboard → Zero Trust → Networks → Tunnels: create a tunnel of type cloudflared and copy its token into
   `TUNNEL_TOKEN`.
2. Add public hostnames to the tunnel: the panel to `http://bot:8081`, the portal to `http://bot:8082`, the webhooks to
   `http://bot:8080` (or your `ADMIN_PORT`, `PORTAL_PORT`, `HTTP_PORT`; only `POST /webhooks/kofi` is served there; a WAF rule can let only that through).
3. Add `tunnel` to `COMPOSE_PROFILES` and run `up -d`.

Cloudflare sets `CF-Connecting-IP` by itself. The panel and the portal allow only their own scripts (Content Security
Policy): turn off Rocket Loader and Web Analytics for their hostnames if the console of the browser shows blocked scripts.
The HTML is served with `Cache-Control: no-cache, no-transform`, which asks proxies not to change it.

### Your own reverse proxy

Terminate HTTPS in the proxy and forward to the loopback ports. An example with Caddy:

```
admin.example.org {
	reverse_proxy 127.0.0.1:8081 {
		header_up CF-Connecting-IP {remote_host}
	}
}
portal.example.org {
	reverse_proxy 127.0.0.1:8082 {
		header_up CF-Connecting-IP {remote_host}
	}
}
```

An example with nginx, in each `location`: `proxy_pass http://127.0.0.1:8081;` (or `8082`, `8080`),
`proxy_set_header CF-Connecting-IP $remote_addr;` and `proxy_set_header Host $host;`. The live updates of the panel and
the portal are server-sent events: the bot answers them with `X-Accel-Buffering: no`, which nginx honours.

For a panel under a path, keep the path: in Caddy use `handle`, not `handle_path` (which strips it), and in nginx a
`proxy_pass` without a URI part (`proxy_pass http://127.0.0.1:8081;`, not `.../`).

```
example.org {
	# `/panel*` and not `/panel/*`, which does not match `/panel`; the panel answers 404 outside its path
	handle /panel* {
		reverse_proxy 127.0.0.1:8081 {
			header_up CF-Connecting-IP {remote_host}
		}
	}
}
```

Register the redirect of Discord with the path: `https://example.org/panel/auth/discord/callback`.

## 8. Services

### Whiteout Stats (`members`)

The `members` module reads the game data of a Player ID (nickname, furnace level, state, alliance) from the Whiteout Stats
API. Every installation uses its own key: sign in with Discord at <https://api.whiteoutstats.com> and create one for
`WHITEOUTSTATS_API_KEY`. The bot stays inside the limits of the key: it reads the headers `x-ratelimit-remaining-minute`
and `x-ratelimit-remaining-day`, waits 90 seconds when the limit of the minute is reached, and pauses the sync when fewer
than 500 requests are left for the day. The sync checks up to 150 accounts per run, 1.5 seconds apart; a main account is
checked again after 20 hours, a farm after 6 days.

### Anthropic (`translate`, `writing`)

Create an API key in the Anthropic Console, preferably in a workspace of its own with a spend limit, and put it in
`ANTHROPIC_API_KEY`. The bot keeps its own budget too: `TRANSLATE_MONTHLY_BUDGET_USD` per calendar month (UTC), with a
note in `#bot-log` at 80% and when the budget is spent; translations stop until the first day of the next month. The flags
and the glossary of the game are in `config/translate.yaml`.
The Admins can change the model, the effort, the monthly budget and the hourly limit in the panel, Settings → AI: a value saved there wins over the variable, and the bot reads it within 30 seconds. The effort of a translation is `low`, `medium` or `high`: with `xhigh` a long message nears the 30-second limit of a request, and with `max` it fails. Sonnet 5.5 and Opus 5.5 cost more than Haiku 5.5 (the page shows the prices and an estimate of a request). AI usage shows what the translations and the drafts cost; every request stays 13 months in the log `ai_calls`.

The writing help uses the same key, with its own budget (`WRITING_MONTHLY_BUDGET_USD`, alerts in `#bot-log` at 80% and
when it is spent) and hourly limit per person, and the glossary of `config/translate.yaml`. Its default model is
Claude Sonnet 5.5 at effort `high`, the best of a comparison of the three models on real notes and screenshots: Haiku
5.5 misread numbers in screenshots, Opus 5.5 cost more without reading them better. A draft with a screenshot costs
about $0.03 with the default. A draft stays 24 hours; the person who asked is the only one who opens it.

### Ko-fi (`donations`)

1. Ko-fi → More → API → Webhooks: copy the Verification Token into `KOFI_VERIFICATION_TOKEN`, add `donations` to
   `ENABLED_MODULES` and run `up -d bot`.
2. Run `/setup apply`: it creates `#supporters`. Set the monthly goal and the price of a coffee with Edit donations in
   `#bot-log`.
3. Set the webhook address on Ko-fi to your public address followed by `/webhooks/kofi`, then press the test button: the
   test donation is announced in `#bot-log`, never in `#supporters`.

### Push notifications (`portal`)

The portal sends pushes through the push services of the browsers with a VAPID key pair. Generate it with the command of
[deploy/README.md](../deploy/README.md#push-keys-of-the-portal) (in development: `pnpm -s vapid:generate >> .env`). Pushes
need an `https` portal address.

### Gift codes (`giftcodes`)

Read the section "Gift codes" of the README before you set `GIFTCODE_SIGN_KEY`.

- **Without the key** the module collects the new codes from its source and announces them in `#gift-codes`, and the
  staff can add a code by hand; it does not redeem any. Members redeem the codes in game.
- **When the key arrives later**, after a period without it, the worker checks the codes gathered meanwhile one at a
  time, the oldest first, before redeeming them for the accounts that have gift codes on.
- **A code that is no longer good** (expired, invalid or used up) is not redeemed: each one gets its own message in
  `#gift-codes` that says which it is.

### Health check and metrics

The bot answers two requests on `MONITOR_PORT` (default `8083`), for the compose network only: the compose file does
not publish the port, and no tunnel hostname or proxy route may lead to it.

- `GET /healthz` answers from the last health check, which runs every 30 seconds: `200` with `{"status":"ok"}` when
  the start is over, the bot is connected to Discord and the database answers; `503` with
  `{"status":"unhealthy","failing":["discord"]}` (the parts that fail, among `ready`, `discord` and `database`)
  otherwise, `503` with `{"status":"starting"}` before the first check, and `503` with `{"status":"stale"}` when the last check is more than three intervals (90 seconds) old, which means the checks have stopped. The health check of the compose file calls
  it.
- `GET /metrics` answers in the Prometheus text format, for Prometheus, VictoriaMetrics or vmagent on the same network.
  Every name starts with `frostpact_`; no value or label holds personal data or the name of the server. A value read
  from the database is kept for a minute; one that cannot be read is left out of the answer, with a warning in the log.

| Metric | What it is |
| --- | --- |
| `frostpact_process_*`, `frostpact_nodejs_*` | Memory, CPU, event loop and garbage collection of the process. |
| `frostpact_build_info{version,git_sha}` | Always 1: the version and the commit of the running bot. |
| `frostpact_ready`, `frostpact_discord_connected`, `frostpact_database_up` | 1 or 0, from the last health check; 0 before the first one. |
| `frostpact_discord_ping_seconds` | The latency of the connection to Discord; no value until discord.js has measured one. |
| `frostpact_discord_rate_limited_total{global}` | The requests to Discord that waited for a rate limit; `global="true"` for the global one. |
| `frostpact_discord_cache_entries{cache}` | What discord.js keeps in memory: `guilds`, `channels` (threads and direct messages included), `threads`, `members`, `users` and `messages` (0: the bot keeps no message). |
| `frostpact_log_messages_total{level}` | The lines of the log at `warn`, `error` and `fatal`; a level that `LOG_LEVEL` turns off is neither written nor counted. |
| `frostpact_ai_spend_usd{feature}`, `frostpact_ai_budget_usd{feature}` | The spending of the current month (UTC) and the monthly budget of each AI feature that is on (`translate`, `writing`), in US dollars. |
| `frostpact_whiteoutstats_quota_remaining{window}` | The requests left at Whiteout Stats this `minute` and this `day`, as its last answer said (`members`); no value before the first lookup after a start. |
| `frostpact_credits_balance`, `frostpact_credits_unsent` | The credits left to spend and the number of spends the platform has not accepted yet (platform mode with `PLATFORM_TOKEN`). |
| `frostpact_giftcode_source_failures` | The failed reads in a row of the public list of gift codes, 0 after a good one (`giftcodes`). |

`/tmp/heartbeat` is deprecated: the bot still touches it after every good check, for the compose files of earlier
releases, and a later release removes it. A health check of your own should call `/healthz`.

### Memory

The bot keeps in memory the server as Discord describes it: its channels and roles, the threads that are open, and
every member (under 1 KB each). It keeps no message: a message comes with its event, or the bot reads it from Discord
when it needs it, so the traffic of the server does not make the bot grow. With the defaults of discord.js the last
200 messages of every channel and thread stayed in memory, about 2 KB each: about 30 MB for 80 busy channels. A thread
closed for more than 4 hours and a user who is not a member of the server leave the memory within the hour.

`frostpact_discord_cache_entries` counts what is kept and `frostpact_process_resident_memory_bytes` gives the memory of
the process. To measure a server of your size, from a clone of the repository after `pnpm install`:

```sh
node --expose-gc scripts/discord-cache-memory.ts 1000 80 200
```

The numbers are the members, the text channels and the messages per channel; the script compares the defaults of
discord.js with the caches of the bot.

### Uptime monitor

Set `UPTIME_PUSH_URL` to the push URL of your monitor: the bot calls it every 30 seconds while it is connected to Discord
and to the database.

## 9. The portal

While `PORTAL_OPEN=false` only the Admins can use the portal. Members sign in with Discord, or without Discord through a
personal link: `/portal` gives one to an approved member, and the staff create one when they add a member without Discord
from the panel. A link works for 7 days and once. When you are ready, set `PORTAL_OPEN=true` and run `up -d bot`.

To show a forum or a media channel of Discord in the portal, switch it on in Portal channels, as a text channel: the
bot needs View Channel, Manage Webhooks and Read Message History there. Its posts load in the background and the page
shows how far; the bot joins every active post, and opens a closed post when a member answers it from the portal.
Members write in the posts only where Discord gives them Send Messages in Threads. The forum of #suggestions is shown by
the Suggestions page and cannot be linked.

Members write in a linked forum as Discord lets them: Send Messages in the forum creates a post, Send Messages in
Threads answers, Manage Threads moderates. The bot creates a post with the webhook of the forum (the name of the
person, the avatar of the webhook) and applies the moderated tags itself. The bot needs Manage Threads in a linked forum to apply the moderated tags, to open a
closed post before a reply, and for the moderation done from the portal (pin, lock, close, edit, delete). The link does
not check it, and without it Discord refuses those actions ("Discord refused this change." in the portal). The portal
applies the slow mode of the forum between two posts of a person, and the default slow mode of its posts (the forum's
setting for new posts); it does not read a slow mode changed on a single post. People with Manage Messages or Manage
Channels are not slowed by it.

## 10. Backups and restore

The `backup` service keeps a daily dump for 7 days in `backups/`; the restore is in
[deploy/README.md](../deploy/README.md#backups-and-restore). The dumps belong to root with permissions 600, and `backups/` is `700`: to copy them elsewhere you need `sudo`. Copy them somewhere else too: a backup on the same disk
does not survive the disk.

## 11. Updates

See [deploy/README.md](../deploy/README.md#updates): watchtower (profile `autoupdate`) or `pull` and `up -d` by hand.
Each release is listed in [CHANGELOG.md](../CHANGELOG.md).

## 12. Without Docker

Install Node 26, pnpm 9.15.4 and PostgreSQL 18, then from a clone:

```sh
pnpm install --prod
pnpm --dir web install && pnpm --dir web build
node src/index.ts
```

with the variables of section 5 in the environment (`CONFIG_DIR` defaults to `config` in the current folder,
`PORTAL_MEDIA_DIR` to `/var/cache/frostpact-media`, which must exist and be writable).

Every listener binds all the interfaces of the host: keep `MONITOR_PORT` closed to the internet with the firewall, and
the other ports reachable only by your proxy.

## 13. Troubleshooting

| What you see | What to do |
| --- | --- |
| `Invalid configuration: NAME: rule` in the log | Fix that variable in `.env.production`, then `up -d bot`. For `MONITOR_PORT: must differ from ...`, choose a port no other listener uses (`8083` is the default when the variable is left out). |
| The login to Discord fails with a "disallowed intents" error | Turn on the intents of section 2. |
| `PORTAL_MEDIA_DIR ... is not writable by the bot` | The volume or folder must belong to uid 1000. |
| `/setup preview` says a role is above the role of the bot | Move the role of the bot higher in Server Settings → Roles. |
| No pushes | Check the VAPID keys and that `PORTAL_PUBLIC_URL` is `https`. |
| `ps` shows the bot `unhealthy` | `docker compose -f docker-compose.prod.yml --env-file .env.production exec bot node -e "fetch('http://127.0.0.1:8083/healthz').then(async (r) => console.log(r.status, await r.text()))"` names the parts that fail (`ready`, `discord`, `database`); with another `MONITOR_PORT`, use it in the address. |
