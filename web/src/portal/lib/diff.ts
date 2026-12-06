/** A piece of a text compared with another: kept, added or removed. */
export type DiffPart = { kind: 'same' | 'added' | 'removed'; text: string };

/** Words and the spaces between them (new lines included), so a text is rebuilt by joining its tokens. */
function tokens(text: string): string[] {
  return text.split(/(\s+)/).filter((t) => t !== '');
}

function push(parts: DiffPart[], kind: DiffPart['kind'], text: string): void {
  const last = parts.at(-1);
  if (last?.kind === kind) last.text += text;
  else parts.push({ kind, text });
}

/**
 * The words of `b` against those of `a`, with the longest common subsequence: a message has at most 2,000
 * characters (some hundreds of tokens), so the table stays small. Removed parts come before added ones.
 */
export function diffWords(a: string, b: string): DiffPart[] {
  const x = tokens(a);
  const y = tokens(b);
  const rows = x.length + 1;
  const cols = y.length + 1;
  const lcs = new Uint16Array(rows * cols);
  for (let i = x.length - 1; i >= 0; i--) {
    for (let j = y.length - 1; j >= 0; j--) {
      lcs[i * cols + j] =
        x[i] === y[j]
          ? lcs[(i + 1) * cols + j + 1]! + 1
          : Math.max(lcs[(i + 1) * cols + j]!, lcs[i * cols + j + 1]!);
    }
  }
  const parts: DiffPart[] = [];
  let i = 0;
  let j = 0;
  while (i < x.length && j < y.length) {
    if (x[i] === y[j]) {
      push(parts, 'same', x[i]!);
      i++;
      j++;
    } else if (lcs[(i + 1) * cols + j]! >= lcs[i * cols + j + 1]!) {
      push(parts, 'removed', x[i++]!);
    } else {
      push(parts, 'added', y[j++]!);
    }
  }
  while (i < x.length) push(parts, 'removed', x[i++]!);
  while (j < y.length) push(parts, 'added', y[j++]!);
  return parts;
}

export type MessageChange =
  | { kind: 'same'; text: string }
  | { kind: 'changed'; parts: DiffPart[] }
  | { kind: 'added'; text: string }
  | { kind: 'removed'; text: string };

/** The messages of a post before and after an update, by position, as Save writes them; trailing spaces do not count. */
export function messageChanges(before: readonly string[], after: readonly string[]): MessageChange[] {
  const out: MessageChange[] = [];
  for (let n = 0; n < Math.max(before.length, after.length); n++) {
    const old = before[n];
    const now = after[n];
    if (old === undefined) out.push({ kind: 'added', text: now ?? '' });
    else if (now === undefined) out.push({ kind: 'removed', text: old });
    else if (old.trimEnd() === now.trimEnd()) out.push({ kind: 'same', text: now });
    else out.push({ kind: 'changed', parts: diffWords(old.trimEnd(), now.trimEnd()) });
  }
  return out;
}
