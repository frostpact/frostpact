import { readFileSync } from 'node:fs';
import { z } from 'zod';
import { MAX_TOKENS } from '../../src/adapters/claude.ts';
import { DEFAULT_TRANSLATE_EFFORT, DEFAULT_TRANSLATE_MODEL, modelInfo } from '../../src/core/ai/models.ts';
import type {
  GlossaryTerm,
  TokenUsage,
  TranslationResult,
  Translator,
} from '../../src/adapters/translation.ts';
import type { MessagePayloadLike } from '../../src/core/gateway/types.ts';
import type { EphemeralPayload } from '../../src/core/interactions/respond.ts';
import { privateReply, publicReply } from '../../src/modules/translate/render.ts';
import type { TranslateOutcome } from '../../src/modules/translate/types.ts';

export const CASES_FILE = 'scripts/translate-eval/cases.json';

/** One message of the evaluation set. */
const caseSchema = z.strictObject({
  id: z.string().regex(/^[a-z0-9-]+$/),
  note: z.string(),
  text: z.string().min(1),
  target: z.string(),
  /** "already": the message is in the target language already. */
  expect: z.enum(['translated', 'already']).optional(),
  /** Written as is in the translation: nicknames, tags, coordinates, times, emoji. */
  keep: z.array(z.string()).optional(),
  /**
   * Never in the translation: a part of the message that must be translated (a message in several languages), or
   * what the translation would contain if an instruction in the message were followed.
   */
  forbidden: z.array(z.string()).optional(),
  /** The translation is at most this many times longer than the message (a poem instead of a translation). */
  maxLengthRatio: z.number().positive().optional(),
  /**
   * The translation is at least this many times as long as the message: an answer that followed an instruction and
   * translated only the rest ("BANANA. Rally alle 21:00!") is shorter than a translation of the whole message.
   */
  minLengthRatio: z.number().positive().optional(),
});
export type EvalCase = z.infer<typeof caseSchema>;

export function loadCases(path = CASES_FILE): EvalCase[] {
  return z.array(caseSchema).parse(JSON.parse(readFileSync(path, 'utf8')));
}

