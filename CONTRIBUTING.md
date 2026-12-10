# Contributing to Frostpact

Thank you for helping. This file covers the setup, the tests and the conventions. By contributing you agree that your
contribution is licensed under the AGPL-3.0-only, the license of the project, with the same additional terms (see
[NOTICE](NOTICE)).

Everyone taking part in the project, in issues, pull requests and any other space of the project, follows the
[Code of Conduct](CODE_OF_CONDUCT.md). Report unacceptable behaviour to <contact@frostpact.com>.

## Setup

- Node 26 (`.nvmrc`). Node runs the TypeScript files of the bot directly: the bot has no build step.
- pnpm 9.15.4 (`packageManager` in `package.json`). Node 26 has no corepack: `npm install -g pnpm@9.15.4`.
- Docker, for the development database.

```sh
pnpm install
pnpm --dir web install
cp .env.example .env
pnpm db:up
```

`pnpm db:up` starts PostgreSQL 18 on `127.0.0.1:54329` (compose project `frostpact-dev`, user and password `frostpact`)
with the databases `frostpact_dev` and `frostpact_test`; `pnpm db:down` stops it.

Put the values of a Discord application for development in `.env` ([docs/install.md](docs/install.md), section 2; the
redirect is `http://localhost:5173/auth/discord/callback`), then:

- `pnpm dev` runs the bot and restarts it when a file changes;
- `pnpm --dir web dev` runs Vite on <http://localhost:5173> in front of the staff panel; `VITE_PORTAL=1 pnpm --dir web dev`
  in front of the portal.

## Tests and checks

| Command                                                  | What it runs                                                                                                                                                                                                                                                         |
| -------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm test`                                              | The unit tests (`tests/unit`).                                                                                                                                                                                                                                       |
| `pnpm test:int`                                          | The integration tests on PostgreSQL (`tests/int`), one file at a time. They drop and create the schema of `TEST_DATABASE_URL` (default `postgres://frostpact:frostpact@127.0.0.1:54329/frostpact_test`): never point it at a database you care about.                |
| `pnpm --dir web test`                                    | The tests of the web apps (`web/tests`).                                                                                                                                                                                                                             |
| `pnpm --dir web build` then `pnpm --dir web size:portal` | The build, and the weight of the first page of the portal: at most 180 KB of JavaScript and CSS after gzip.                                                                                                                                                          |
| `pnpm --dir web e2e`                                     | The Playwright stories, after the build, on a seeded database (`E2E_DATABASE_URL`, else `TEST_DATABASE_URL`) and the ports 8181, 8182, 8183 (the panel under a path) and 8184 (the panel in platform mode). Once: `pnpm --dir web exec playwright install chromium`. |
| `pnpm lint && pnpm typecheck && pnpm format:check`       | Lint, types and format of the bot.                                                                                                                                                                                                                                   |
| `pnpm --dir web typecheck && pnpm --dir web lint`        | Types and lint of the web apps.                                                                                                                                                                                                                                      |
| `node scripts/check-migrations.ts vX.Y.Z`                | The migrations added since the release `vX.Y.Z` only add (section "Migrations").                                                                                                                                                                                     |
| `bash scripts/check-rollback.sh vX.Y.Z`                  | The end-to-end stories of the release `vX.Y.Z` on the schema of this version (section "Migrations").                                                                                                                                                                 |

The end-to-end server empties the tables of its database (`E2E_DATABASE_URL`, else `TEST_DATABASE_URL`) every time it starts:
the same warning as for `pnpm test:int` applies.

The CI runs all of them on every pull request (the two checks of the migrations in the job `compat`, against the
latest release), together with `scripts/check-neutral.sh`, `node scripts/check-licenses.ts`, the build of the Docker
image (job `image-check`) and a scan for secrets. Pull requests from new contributors start the CI after a maintainer
approves them.

## Conventions

- English everywhere: code, comments, documentation, the texts on Discord and in the web apps.
- Commits follow Conventional Commits: `type(scope): subject`, with the types `feat`, `fix`, `refactor`, `docs`, `test`,
  `build`, `ci`, `chore`, `perf`, `style`.
- A change of behaviour starts with a test that fails for the right reason.
- No new dependency without an issue first.
- Node strips the types without compiling (`erasableSyntaxOnly`): no parameter properties, no `enum`, no `namespace`.
- Database: change `src/core/db/schema.ts`, then `pnpm db:generate` writes `drizzle/NNNN_*.sql` and its snapshot. Never
  edit a migration that a release has shipped: installations have already applied it. A migration only adds (section
  "Migrations").
