import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { z } from 'zod';
import type { GlossaryTerm } from '../../adapters/translation.ts';

export const TRANSLATE_FILE = 'translate.yaml';

/** An English language name, as the model reads it and the cache stores it: "Italian", "Brazilian Portuguese". */
export const LANGUAGE_NAME = /^[A-Z][A-Za-z ()-]{1,39}$/;
/** A country flag (two regional indicators) or a subdivision flag such as England's. */
const FLAG = /^(?:\p{Regional_Indicator}{2}|\u{1F3F4}[\u{E0061}-\u{E007A}]+\u{E007F})$/u;

export interface TranslateConfig {
  /** Flag emoji → English name of the language. */
  flags: ReadonlyMap<string, string>;
  /** Game words the translation keeps as written. */
  glossary: readonly GlossaryTerm[];
}

const fileSchema = z.strictObject({
  version: z.literal(1),
  flags: z
    // A key that is not a flag is reported as "Invalid key in record".
    .record(
      z.string().regex(FLAG),
      z.string().regex(LANGUAGE_NAME, 'languages are English names, e.g. "Italian"'),
    )
    .refine((flags) => Object.keys(flags).length > 0, 'at least one flag'),
  glossary: z
    .array(
      z.strictObject({
        term: z.string().trim().min(1).max(40),
        meaning: z.string().trim().min(1).max(100).optional(),
      }),
    )
    .max(60),
});

export function parseTranslateConfig(source: string): TranslateConfig {
  let raw: unknown;
  try {
    raw = parse(source);
  } catch (err) {
    throw new Error(`Invalid translate config: ${err instanceof Error ? err.message : String(err)}`);
  }
  const result = fileSchema.safeParse(raw);
  if (!result.success) {
    const details = result.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`Invalid translate config: ${details}`);
  }
  const terms = result.data.glossary.map((g) => g.term.toLowerCase());
  const duplicate = terms.find((t, i) => terms.indexOf(t) !== i);
  if (duplicate) throw new Error(`Invalid translate config: glossary term "${duplicate}" is listed twice`);
  return {
    flags: new Map(Object.entries(result.data.flags)),
    glossary: result.data.glossary.map((g) => ({ term: g.term, meaning: g.meaning ?? null })),
  };
}

/** Read once at startup: a broken file stops the bot, like the server template. */
export function loadTranslateConfig(configDir: string): TranslateConfig {
  return parseTranslateConfig(readFileSync(join(configDir, TRANSLATE_FILE), 'utf8'));
}