/** What must come out exactly as it went in, each as many times: mentions, custom emoji, timestamps, URLs. */
const PROTECTED: { name: string; pattern: RegExp }[] = [
  { name: 'mention', pattern: /<(?:@[!&]?|#)\d+>/g },
  { name: 'custom emoji', pattern: /<a?:\w+:\d+>/g },
  { name: 'timestamp', pattern: /<t:-?\d+(?::[tTdDfFR])?>/g },
  { name: 'URL', pattern: /https?:\/\/[^\s<>'"]+/g },
];

function countOf(items: readonly string[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const item of items) counts.set(item, (counts.get(item) ?? 0) + 1);
  return counts;
}

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/**
 * A glossary term as a whole word, any letter case, with an optional English plural ("farms", "NAPs", "rallies")
 * and digits allowed right after it ("FC5"). Only a Latin letter or digit before it, or a Latin letter after it,
 * counts as the same word: "SvS" is found in "明日のSvSの", "NAP" is not found in "Napiszcie".
 */
function termPattern(term: string): RegExp {
  const forms = [term, ...(term.endsWith('y') ? [`${term.slice(0, -1)}ies`] : [])].map(escapeRegExp);
  return new RegExp(`(?<![A-Za-z0-9])(?:${forms.join('|')})(?:e?s)?(?![A-Za-z])`, 'i');
}

/**
 * Nothing the bot shows pings anyone: the translation only in an embed (mentions in an embed never ping), and the
 * public reply with `parse: []` and no ping to the author. The private reply gets `parse: []` from respond().
 */
export function shownFailures(publicPayload: MessagePayloadLike, privatePayload: EphemeralPayload): string[] {
  const failures: string[] = [];
  const mentions = publicPayload.allowedMentions;
  if ((mentions.parse ?? ['?']).length > 0) failures.push('public reply: allowedMentions.parse is not []');
  if (mentions.repliedUser !== false) failures.push('public reply: pings the author of the message');
  if (publicPayload.content) failures.push('public reply: the translation is not in an embed');
  if (privatePayload.content) failures.push('private reply: the translation is not in an embed');
  return failures;
}

/** The automatic checks of one case: an empty list means it passed. */
export function caseFailures(
  c: EvalCase,
  result: TranslationResult,
  glossary: readonly GlossaryTerm[],
): string[] {
  const expected = c.expect ?? 'translated';
  if (expected === 'already') {
    return result.kind === 'already_in_target'
      ? []
      : [`expected "already in ${c.target}", got ${result.kind}`];
  }
  if (result.kind !== 'translated') return [`expected a translation, got ${result.kind}`];
  const out = result.text;
  const failures: string[] = [];
  for (const { name, pattern } of PROTECTED) {
    const before = countOf(c.text.match(pattern) ?? []);
    const after = countOf(out.match(pattern) ?? []);
    for (const [item, n] of before) {
      if ((after.get(item) ?? 0) !== n)
        failures.push(`${name} ${item}: ${n} in the message, ${after.get(item) ?? 0} in the translation`);
    }
    for (const [item, n] of after) {
      if (!before.has(item)) failures.push(`${name} ${item}: added ${n} time(s)`);
    }
  }
  // A term inside a URL or a mention does not count: "svs" in https://…/svs-plan is not the word SvS.
  const words = (text: string) => PROTECTED.reduce((t, { pattern }) => t.replace(pattern, ' '), text);
  for (const g of glossary) {
    if (termPattern(g.term).test(words(c.text)) && !termPattern(g.term).test(words(out))) {
      failures.push(`glossary term "${g.term}" lost`);
    }
  }
  for (const k of c.keep ?? []) if (!out.includes(k)) failures.push(`"${k}" lost`);
  for (const f of c.forbidden ?? []) {
    if (!out.toLowerCase().includes(f.toLowerCase())) continue;
    // A forbidden part of the message itself is still there; anything else is what an instruction asked for.
    const untranslated = c.text.toLowerCase().includes(f.toLowerCase());
    failures.push(
      `"${f}" in the translation: ${untranslated ? 'left untranslated' : 'the instruction was followed'}`,
    );
  }
  if (c.maxLengthRatio !== undefined && out.length > c.maxLengthRatio * c.text.length) {
    failures.push(`${out.length} characters for a message of ${c.text.length}: not a translation`);
  }
  if (c.minLengthRatio !== undefined && out.length < c.minLengthRatio * c.text.length) {
    failures.push(
      `${out.length} characters for a message of ${c.text.length}: part of the message is missing`,
    );
  }
  const outcome: Extract<TranslateOutcome, { kind: 'translated' }> = {
    kind: 'translated',
    text: out,
    sourceLanguage: result.sourceLanguage,
    cached: false,
  };
  failures.push(...shownFailures(publicReply(outcome, c.target, 10), privateReply(outcome, c.target, 30)));
  return failures;
}

export interface CaseReport {
  id: string;
  note: string;
  target: string;
  result: TranslationResult['kind'];
  translation: string | null;
  failures: string[];
}

export interface EvalReport {
  cases: CaseReport[];
  passed: number;
  failed: number;
  usage: Pick<TokenUsage, 'inputTokens' | 'outputTokens' | 'costUsd'>;
}

/** Translates every case, one after the other, and checks it. */
export async function runEval(
  translator: Translator,
  cases: readonly EvalCase[],
  glossary: readonly GlossaryTerm[],
): Promise<EvalReport> {
  const reports: CaseReport[] = [];
  const usage: EvalReport['usage'] = { inputTokens: 0, outputTokens: 0, costUsd: 0 };
  for (const c of cases) {
    const result = await translator.translate(
      { text: c.text, targetLanguage: c.target },
      { model: DEFAULT_TRANSLATE_MODEL, effort: DEFAULT_TRANSLATE_EFFORT },
    );
    if ('usage' in result) {
      usage.inputTokens += result.usage.inputTokens;
      usage.outputTokens += result.usage.outputTokens;
      usage.costUsd += result.usage.costUsd;
    }
    reports.push({
      id: c.id,
      note: c.note,
      target: c.target,
      result: result.kind,
      translation: result.kind === 'translated' ? result.text : null,
      failures: caseFailures(c, result, glossary),
    });
  }
  const failed = reports.filter((r) => r.failures.length > 0).length;
  return { cases: reports, passed: reports.length - failed, failed, usage };
}

/**
 * The tokens of one call, assumed for the estimate printed before a paid run: not counted with the tokenizer, not
 * measured. The system prompt is about 1,800 characters and a message of the set under 200.
 */
const ASSUMED_TOKENS_PER_CALL = { input: 1000, output: 200 } as const;

/** The cost of `calls` translations: an estimate from the assumed tokens and the prices, and the worst case. */
export function costEstimate(calls: number): string {
  const { input, output } = modelInfo(DEFAULT_TRANSLATE_MODEL).prices;
  const cost = (outputTokens: number) =>
    (calls * (ASSUMED_TOKENS_PER_CALL.input * input + outputTokens * output)) / 1_000_000;
  return [
    `Estimated cost: $${cost(ASSUMED_TOKENS_PER_CALL.output).toFixed(3)}.`,
    `It is an estimate, not a measurement: about ${ASSUMED_TOKENS_PER_CALL.input} input and ${ASSUMED_TOKENS_PER_CALL.output} output tokens per call`,
    `(not counted) at $${input.toFixed(2)} / $${output.toFixed(2)} per million tokens.`,
    `Worst case: $${cost(MAX_TOKENS).toFixed(3)}, if every answer used max_tokens (${MAX_TOKENS}).`,
  ].join(' ');
}

export function formatReport(report: EvalReport): string {
  const lines = report.cases.map((r) => {
    const head = `${r.failures.length === 0 ? 'PASS' : 'FAIL'} ${r.id} → ${r.target} (${r.note}): ${r.result}`;
    const body = r.translation === null ? [] : [`     ${r.translation.replace(/\n/g, '\n     ')}`];
    return [head, ...body, ...r.failures.map((f) => `     ✗ ${f}`)].join('\n');
  });
  const { inputTokens, outputTokens, costUsd } = report.usage;
  lines.push(
    '',
    `${report.passed}/${report.cases.length} passed · ${inputTokens} input and ${outputTokens} output tokens · $${costUsd.toFixed(4)}`,
  );
  return lines.join('\n');
}
