// Fails when the migrations of this version could break the release before it on the same database. Going back to the
// previous image must keep working, and the previous release skips the migrations it does not know (drizzle applies
// only the migrations newer than the last one applied), so its code runs on the schema they leave.
//   node scripts/check-migrations.ts <tag of the previous release>
// The tag must be in the local repository (git fetch --tags). The rules are in CONTRIBUTING.md, "Migrations".
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

export interface JournalEntry {
  idx: number;
  when: number;
  tag: string;
}

/** How the script reads the repository: a file as the previous release has it, and a file of the work tree. */
export interface Repo {
  shipped(ref: string, path: string): string;
  current(path: string): string;
}

const JOURNAL = 'drizzle/meta/_journal.json';

/** A comment line `-- compatible: <why>` right above a statement: its author says why the previous release still works. */
const ACKNOWLEDGED = /^[ \t]*--[ \t]*compatible:[ \t]*\S/m;

/** The comment lines before the first line of code: the only ones that speak for the statement. */
function leadingComments(statement: string): string {
  const lines = statement.split('\n');
  const first = lines.findIndex((line) => line.trim() !== '' && !line.trim().startsWith('--'));
  return (first === -1 ? lines : lines.slice(0, first)).join('\n');
}

/** A table name, maybe with its schema; the group is the table without quotes. */
const NAME = String.raw`(?:"[^"]+"\.)?"([^"]+)"`;
const CREATE_TABLE = new RegExp(String.raw`^CREATE TABLE (?:IF NOT EXISTS )?${NAME}`, 'i');
const CREATE_UNIQUE_INDEX = new RegExp(String.raw`^CREATE UNIQUE INDEX .*? ON (?:ONLY )?${NAME}`, 'i');
const ALTER_TABLE = new RegExp(String.raw`^ALTER TABLE (?:ONLY )?${NAME} (.*)$`, 'i');

/** The statements of a migration file, split at the breakpoints of drizzle, each with the comment lines above it. */
export function statements(sql: string): string[] {
  return sql
    .split('--> statement-breakpoint')
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

/** A statement without its comment lines, on one line. */
function code(statement: string): string {
  return statement
    .split('\n')
    .filter((line) => !line.trim().startsWith('--'))
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** The code with every string literal and quoted name emptied (`'x'`, `"x"`), so a keyword, a comma or a `;` in them is not seen. */
function bare(statement: string): string {
  return code(statement).replace(/'(?:[^']|'')*'|"(?:[^"]|"")*"/g, (m) =>
    m.startsWith("'") ? "'x'" : '"x"',
  );
}

/** Whether the code holds a `;` before its end: drizzle runs a chunk as one query, so every statement in it runs. */
function holdsSeveral(statement: string): boolean {
  return bare(statement).replace(/;\s*$/, '').includes(';');
}

/** Whether an ALTER TABLE action has a comma outside parentheses: a second action. */
function hasSecondAction(action: string): boolean {
  let depth = 0;
  for (const c of action) {
    if (c === '(') depth++;
    else if (c === ')') depth--;
    else if (c === ',' && depth === 0) return true;
  }
  return false;
}

/** The tables a migration creates. */
export function createdTables(sql: string): string[] {
  return statements(sql).flatMap((s) => {
    const table = CREATE_TABLE.exec(code(s))?.[1];
    return table === undefined ? [] : [table];
  });
}

/**
 * Whether a statement only adds to the schema: a table, an index, a type or a value of a type, a column that is nullable
 * or has a default, a default, `DROP NOT NULL`, rows written or updated, and anything on a table that the new
 * migrations create. A unique index or a constraint on an existing table can refuse what the previous release writes.
 */
export function isAddition(statement: string, newTables: ReadonlySet<string>): boolean {
  if (holdsSeveral(statement)) return false;
  const s = code(statement);
  const b = bare(statement);
  if (CREATE_TABLE.test(s) || /^CREATE INDEX /i.test(s)) return true;
  if (/^CREATE TYPE /i.test(s) || /^ALTER TYPE .* ADD VALUE /i.test(s)) return true;
  if (/^(UPDATE|INSERT INTO) /i.test(s)) return true;
  const unique = CREATE_UNIQUE_INDEX.exec(s)?.[1];
  if (unique !== undefined) return newTables.has(unique);
  const table = ALTER_TABLE.exec(s)?.[1];
  const action = ALTER_TABLE.exec(b)?.[2];
  if (table === undefined || action === undefined) return false;
  if (newTables.has(table)) return true;
  // One action per statement, as drizzle writes them: a second one could be anything.
  if (hasSecondAction(action)) return false;
  if (/^ADD COLUMN /i.test(action)) return /\bDEFAULT\b/i.test(action) || !/\bNOT NULL\b/i.test(action);
  return /^ALTER COLUMN "[^"]+" (DROP NOT NULL|SET DEFAULT )/i.test(action);
}

