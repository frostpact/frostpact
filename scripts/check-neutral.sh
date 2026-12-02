#!/usr/bin/env bash
# Fails when the tree names the installation Frostpact comes from, its servers or its people.
# It reads the tracked files of a git work tree, or every file of a plain folder (an export before its first commit).
#   bash scripts/check-neutral.sh [folder]        default: the current folder
# Prints one line per finding, "[rule] path:line:text", and exits 1 when there is one, 2 when grep fails or the folder cannot be read.
set -euo pipefail

cd -- "${1:-.}" 2>/dev/null || {
  echo "check-neutral: cannot read ${1:-.}" >&2
  exit 2
}

# The rules: a name, the grep flags, an extended regex, and whether the lockfiles are read too. A short token needs
# a boundary, and the lockfiles are left out of those rules: their base64 integrity hashes may hold any three letters
# after a "+" or a "/". The package names in them come from the package.json files, which every rule reads.
# Known limit: the boundary of "elx" is on the left only (grep on macOS has no look-behind), so a name that ends in it,
# like fooElx, is not found.
NAMES=(author-domain server server-path owner company company-project session-trailer home-path state alliance sister sister-lower internal-ref internal-ref)
FLAGS=(-i -i -i -i -i -i -i -E -E -i -E -E -E -E)
REGEXES=(
  'vettor'
  'ionos'
  '/opt/elx'
  'alessvett'
  'egloo'
  'dotscomm'
  'claude-session'
  '/Users/'
  '(^|[^0-9A-Za-z+/=])2681'
  '(^|[^0-9A-Za-z])elx'
  '(^|[^0-9A-Za-z])NVA([^0-9A-Za-z]|$)'
  '(^|[^0-9A-Za-z])nva([^a-z]|$)'
  # References to internal documents (specs, plans, decisions, inventories, PRs, the prototype). Strong signals only:
  # a section sign, a spec named or pointed at, the word for the reinforcements, "Decision B2", "PR4", "PR #12", "Task 7", the
  # superpowers folder, and "prototype" unless it follows a dot (JavaScript's own .prototype).
  '§'
  '[Ss]pec (admin-panel|portal|Frostpact|§)|rinforzi|[Dd]ecision [A-Z][0-9]|(^|[^0-9A-Za-z])PR ?#?[0-9]|(^|[^0-9A-Za-z])Task [0-9]|superpowers|(^|[^.0-9A-Za-z_])prototype'
)
LOCKFILES_TOO=(yes yes yes yes yes yes yes yes no no no no no no)

# The exceptions, each with its reason:
# - this script is never read: it spells out the words it looks for;
SKIPPED='scripts/check-neutral.sh'
# - the lockfiles, for the short tokens only (above);
LOCKFILES=' pnpm-lock.yaml web/pnpm-lock.yaml '
# - the copyright notice of LICENSE, NOTICE and README names the author: rule author-domain allows this exact text, cut
#   out of the line wherever it stands (README and NOTICE may hold it inside a sentence), and the rest of the line is
#   checked again, so another mention on the same line is still a finding;
COPYRIGHT='Copyright (C) 2026 Alessandro Vettor and Frostpact contributors'
# - two files that name a document and cannot change, for the internal-ref rules only (every other rule reads them):
#   a migration that is already applied, whose comment reveals nothing sensitive, and the ignore entry of a local tool
#   folder (in .prettierignore, since prettier does not read nested .gitignore files, and in .gitignore), which is not a
#   reference to a document.
INTERNAL_OK='^(drizzle/0010_event_attendance\.sql:|(\.prettierignore|\.gitignore):[0-9]+:\.superpowers/$)'

all=()
some=()
add() {
  [ "$1" = "$SKIPPED" ] && return 0
  all+=("$1")
  case "$LOCKFILES" in *" $1 "*) return 0 ;; esac
  some+=("$1")
}
if [ "$(git rev-parse --show-toplevel 2>/dev/null || true)" = "$(pwd -P)" ]; then
  while IFS= read -r -d '' f; do
    if [ -f "$f" ]; then add "$f"; fi
  done < <(git ls-files -z)
else
  while IFS= read -r -d '' f; do
    add "${f#./}"
  done < <(find . \( -name .git -o -name node_modules \) -prune -o -type f -print0 | LC_ALL=C sort -z)
fi
if [ ${#all[@]} -eq 0 ]; then
  echo "check-neutral: no files in $(pwd -P)" >&2
  exit 2
fi

found=0
for i in "${!NAMES[@]}"; do
  status=0
  if [ "${LOCKFILES_TOO[$i]}" = yes ]; then
    out=$(grep -n -H -I -E "${FLAGS[$i]}" -e "${REGEXES[$i]}" -- "${all[@]}") || status=$?
  elif [ ${#some[@]} -gt 0 ]; then
    out=$(grep -n -H -I -E "${FLAGS[$i]}" -e "${REGEXES[$i]}" -- "${some[@]}") || status=$?
  else
    continue
  fi
  if [ "$status" -gt 1 ]; then
    echo "check-neutral: grep failed on rule ${NAMES[$i]}" >&2
    exit 2
  fi
  [ "$status" -eq 1 ] && continue
  if [ "${NAMES[$i]}" = author-domain ]; then
    out=$(printf '%s\n' "$out" | awk -v c="$COPYRIGHT" '{ s = $0; while ((k = index(s, c)) > 0) s = substr(s, 1, k - 1) substr(s, k + length(c)); if (tolower(s) ~ /vettor/) print }')
  fi
  if [ "${NAMES[$i]}" = internal-ref ]; then
    out=$(printf '%s\n' "$out" | grep -v -E -e "$INTERNAL_OK" || true)
  fi
  # - a section sign on a line that names an RFC cites a public standard (RFC 5545 section 3.1), not an internal document.
  #   The whole line is dropped, so another reference on that same line goes unseen: the line must hold only the citation.
  if [ "${REGEXES[$i]}" = '§' ]; then
    out=$(printf '%s\n' "$out" | grep -v -E -e '^[^:]*:[0-9]+:.*RFC' || true)
  fi
  [ -z "$out" ] && continue
  printf '%s\n' "$out" | cut -c1-240 | sed "s/^/[${NAMES[$i]}] /"
  found=$((found + $(printf '%s\n' "$out" | wc -l)))
done

if [ "$found" -gt 0 ]; then
  echo "check-neutral: $found finding(s)" >&2
  exit 1
fi
echo "check-neutral: the tree is neutral" >&2
