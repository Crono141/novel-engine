/**
 * Forgiving text matching for the Edit tool.
 *
 * Local models often copy a passage almost, but not exactly: a curly quote
 * becomes a straight one, an em dash becomes "--", a trailing space or a blank
 * line goes missing. An exact `indexOf` then fails and the edit is lost. This
 * module finds the passage while ignoring those differences, and, when even
 * that fails, points the model at the closest passage so it can retry.
 */

import { latexSymbolsToUnicode } from '@domain/latexSymbols';

/** One character of the normalized text and the original span it came from. */
interface Mapped {
  text: string;
  /** For each normalized char: [start, end) in the original string. */
  spans: Array<[number, number]>;
}

const SINGLE_QUOTES = new Set(['‘', '’', '‚', '‛', '′', '`']);
const DOUBLE_QUOTES = new Set(['“', '”', '„', '‟', '″', '«', '»']);
const DASHES = new Set(['-', '‐', '‑', '‒', '–', '—', '―', '−']);

/**
 * Normalize text for matching, keeping a map back to the original:
 * curly quotes become straight, any run of dashes becomes one "-", "…" becomes
 * "...", a run of spaces/tabs becomes one space, and any whitespace run that
 * contains a line break becomes one "\n" (so trailing spaces and blank-line
 * differences don't matter).
 */
function normalize(s: string): Mapped {
  let text = '';
  const spans: Array<[number, number]> = [];
  let i = 0;
  while (i < s.length) {
    const ch = s[i];
    if (/\s/.test(ch)) {
      let j = i;
      let newline = false;
      while (j < s.length && /\s/.test(s[j])) {
        if (s[j] === '\n') newline = true;
        j++;
      }
      // Spaces right before a dash belong to the dash ("a — b" = "a—b").
      if (!newline && j < s.length && DASHES.has(s[j])) {
        i = j;
        continue;
      }
      text += newline ? '\n' : ' ';
      spans.push([i, j]);
      i = j;
      continue;
    }
    if (DASHES.has(ch)) {
      // Start the span at any spaces skipped just before the dash.
      const prevEnd = spans.length > 0 ? spans[spans.length - 1][1] : 0;
      let start = i;
      while (start > prevEnd && (s[start - 1] === ' ' || s[start - 1] === '\t' || s[start - 1] === ' ')) start--;
      let j = i;
      while (j < s.length && DASHES.has(s[j])) j++;
      // ...and spaces right after it.
      while (j < s.length && (s[j] === ' ' || s[j] === '\t' || s[j] === ' ')) j++;
      text += '-';
      spans.push([start, j]);
      i = j;
      continue;
    }
    if (ch === '…') {
      for (let k = 0; k < 3; k++) { text += '.'; spans.push([i, i + 1]); }
      i++;
      continue;
    }
    text += SINGLE_QUOTES.has(ch) ? "'" : DOUBLE_QUOTES.has(ch) ? '"' : ch;
    spans.push([i, i + 1]);
    i++;
  }
  return { text, spans };
}

export type EditMatch =
  | { kind: 'exact'; start: number; end: number }
  | { kind: 'loose'; start: number; end: number }
  | { kind: 'multiple'; count: number }
  | { kind: 'none' };

/** Count non-overlapping occurrences, stopping at 2 (all callers need). */
function occurrences(haystack: string, needle: string): number[] {
  const found: number[] = [];
  let from = 0;
  while (found.length < 2) {
    const at = haystack.indexOf(needle, from);
    if (at === -1) break;
    found.push(at);
    from = at + 1;
  }
  return found;
}

/**
 * Find where `oldString` sits in `content`. Exact first; if that finds
 * nothing, retry ignoring quote style, dash style and whitespace. Returns the
 * span in the original `content` to replace.
 */
export function findEditTarget(content: string, oldString: string): EditMatch {
  const match = matchOnce(content, oldString);
  if (match.kind !== 'none') return match;
  // Local models often type symbols as LaTeX ("$\rightarrow$") where the file
  // has the plain character ("→"): try again with the symbols as plain text.
  const plain = latexSymbolsToUnicode(oldString);
  if (plain === oldString) return match;
  const retry = matchOnce(content, plain);
  return retry.kind === 'exact' ? { kind: 'loose', start: retry.start, end: retry.end } : retry;
}

