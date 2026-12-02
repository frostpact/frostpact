/**
 * The markdown of Discord as nodes. There is no node for HTML: what is not a rule stays text,
 * and the renderer builds React elements only, so nothing of a message can become markup. Links only http(s).
 */
export type MdNode =
  | { t: 'text'; v: string }
  | { t: 'br' }
  | { t: 'b' | 'i' | 'u' | 's' | 'spoiler'; c: MdNode[] }
  | { t: 'code'; v: string }
  | { t: 'codeblock'; lang: string | null; v: string }
  | { t: 'quote'; c: MdNode[] }
  | { t: 'heading'; level: 1 | 2 | 3; c: MdNode[] }
  | { t: 'subtext'; c: MdNode[] }
  | { t: 'link'; href: string; c: MdNode[] }
  | { t: 'user'; id: string }
  | { t: 'role'; id: string }
  | { t: 'channel'; id: string }
  | { t: 'everyone' | 'here' }
  | { t: 'emoji'; id: string; name: string; animated: boolean }
  | { t: 'time'; at: number; style: string };

const SAFE_URL = /^https?:\/\/[^\s<>"]+$/i;
const DELIMS: readonly [string, 'b' | 'u' | 's' | 'spoiler' | 'i'][] = [
  ['**', 'b'],
  ['__', 'u'],
  ['~~', 's'],
  ['||', 'spoiler'],
  ['*', 'i'],
  ['_', 'i'],
];
/** A token may refuse its match (a timestamp `Date` cannot hold): the text stays text. */
const TOKENS: readonly [RegExp, (m: RegExpExecArray) => MdNode | null][] = [
  [/^<@!?(\d{17,20})>/, (m) => ({ t: 'user', id: m[1]! })],
  [/^<@&(\d{17,20})>/, (m) => ({ t: 'role', id: m[1]! })],
  [/^<#(\d{17,20})>/, (m) => ({ t: 'channel', id: m[1]! })],
  [/^<(a?):(\w{2,32}):(\d{17,20})>/, (m) => ({ t: 'emoji', animated: m[1] === 'a', name: m[2]!, id: m[3]! })],
  [
    /^<t:(-?\d{1,13})(?::([tTdDfFR]))?>/,
    (m) => {
      const at = Number(m[1]);
      return Number.isFinite(new Date(at * 1000).getTime()) ? { t: 'time', at, style: m[2] ?? 'f' } : null;
    },
  ],
  [/^@everyone\b/, () => ({ t: 'everyone' })],
  [/^@here\b/, () => ({ t: 'here' })],
  [/^<(https?:\/\/[^\s<>"]+)>/i, (m) => ({ t: 'link', href: m[1]!, c: [{ t: 'text', v: m[1]! }] })],
  [
    /^https?:\/\/[^\s<>"]*[^\s<>".,:;!?'")\]]/i,
    (m) => ({ t: 'link', href: m[0], c: [{ t: 'text', v: m[0] }] }),
  ],
];

function pushText(out: MdNode[], v: string): void {
  const last = out.at(-1);
  if (last?.t === 'text') last.v += v;
  else out.push({ t: 'text', v });
}

/** `plain`: the text of a masked link, where URLs and links are not read (a link never holds a link). */
export function parseInline(src: string, depth = 0, plain = false): MdNode[] {
  const out: MdNode[] = [];
  let i = 0;
  while (i < src.length) {
    const rest = src.slice(i);
    const ch = src[i]!;
    if (ch === '\\' && i + 1 < src.length && /[\\*_~|`>#\-[\]()<@:]/.test(src[i + 1]!)) {
      pushText(out, src[i + 1]!);
      i += 2;
      continue;
    }
    if (ch === '\n') {
      out.push({ t: 'br' });
      i++;
      continue;
    }
    if (ch === '`') {
      const fence = rest.startsWith('``') ? '``' : '`';
      const end = src.indexOf(fence, i + fence.length);
      if (end > i + fence.length) {
        out.push({ t: 'code', v: src.slice(i + fence.length, end) });
        i = end + fence.length;
        continue;
      }
    }
    let matched = false;
    for (const [re, make] of TOKENS) {
      const m = re.exec(rest);
      const node = m && make(m);
      if (!m || !node || (plain && node.t === 'link')) continue;
      out.push(node);
      i += m[0].length;
      matched = true;
      break;
    }
    if (matched) continue;
    if (ch === '[' && !plain) {
      const m = /^\[([^\]\n]{1,256})\]\((https?:\/\/[^\s)<>"]+)\)/i.exec(rest);
      if (m && SAFE_URL.test(m[2]!)) {
        out.push({ t: 'link', href: m[2]!, c: parseInline(m[1]!, depth + 1, true) });
        i += m[0].length;
        continue;
      }
    }
    const styled = depth < 8 ? styledAt(src, i, rest, depth, plain) : null;
    if (styled) {
      out.push(styled.node);
      i += styled.length;
      continue;
    }
    pushText(out, ch);
    i++;
  }
  return out;
}

/** **bold**, __underline__, ~~strike~~, ||spoiler||, *italic*, _italic_ (not inside a word): the nearest close. */
function styledAt(
  src: string,
  i: number,
  rest: string,
  depth: number,
  plain: boolean,
): { node: MdNode; length: number } | null {
  for (const [d, t] of DELIMS) {
    if (!rest.startsWith(d)) continue;
    const inner = rest.slice(d.length);
    if (inner.length === 0 || /^\s/.test(inner)) continue;
    if (d === '_' && i > 0 && /\w/.test(src[i - 1]!)) continue;
    for (let j = d.length; j <= rest.length - d.length; j++) {
      if (!rest.startsWith(d, j) || /\s/.test(rest[j - 1]!)) continue;
      if (d.length === 1 && rest[j + 1] === d) {
        j++;
        continue;
      }
      if (d === '_' && /\w/.test(rest[j + 1] ?? '')) continue;
      if (j === d.length) break;
      return { node: { t, c: parseInline(rest.slice(d.length, j), depth + 1, plain) }, length: j + d.length };
    }
  }
  return null;
}

export function parseMarkdown(src: string): MdNode[] {
  const out: MdNode[] = [];
  const lines = src.replaceAll('\r\n', '\n').split('\n');
  let para: string[] = [];
  const flush = () => {
    if (para.length === 0) return;
    const last = out.at(-1);
    if (last !== undefined && last.t !== 'codeblock' && last.t !== 'quote') out.push({ t: 'br' });
    out.push(...parseInline(para.join('\n')));
    para = [];
  };
  for (let n = 0; n < lines.length; n++) {
    const line = lines[n]!;
    if (line.startsWith('```')) {
      const oneLine = /^```(.*)```\s*$/.exec(line);
      if (oneLine) {
        flush();
        out.push({ t: 'codeblock', lang: null, v: oneLine[1]! });
        continue;
      }
      const close = lines.findIndex((l, k) => k > n && l.trimEnd().endsWith('```'));
      if (close !== -1) {
        flush();
        const fence = /^```([\w+-]{0,20})\s*$/.exec(line);
        const body = [
          ...(fence ? [] : [line.slice(3)]),
          ...lines.slice(n + 1, close),
          lines[close]!.trimEnd().slice(0, -3),
        ];
        if (body.at(-1) === '') body.pop();
        out.push({ t: 'codeblock', lang: fence?.[1] || null, v: body.join('\n') });
        n = close;
        continue;
      }
    }
    if (line.startsWith('>>> ')) {
      flush();
      out.push({ t: 'quote', c: parseInline([line.slice(4), ...lines.slice(n + 1)].join('\n')) });
      break;
    }
    if (line.startsWith('> ') || line === '>') {
      flush();
      out.push({ t: 'quote', c: parseInline(line.slice(2)) });
      continue;
    }
    const heading = /^(#{1,3}) (.+)$/.exec(line);
    if (heading) {
      flush();
      out.push({ t: 'heading', level: heading[1]!.length as 1 | 2 | 3, c: parseInline(heading[2]!) });
      continue;
    }
    if (line.startsWith('-# ')) {
      flush();
      out.push({ t: 'subtext', c: parseInline(line.slice(3)) });
      continue;
    }
    para.push(line);
  }
  flush();
  return out;
}
