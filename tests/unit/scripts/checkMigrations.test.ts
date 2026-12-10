import { describe, expect, it } from 'vitest';
import {
  createdTables,
  isAddition,
  journalProblems,
  main,
  statementProblems,
  statements,
  type JournalEntry,
  type Repo,
} from '../../../scripts/check-migrations.ts';

const NONE: ReadonlySet<string> = new Set();
const BREAK = '--> statement-breakpoint';

function sink() {
  const chunks: string[] = [];
  return { write: (s: string) => (chunks.push(s), true), text: () => chunks.join('') };
}

const entry = (idx: number, when: number, tag: string): JournalEntry => ({ idx, when, tag });
const journalOf = (...entries: JournalEntry[]): string => JSON.stringify({ version: '7', entries });

/** A repository with the files of the previous release and of the work tree. */
function repo(shipped: Record<string, string>, current: Record<string, string>): Repo {
  const read = (files: Record<string, string>, path: string): string => {
    const text = files[path];
    if (text === undefined) throw new Error(`no ${path}`);
    return text;
  };
  return { shipped: (_ref, path) => read(shipped, path), current: (path) => read(current, path) };
}

describe('scripts/check-migrations.ts', () => {
  it('splits a migration at the breakpoints of drizzle, with the comment lines above each statement', () => {
    const sql = `CREATE TABLE "a" ("id" text);${BREAK}\n-- compatible: why\nALTER TABLE "b" DROP COLUMN "c";${BREAK}\n`;
    expect(statements(sql)).toEqual([
      'CREATE TABLE "a" ("id" text);',
      '-- compatible: why\nALTER TABLE "b" DROP COLUMN "c";',
    ]);
  });

  it('finds the tables a migration creates', () => {
    const sql = `CREATE TABLE "a" (\n\t"id" text\n);${BREAK}\nCREATE TABLE IF NOT EXISTS "public"."b" ("id" text);${BREAK}\nCREATE INDEX "i" ON "c" ("id");`;
    expect(createdTables(sql)).toEqual(['a', 'b']);
  });

  it.each([
    'CREATE TABLE "a" (\n\t"id" text PRIMARY KEY NOT NULL\n);',
    'CREATE INDEX "a_b" ON "a" USING btree ("b");',
    'CREATE TYPE "public"."mood" AS ENUM(\'calm\', \'busy\');',
    'ALTER TYPE "public"."mood" ADD VALUE \'quiet\';',
    'ALTER TABLE "a" ADD COLUMN "b" text;',
    'ALTER TABLE "a" ADD COLUMN "b" boolean DEFAULT false NOT NULL;',
    'ALTER TABLE "a" ALTER COLUMN "b" DROP NOT NULL;',
    'ALTER TABLE "a" ALTER COLUMN "b" SET DEFAULT 0;',
    'UPDATE "a" SET "b" = 1 WHERE "b" IS NULL;',
    'INSERT INTO "a" ("id") VALUES (1);',
    // On a table the new migrations create, the previous release writes nothing.
    'CREATE UNIQUE INDEX "n_b" ON "n" USING btree ("b");',
    'ALTER TABLE "n" ADD CONSTRAINT "n_a_fk" FOREIGN KEY ("a") REFERENCES "public"."a"("id");',
    'ALTER TABLE "n" ADD COLUMN "c" text NOT NULL;',
  ])('takes %s as an addition', (statement) => {
    expect(isAddition(statement, new Set(['n']))).toBe(true);
  });

  it.each([
    'DROP TABLE "a";',
    'ALTER TABLE "a" DROP COLUMN "b";',
    'ALTER TABLE "a" RENAME COLUMN "b" TO "c";',
    'ALTER TABLE "a" RENAME TO "b";',
    'ALTER TABLE "a" ALTER COLUMN "b" SET DATA TYPE integer;',
    'ALTER TABLE "a" ALTER COLUMN "b" SET NOT NULL;',
    'ALTER TABLE "a" ALTER COLUMN "b" DROP DEFAULT;',
    'ALTER TABLE "a" ADD COLUMN "b" text NOT NULL;',
    'ALTER TABLE "a" ADD CONSTRAINT "a_b" CHECK ("a"."b" in (\'x\'));',
    'ALTER TABLE "a" DROP CONSTRAINT "a_pkey";',
    'CREATE UNIQUE INDEX "a_b" ON "a" USING btree ("b");',
    'DROP INDEX "a_b";',
    'DELETE FROM "a";',
    'ALTER TABLE "a" ADD COLUMN "b" text DEFAULT \'x\', DROP COLUMN "c";',
    // Another action after the first one, whatever it is.
    'ALTER TABLE "a" ADD COLUMN "k" text, SET UNLOGGED;',
    // A keyword inside a name or a literal is not the keyword.
    'ALTER TABLE "a" ADD COLUMN "default" text NOT NULL;',
    'ALTER TABLE "a" ADD COLUMN "b" text NOT NULL COMMENT \'default\';',
    // More than one statement in a chunk: drizzle runs all of them.
    'UPDATE "a" SET "x" = 1;\nALTER TABLE "donations" DROP COLUMN "amount";',
    'CREATE TABLE "n" ("id" text);\nDROP TABLE "donations";',
    'ALTER TABLE "n" ADD COLUMN "c" text;\nDROP TABLE "donations";',
  ])('does not take %s as an addition', (statement) => {
    expect(isAddition(statement, new Set(['n']))).toBe(false);
  });

  it('reports every statement that does more than add, unless a comment above it says why it is compatible', () => {
    const sql = [
      'ALTER TABLE "a" ADD COLUMN "b" text;',
      'ALTER TABLE "a" DROP COLUMN "c";',
      '-- compatible: the check allows every value it allowed before\nALTER TABLE "a" DROP CONSTRAINT "a_kind";',
      '-- compatible:\nALTER TABLE "a" ALTER COLUMN "d" SET NOT NULL;',
    ].join(`${BREAK}\n`);
    expect(statementProblems('0030_x', sql, NONE)).toEqual([
      '0030_x: ALTER TABLE "a" DROP COLUMN "c"; does more than add: split it over two releases, or put ' +
        '"-- compatible: <why>" on the line above it',
      '0030_x: ALTER TABLE "a" ALTER COLUMN "d" SET NOT NULL; does more than add: split it over two releases, or ' +
        'put "-- compatible: <why>" on the line above it',
    ]);
  });

  it('takes a comma or a semicolon inside a literal, a name or parentheses as part of one action', () => {
    expect(isAddition('ALTER TABLE "a" ADD COLUMN "b" text DEFAULT \'x, y; z\';', NONE)).toBe(true);
    expect(isAddition('ALTER TABLE "a" ADD COLUMN "b, c" numeric(10, 2);', NONE)).toBe(true);
    expect(isAddition('UPDATE "a" SET "b" = \'it\'\'s; fine\';', NONE)).toBe(true);
  });

  it('reports a chunk of several statements, even with a compatible comment above it', () => {
    const sql = '-- compatible: why\nUPDATE "a" SET "x" = 1;\nALTER TABLE "donations" DROP COLUMN "amount";';
    expect(statementProblems('0030_x', sql, NONE)).toEqual([
      '0030_x: UPDATE "a" SET "x" = 1; ALTER TABLE "donations" DROP COLUMN "amount"; holds more than one ' +
        'statement: put "--> statement-breakpoint" between them',
    ]);
  });

  it('counts a compatible comment only when it is above the statement, not after it', () => {
    const sql = 'ALTER TABLE "a" DROP COLUMN "c";\n-- compatible: too late';
    expect(statementProblems('0030_x', sql, NONE)).toHaveLength(1);
    const above = '-- note\n-- compatible: why\nALTER TABLE "a" DROP COLUMN "c";';
    expect(statementProblems('0030_x', above, NONE)).toEqual([]);
  });

  it('accepts a journal that keeps the shipped migrations and adds newer ones', () => {
    const shipped = [entry(0, 100, '0000_a'), entry(1, 200, '0001_b')];
    expect(
      journalProblems('v1.0.0', shipped, [...shipped, entry(2, 300, '0002_c'), entry(3, 400, '0003_d')]),
    ).toEqual([]);
  });

  it('reports a shipped migration changed, moved or removed in the journal', () => {
    const shipped = [entry(0, 100, '0000_a'), entry(1, 200, '0001_b'), entry(2, 300, '0002_c')];
    expect(journalProblems('v1.0.0', shipped, [entry(0, 100, '0000_a'), entry(1, 250, '0001_b')])).toEqual([
      '0001_b: shipped in v1.0.0, changed or moved in the journal',
      '0002_c: shipped in v1.0.0, changed or moved in the journal',
    ]);
  });

  it('reports a new migration that is not newer than every migration before it', () => {
    const shipped = [entry(0, 100, '0000_a'), entry(1, 200, '0001_b')];
    const current = [...shipped, entry(2, 150, '0002_c'), entry(3, 400, '0003_d'), entry(4, 300, '0004_e')];
    const why =
      'older than a migration before it, so drizzle skips it on a database that has that one: generate it again';
    expect(journalProblems('v1.0.0', shipped, current)).toEqual([`0002_c: ${why}`, `0004_e: ${why}`]);
  });

  describe('main', () => {
    const shippedFiles = {
      'drizzle/meta/_journal.json': journalOf(entry(0, 100, '0000_a')),
      'drizzle/0000_a.sql': 'CREATE TABLE "a" ("id" text);',
    };

    it('passes when the new migrations only add', () => {
      const current = {
        'drizzle/meta/_journal.json': journalOf(entry(0, 100, '0000_a'), entry(1, 200, '0001_b')),
        'drizzle/0000_a.sql': 'CREATE TABLE "a" ("id" text);',
        'drizzle/0001_b.sql': `CREATE TABLE "b" ("id" text);${BREAK}\nALTER TABLE "b" ADD CONSTRAINT "b_a" FOREIGN KEY ("id") REFERENCES "public"."a"("id");`,
      };
      const out = sink();
      const err = sink();
      expect(main(['v1.0.0'], repo(shippedFiles, current), out, err)).toBe(0);
      expect(out.text()).toBe('check-migrations: 1 new migration(s) since v1.0.0, and they only add\n');
      expect(err.text()).toBe('');
    });

    it('fails on a shipped migration edited, and on a new statement that does more than add', () => {
      const current = {
        'drizzle/meta/_journal.json': journalOf(entry(0, 100, '0000_a'), entry(1, 200, '0001_b')),
        'drizzle/0000_a.sql': 'CREATE TABLE "a" ("id" text, "x" text);',
        'drizzle/0001_b.sql': 'ALTER TABLE "a" DROP COLUMN "id";',
      };
      const out = sink();
      const err = sink();
      expect(main(['v1.0.0'], repo(shippedFiles, current), out, err)).toBe(1);
      expect(err.text().split('\n')).toEqual([
        '0000_a: shipped in v1.0.0, edited or removed since',
        '0001_b: ALTER TABLE "a" DROP COLUMN "id"; does more than add: split it over two releases, or put ' +
          '"-- compatible: <why>" on the line above it',
        'check-migrations: 2 problem(s) since v1.0.0',
        '',
      ]);
      expect(out.text()).toBe('');
    });

    it('does not take a table as new because a new migration creates it again with IF NOT EXISTS', () => {
      const current = {
        'drizzle/meta/_journal.json': journalOf(entry(0, 100, '0000_a'), entry(1, 200, '0001_b')),
        'drizzle/0000_a.sql': 'CREATE TABLE "a" ("id" text);',
        'drizzle/0001_b.sql': `CREATE TABLE IF NOT EXISTS "a" ("id" text);${BREAK}\nALTER TABLE "a" ADD COLUMN "z" text NOT NULL;`,
      };
      const err = sink();
      expect(main(['v1.0.0'], repo(shippedFiles, current), sink(), err)).toBe(1);
      expect(err.text()).toContain(
        '0001_b: ALTER TABLE "a" ADD COLUMN "z" text NOT NULL; does more than add',
      );
    });

    it('fails on a shipped migration removed', () => {
      const current = { 'drizzle/meta/_journal.json': journalOf(entry(0, 100, '0000_a')) };
      const err = sink();
      expect(main(['v1.0.0'], repo(shippedFiles, current), sink(), err)).toBe(1);
      expect(err.text()).toContain('0000_a: shipped in v1.0.0, edited or removed since\n');
    });

    it('needs exactly one tag, and the tag in the repository', () => {
      const err = sink();
      expect(main([], repo(shippedFiles, shippedFiles), sink(), err)).toBe(2);
      expect(main(['v1.0.0', 'v2.0.0'], repo(shippedFiles, shippedFiles), sink(), err)).toBe(2);
      expect(main(['v9.9.9'], repo({}, shippedFiles), sink(), err)).toBe(2);
      expect(err.text().split('\n')).toEqual([
        'usage: node scripts/check-migrations.ts <tag of the previous release>',
        'usage: node scripts/check-migrations.ts <tag of the previous release>',
        'check-migrations: cannot read drizzle/meta/_journal.json of v9.9.9: is the tag in this repository?',
        '',
      ]);
    });
  });
});
