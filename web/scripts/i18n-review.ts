// The texts of the portal in one language, for the review of a native speaker: one TSV row
// per key, the web and the server, with the English next to it and an empty column for the comment.
//   node web/scripts/i18n-review.ts ru > portal-ru.tsv
import { de } from '../src/portal/i18n/de.ts';
import { en } from '../src/portal/i18n/en.ts';
import { es } from '../src/portal/i18n/es.ts';
import { fr } from '../src/portal/i18n/fr.ts';
import { it } from '../src/portal/i18n/it.ts';
import { ptBR } from '../src/portal/i18n/pt-BR.ts';
import { ru } from '../src/portal/i18n/ru.ts';
import { tr } from '../src/portal/i18n/tr.ts';
import { zhCN } from '../src/portal/i18n/zh-CN.ts';
import { serverDe } from '../../src/modules/portal/i18n/de.ts';
import { serverEn } from '../../src/modules/portal/i18n/en.ts';
import { serverEs } from '../../src/modules/portal/i18n/es.ts';
import { serverFr } from '../../src/modules/portal/i18n/fr.ts';
import { serverIt } from '../../src/modules/portal/i18n/it.ts';
import { serverPtBR } from '../../src/modules/portal/i18n/pt-BR.ts';
import { serverRu } from '../../src/modules/portal/i18n/ru.ts';
import { serverTr } from '../../src/modules/portal/i18n/tr.ts';
import { serverZhCN } from '../../src/modules/portal/i18n/zh-CN.ts';

type Entry = string | Readonly<Record<string, string>>;
type Texts = Readonly<Record<string, Entry>>;

const LANGUAGES: Record<string, { web: Texts; server: Texts }> = {
  ru: { web: ru, server: serverRu },
  tr: { web: tr, server: serverTr },
  'zh-CN': { web: zhCN, server: serverZhCN },
  de: { web: de, server: serverDe },
  fr: { web: fr, server: serverFr },
  es: { web: es, server: serverEs },
  'pt-BR': { web: ptBR, server: serverPtBR },
  it: { web: it, server: serverIt },
};

const lang = process.argv[2] ?? '';
const target = LANGUAGES[lang];
if (!target) {
  console.error(`usage: node web/scripts/i18n-review.ts ${Object.keys(LANGUAGES).join('|')}`);
  process.exit(1);
}

/** A text, or the forms of a plural as "one: … | other: …"; no tab nor line break reaches the file. */
const cell = (entry: Entry | undefined): string =>
  (entry === undefined
    ? ''
    : typeof entry === 'string'
      ? entry
      : Object.entries(entry)
          .map(([form, text]) => `${form}: ${text}`)
          .join(' | ')
  ).replace(/[\t\r\n]+/g, ' ');

const rows = [['where', 'key', 'English', lang, 'comment'].join('\t')];
for (const [where, source, translated] of [
  ['web', en as Texts, target.web],
  ['server', serverEn as Texts, target.server],
] as const) {
  for (const key of Object.keys(source))
    rows.push([where, key, cell(source[key]), cell(translated[key]), ''].join('\t'));
}
console.log(rows.join('\n'));