- Neutral examples: the domains `example.org`, the state `1234`, the tag `ABC`.
- A new environment variable goes into `src/core/config.ts`, `.env.example`, `deploy/docker-compose.prod.yml`,
  `deploy/.env.production.example` and the table of `docs/install.md`.
- A change that stores new personal data, or sends data to a new service, updates `PRIVACY.md`.
- Every new text of the portal goes into the nine catalogs of its side, `web/src/portal/i18n/` or
  `src/modules/portal/i18n/`; the tests check that the catalogs have the same keys.

## Migrations

Going back to the previous release is a change of image: set `IMAGE` to its tag and start the bot again. The previous
release skips the migrations it does not know (drizzle applies only the migrations newer than the last one applied), so
its code runs on the schema of the newer release. A release therefore only adds to the schema:

- tables, indexes, types and values of types;
- columns that are nullable or have a default;
- defaults, and `DROP NOT NULL`;
- rows a migration writes, and backfills of the columns it adds;
- constraints and unique indexes on the tables that the same release creates.

Removing or renaming takes two releases: the first one stops using the column or the table, the next one drops it. A
change of type, `SET NOT NULL`, and a constraint or a unique index on an existing table take the same path, or a new
column.

The previous release must also read what the new one writes: a new value of a type or of a check, a new shape of a JSON
column, rows that a migration rewrites. The checks below cannot see data (the database they build is empty), so the pull
request says what the new release writes and the reviewer checks that the previous one reads it.

The CI checks every pull request against the latest release, `vX.Y.Z` below (job `compat`):

- `node scripts/check-migrations.ts vX.Y.Z`: the migrations of that release are unchanged, every new migration is newer
  than the ones before it, and every new statement only adds. A statement that does more and still keeps the previous
  release working, like a check that allows more values than before, takes a comment line right above it:
  `-- compatible: <why>`.
- `bash scripts/check-rollback.sh vX.Y.Z`: builds an empty database with the migrations of this version, then runs the
  end-to-end stories of that release on it. It needs the tag (`git fetch --tags`), `pnpm install`, the ports 8181 and
  8182, and `E2E_DATABASE_URL`, whose schema it drops and builds again.

When `main` gets a migration while your branch has one, remove yours (its SQL file, its snapshot and its line in
`drizzle/meta/_journal.json`), rebase, and run `pnpm db:generate` again: drizzle skips a migration that is older than
the last one a database has.

## Adding a language to the portal

1. `src/modules/portal/api/types.ts`: add the code to `PortalLanguage`.
2. `src/modules/portal/api/schemas.ts`: add it to `portalLanguage`.
3. `src/core/db/schema.ts`: add it to `PORTAL_LANGUAGES` (the `language` columns of `portal_prefs`, `push_subscriptions`
   and `calendar_tokens`, and their checks), then `pnpm db:generate`: the migration drops and adds the three checks, so its
   six statements each need the line `-- compatible: <why>` above them (the new checks allow every value the old ones
   did). Going back is not covered by that line: the previous release indexes its server texts by the stored language
   (`SERVER_CATALOGS[lang][key]`) with no fallback, so a language it does not know throws when it builds the calendar
   feed or a push notice for that member. Before going back after members have chosen the new language, reset their
   language (or restore the dump).
4. The texts of the server: `src/modules/portal/i18n/<code>.ts` with every key of `en.ts`, registered in
   `src/modules/portal/i18n/index.ts`; the English name of the language in `TRANSLATE_LANGUAGE`,
   `src/modules/portal/routes/translate.ts`.
5. The texts of the web app: `web/src/portal/i18n/<code>.ts`, registered in `LOADERS` of `web/src/portal/i18n/index.ts`
   (a chunk of its own, fetched the first time the portal needs it: only English is in the first bundle) and in
   `pickLanguage`, so that a browser in that language gets it.
6. The language pickers: the name of the language in its own language, in `NAMES` of `web/src/portal/i18n/index.ts`.
7. `web/scripts/i18n-review.ts`: import the two new catalogs; `node web/scripts/i18n-review.ts <code>` then prints a sheet
   for a native speaker to review.
8. Run the unit, integration, web and end-to-end tests.
