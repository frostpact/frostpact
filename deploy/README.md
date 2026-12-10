# Deploying Frostpact with Docker Compose

This folder holds what a server needs: `docker-compose.prod.yml` and `.env.production.example`. The complete guide, from
the Discord application to every variable, is [docs/install.md](../docs/install.md); the YAML files of `config/` are in
[docs/configuration.md](../docs/configuration.md).

## Layout on the host

One folder, for example `/opt/frostpact`:

| Path                      | What                                                                                                                |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `docker-compose.prod.yml` | The compose file of this folder.                                                                                    |
| `.env.production`         | Your configuration and secrets, from `.env.production.example`, with `chmod 600`.                                   |
| `config/`                 | `server-template.yaml`, `event-presets.yaml`, `translate.yaml`, and the optional `brand/` icons, mounted read-only. |
| `backups/`                | The daily dumps of the database.                                                                                    |

The database (`pgdata`) and the media of the chat of the portal (`media`) are Docker volumes.

## Services

| Service       | Profile      | What it does                                                                                                                                                     |
| ------------- | ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `postgres`    |              | PostgreSQL 18.                                                                                                                                                   |
| `bot`         |              | The bot, the staff panel and the portal; listeners on `127.0.0.1` ports 8080, 8081, 8082, and the health check and metrics on 8083 for the compose network only. |
| `backup`      |              | A `pg_dump` a day in `backups/`, kept 7 days.                                                                                                                    |
| `cloudflared` | `tunnel`     | The Cloudflare Tunnel.                                                                                                                                           |
| `watchtower`  | `autoupdate` | Recreates the bot when a new image is published under the tag in use.                                                                                            |

Turn the profiles on with `COMPOSE_PROFILES=tunnel,autoupdate` (or one of them) in `.env.production`. The `autoupdate` profile mounts `/var/run/docker.sock` into watchtower, which is equivalent to root on the host: turn it on only if you accept that.

## Everyday commands

From the folder of the installation:

```sh
docker compose -f docker-compose.prod.yml --env-file .env.production up -d          # start, or apply a change
docker compose -f docker-compose.prod.yml --env-file .env.production ps             # the bot turns "healthy"
docker compose -f docker-compose.prod.yml --env-file .env.production logs -f bot    # "bot ready" after a start
docker compose -f docker-compose.prod.yml --env-file .env.production restart bot    # after a change in config/
```

The bot reads the three files of `config/` when it starts: restart it after a change.

## Push keys of the portal

The portal sends pushes only with a VAPID key pair. Generate it once, straight into the file, never on a screen (after the
first `up -d`, so that the image is on the host):

```sh
docker compose -f docker-compose.prod.yml --env-file .env.production run --rm --no-deps -T bot node src/tools/vapidGenerate.ts >> .env.production
grep -c '^VAPID_' .env.production
docker compose -f docker-compose.prod.yml --env-file .env.production up -d bot
```

The `grep` prints `2`. Changing the keys later turns every subscription of the members off.

## Bringing the traffic in

The panel, the portal and the Ko-fi webhooks need public HTTPS addresses. Two ways, both in
[docs/install.md](../docs/install.md#7-bringing-the-traffic-in):

- the Cloudflare Tunnel: profile `tunnel` and `TUNNEL_TOKEN`; no port is opened on the host;
- a reverse proxy on the host, in front of `127.0.0.1:8080`, `:8081` and `:8082`. It must set the header
  `CF-Connecting-IP` to the address of the visitor: the limits per IP of the bot read only that header.

## Backups and restore

The `backup` service writes `backups/frostpact-YYYY-MM-DD.dump` once a day and keeps 7 days. The dumps contain the
personal data of the members: keep them as private as `.env.production`. They belong to root with permissions 600, so copying them elsewhere or restoring one from your own user needs `sudo`. To restore one, stop the bot first:

```sh
docker compose -f docker-compose.prod.yml --env-file .env.production stop bot
docker compose -f docker-compose.prod.yml --env-file .env.production exec -T postgres sh -c 'pg_restore --clean --if-exists -U "$POSTGRES_USER" -d "$POSTGRES_DB"' < backups/frostpact-YYYY-MM-DD.dump
docker compose -f docker-compose.prod.yml --env-file .env.production up -d bot
```

The media volume holds a cache of Discord files and images on their way to Discord: it needs no backup.

## Updates

- With the profile `autoupdate`, watchtower checks every 5 minutes and recreates the bot when a new image is published
  under the tag in use. The database migrations run when the bot starts.
- By hand: `docker compose -f docker-compose.prod.yml --env-file .env.production pull bot`, then `up -d bot`.
- To stay on a release, set `IMAGE` in `.env.production` to one of its tags (the tags are listed on the package page of
  the repository), then `up -d bot`. Watchtower does nothing while the tag does not change.
- To go back to the release before, set `IMAGE` to its tag and run `up -d bot`. Since 0.4.0 a release only adds to the
  database and the CI runs the release before it on the new schema, so going back one release leaves the database as it
  is (CONTRIBUTING.md, "Migrations"). That checks the schema, not the data: what the newer release wrote and the older
  one does not know (a language it has no texts for, for instance) may still need the dump. To go back further, or from
  0.3.0 or older, first restore the dump of the day before the update (see "Backups and restore").
- When a release adds a variable, download the new `docker-compose.prod.yml` (it lists the variables it passes to the
  bot), add the variable to `.env.production` and run `up -d bot`: watchtower alone does not see new variables.

## A second installation on the same host

Use another folder, another `name:` at the top of the compose file, another watchtower scope (the two `com.centurylinklabs.watchtower.scope` labels and `WATCHTOWER_SCOPE`) and other ports (`HTTP_PORT`, `ADMIN_PORT`, `PORTAL_PORT`; do not pick `8083` for them unless you also set `MONITOR_PORT` to a free port: the compose file always passes it, and the bot refuses to start when it equals one of those ports). Give each installation its own Discord application (the bot leaves every server other than `GUILD_ID`).
