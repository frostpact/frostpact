// Translates the 26 messages of scripts/translate-eval/cases.json with the real model
// and checks them. It costs money: without --run it only prints the cost, estimated from assumed token counts and the
// prices (costEstimate), and the worst case.
//   node --env-file=.env scripts/translate-eval.ts --run
import { ClaudeTranslator } from '../src/adapters/claude.ts';
import { DEFAULT_TRANSLATE_MODEL } from '../src/core/ai/models.ts';
import { createLogger } from '../src/core/logger.ts';
import { loadTranslateConfig } from '../src/modules/translate/translateConfig.ts';
import { costEstimate, formatReport, loadCases, runEval } from './translate-eval/evaluate.ts';

const cases = loadCases();
if (!process.argv.includes('--run')) {
  console.log(
    `${cases.length} messages, one call each to ${DEFAULT_TRANSLATE_MODEL}. ${costEstimate(cases.length)}`,
  );
  console.log('To run it: node --env-file=.env scripts/translate-eval.ts --run');
  process.exit(0);
}
const apiKey = process.env.ANTHROPIC_API_KEY;
if (!apiKey) {
  console.error('ANTHROPIC_API_KEY is not set: node --env-file=.env scripts/translate-eval.ts --run');
  process.exit(1);
}
const { glossary } = loadTranslateConfig(process.env.CONFIG_DIR ?? 'config');
const translator = new ClaudeTranslator({ apiKey, glossary, logger: createLogger('warn') });
const report = await runEval(translator, cases, glossary);
console.log(formatReport(report));
process.exit(report.failed === 0 ? 0 : 1);