const short = (s: string): string => (s.length > 100 ? `${s.slice(0, 97)}...` : s);

/** The statements of a new migration that do more than add, except those marked compatible. */
export function statementProblems(tag: string, sql: string, newTables: ReadonlySet<string>): string[] {
  return statements(sql).flatMap((s) => {
    if (holdsSeveral(s))
      return [
        `${tag}: ${short(code(s))} holds more than one statement: put "--> statement-breakpoint" between them`,
      ];
    if (isAddition(s, newTables) || ACKNOWLEDGED.test(leadingComments(s))) return [];
    return [
      `${tag}: ${short(code(s))} does more than add: split it over two releases, or put ` +
        '"-- compatible: <why>" on the line above it',
    ];
  });
}

/**
 * The journal since the previous release: its migrations stay as they were, in the same place, and every new one is newer
 * than the ones before it, or drizzle skips it on a database that already has a newer one.
 */
export function journalProblems(
  previous: string,
  shipped: readonly JournalEntry[],
  current: readonly JournalEntry[],
): string[] {
  const problems: string[] = [];
  shipped.forEach((entry, i) => {
    const now = current[i];
    if (now?.tag !== entry.tag || now.when !== entry.when)
      problems.push(`${entry.tag}: shipped in ${previous}, changed or moved in the journal`);
  });
  let newest = shipped.at(-1)?.when ?? 0;
  for (const entry of current.slice(shipped.length)) {
    if (entry.when <= newest)
      problems.push(
        `${entry.tag}: older than a migration before it, so drizzle skips it on a database that has that one: ` +
          'generate it again',
      );
    newest = Math.max(newest, entry.when);
  }
  return problems;
}

const journal = (text: string): JournalEntry[] => (JSON.parse(text) as { entries: JournalEntry[] }).entries;

/** A file, or undefined when it cannot be read. */
function attempt(read: () => string): string | undefined {
  try {
    return read();
  } catch {
    return undefined;
  }
}

const gitRepo: Repo = {
  shipped: (ref, path) =>
    execFileSync('git', ['show', `${ref}:${path}`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }),
  current: (path) => readFileSync(path, 'utf8'),
};

export function main(
  args: readonly string[],
  repo: Repo = gitRepo,
  out: Pick<NodeJS.WriteStream, 'write'> = process.stdout,
  err: Pick<NodeJS.WriteStream, 'write'> = process.stderr,
): number {
  const previous = args[0];
  if (args.length !== 1 || previous === undefined || previous === '') {
    err.write('usage: node scripts/check-migrations.ts <tag of the previous release>\n');
    return 2;
  }
  const shippedJournal = attempt(() => repo.shipped(previous, JOURNAL));
  if (shippedJournal === undefined) {
    err.write(`check-migrations: cannot read ${JOURNAL} of ${previous}: is the tag in this repository?\n`);
    return 2;
  }
  const shipped = journal(shippedJournal);
  const current = journal(repo.current(JOURNAL));
  const problems = journalProblems(previous, shipped, current);
  const shippedTables = new Set<string>();
  for (const entry of shipped) {
    const path = `drizzle/${entry.tag}.sql`;
    const text = repo.shipped(previous, path);
    for (const table of createdTables(text)) shippedTables.add(table);
    if (attempt(() => repo.current(path)) !== text)
      problems.push(`${entry.tag}: shipped in ${previous}, edited or removed since`);
  }
  const added = current
    .slice(shipped.length)
    .map((e) => ({ tag: e.tag, sql: repo.current(`drizzle/${e.tag}.sql`) }));
  // A table that a shipped migration created is not new, even when a new one says CREATE TABLE IF NOT EXISTS.
  const newTables = new Set(
    added.flatMap((m) => createdTables(m.sql)).filter((table) => !shippedTables.has(table)),
  );
  for (const m of added) problems.push(...statementProblems(m.tag, m.sql, newTables));
  if (problems.length > 0) {
    for (const p of problems) err.write(`${p}\n`);
    err.write(`check-migrations: ${problems.length} problem(s) since ${previous}\n`);
    return 1;
  }
  out.write(`check-migrations: ${added.length} new migration(s) since ${previous}, and they only add\n`);
  return 0;
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));
