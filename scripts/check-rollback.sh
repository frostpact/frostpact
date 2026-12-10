#!/usr/bin/env bash
# The previous release on the schema of this version: its end-to-end stories run against a database that this
# version's migrations have built, so going back to the previous image keeps working (CONTRIBUTING.md, "Migrations").
#   bash scripts/check-rollback.sh <tag of the previous release>
# Run it from a work tree of the repository with the tag, after `pnpm install`. It needs E2E_DATABASE_URL, a local
# test database that it empties (as pnpm --dir web e2e does), and the ports 8181 and 8182. It installs the previous
# release and its Chromium in a temporary folder and removes the folder at the end.
set -euo pipefail

previous=${1:?usage: bash scripts/check-rollback.sh <tag of the previous release>}
: "${E2E_DATABASE_URL:?E2E_DATABASE_URL is not set}"
root=$(git rev-parse --show-toplevel)
work=$(mktemp -d)
cleanup() {
  git -C "$root" worktree remove --force "$work/previous" >/dev/null 2>&1 || true
  rm -rf "$work"
}
trap cleanup EXIT

echo "check-rollback: $previous on the schema of $(git -C "$root" rev-parse --short HEAD)"
git -C "$root" worktree add --quiet --detach "$work/previous" "$previous"
(cd "$root" && node scripts/fresh-schema.ts)

cd "$work/previous"
pnpm install --frozen-lockfile
pnpm --dir web install --frozen-lockfile
pnpm --dir web build
# On the CI the browser also needs its system packages.
pnpm --dir web exec playwright install ${CI:+--with-deps} chromium
# CI=1: a server of the stories already running on 8181 is an error, not a server to reuse.
CI=1 pnpm --dir web e2e
echo "check-rollback: the stories of $previous pass on the schema of this version"