function matchOnce(content: string, oldString: string): EditMatch {
  if (oldString.length === 0) return { kind: 'none' };

  const exact = occurrences(content, oldString);
  if (exact.length === 1) return { kind: 'exact', start: exact[0], end: exact[0] + oldString.length };
  if (exact.length > 1) return { kind: 'multiple', count: exact.length };

  const needle = normalize(oldString.trim()).text;
  if (needle.trim().length === 0) return { kind: 'none' };
  const hay = normalize(content);
  const loose = occurrences(hay.text, needle);
  if (loose.length > 1) return { kind: 'multiple', count: loose.length };
  if (loose.length === 0) return { kind: 'none' };

  const first = loose[0];
  const last = first + needle.length - 1;
  return { kind: 'loose', start: hay.spans[first][0], end: hay.spans[last][1] };
}

/**
 * For a loose match the model's old_string was trimmed before matching, so
 * drop from new_string the same leading/trailing whitespace old_string had;
 * otherwise a stray newline would be added around the replacement.
 */
export function trimReplacementLikeOld(oldString: string, newString: string): string {
  let out = newString;
  const lead = /^\s*/.exec(oldString)?.[0] ?? '';
  const trail = /\s*$/.exec(oldString)?.[0] ?? '';
  if (lead && out.startsWith(lead)) out = out.slice(lead.length);
  if (trail && out.endsWith(trail)) out = out.slice(0, out.length - trail.length);
  return out;
}

function words(s: string): string[] {
  return normalize(s).text.toLowerCase().match(/[\p{L}\p{N}']+/gu) ?? [];
}

/** Dice similarity of two word multisets (0–1). */
function similarity(a: string[], b: string[]): number {
  if (a.length === 0 || b.length === 0) return 0;
  const counts = new Map<string, number>();
  for (const w of a) counts.set(w, (counts.get(w) ?? 0) + 1);
  let shared = 0;
  for (const w of b) {
    const n = counts.get(w) ?? 0;
    if (n > 0) { shared++; counts.set(w, n - 1); }
  }
  return (2 * shared) / (a.length + b.length);
}

const HINT_MAX_CHARS = 1500;

/**
 * The passage of `content` that looks most like `oldString` (same number of
 * non-blank lines, best word overlap), or null when nothing is close. Shown to
 * the model after a failed Edit so it can copy the real text.
 */
export function closestPassage(content: string, oldString: string): string | null {
  const target = words(oldString);
  if (target.length === 0) return null;
  const lines = content.split('\n');
  const nonBlank = lines.map((l, i) => ({ l, i })).filter(({ l }) => l.trim().length > 0);
  if (nonBlank.length === 0) return null;
  const want = Math.min(
    nonBlank.length,
    Math.max(1, Math.min(30, oldString.split('\n').filter((l) => l.trim()).length)),
  );
  let best: { score: number; from: number; to: number } | null = null;
  for (let k = 0; k + want <= nonBlank.length; k++) {
    const window = nonBlank.slice(k, k + want);
    const score = similarity(target, words(window.map((w) => w.l).join(' ')));
    if (!best || score > best.score) {
      best = { score, from: window[0].i, to: window[window.length - 1].i };
    }
  }
  if (!best || best.score < 0.3) return null;
  const passage = lines.slice(best.from, best.to + 1).join('\n');
  return passage.length > HINT_MAX_CHARS ? `${passage.slice(0, HINT_MAX_CHARS)}…` : passage;
}

/** How an Edit's result starts when the change was already made. */
export const ALREADY_MADE_PREFIX = 'No change needed:';

/**
 * Whether an Edit whose old text isn't in the file was already made: its new
 * text is there instead (ignoring quote, dash and spacing differences). Short
 * new texts don't count — a few words can turn up anywhere.
 */
export function alreadyMade(content: string, newString: string): boolean {
  const text = newString.trim();
  if (text.length < 20) return false;
  return findEditTarget(content, text).kind !== 'none';
}
