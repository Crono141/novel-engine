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
  /** A long passage copied almost exactly: a word or two differ (`differences` words). */
  | { kind: 'near'; start: number; end: number; differences: number }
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
  if (loose.length === 0) return nearMatch(hay, needle) ?? { kind: 'none' };

  const first = loose[0];
  const last = first + needle.length - 1;
  return { kind: 'loose', start: hay.spans[first][0], end: hay.spans[last][1] };
}

/** Only passages at least this long (normalized) get a near match: a long copy is rarely exact. */
const NEAR_MIN_CHARS = 300;
/** Its first and last this-many characters must each be in the file exactly once. */
const ANCHOR_CHARS = 60;
/** At most this share of its words may differ (at least one word is allowed). */
const NEAR_MAX_WORD_SHARE = 0.01;

/**
 * A long passage copied almost exactly — a local model copying 600 words
 * drops or changes a word or two, and the edit fails however often it retries.
 * When the passage's first and last words each appear once in the file, in
 * order, and what lies between differs by only a few words, that span is the
 * passage the model meant.
 */
function nearMatch(hay: Mapped, needle: string): EditMatch | null {
  if (needle.length < NEAR_MIN_CHARS) return null;
  const head = occurrences(hay.text, needle.slice(0, ANCHOR_CHARS));
  const tail = occurrences(hay.text, needle.slice(-ANCHOR_CHARS));
  if (head.length !== 1 || tail.length !== 1) return null;
  const from = head[0];
  const to = tail[0] + ANCHOR_CHARS;
  if (tail[0] < from + ANCHOR_CHARS) return null;
  const span = hay.text.slice(from, to);
  if (Math.abs(span.length - needle.length) > needle.length * 0.05) return null;
  const want = needle.split(/\s+/);
  const allowed = Math.max(1, Math.floor(want.length * NEAR_MAX_WORD_SHARE));
  const differences = wordDistance(span.split(/\s+/), want, allowed);
  if (differences > allowed) return null;
  if (differences === 0) return { kind: 'loose', start: hay.spans[from][0], end: hay.spans[to - 1][1] };
  return { kind: 'near', start: hay.spans[from][0], end: hay.spans[to - 1][1], differences };
}

/** Word-level edit distance, giving up (returning limit + 1) once it must exceed `limit`. */
function wordDistance(a: string[], b: string[], limit: number): number {
  if (Math.abs(a.length - b.length) > limit) return limit + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    let best = i;
    for (let j = 1; j <= b.length; j++) {
      row[j] = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (row[j] < best) best = row[j];
    }
    if (best > limit) return limit + 1;
    prev = row;
  }
  return prev[b.length];
}

/** Copies longer than this (in words) aren't compared word by word. */
const MAX_DIFF_WORDS = 2000;

/** Differences listed for a failed copy. */
const MAX_DIFFERENCES_SHOWN = 3;

/**
 * Where a failed old_string differs from the file, for the model: its first
 * words are in the file once, but further on the two part ways — a word
 * dropped, a paragraph the author added that the model didn't copy. A long
 * passage's hint can't show all of it, and a retry that fixes one slip hits
 * the next; this lists the spots.
 */
export function copyDifferences(content: string, oldString: string): string | null {
  const needle = normalize(oldString.trim()).text;
  if (needle.length < ANCHOR_CHARS * 2) return null;
  const hay = normalize(content).text;
  const head = occurrences(hay, needle.slice(0, 40));
  if (head.length !== 1) return null;
  const want = needle.split(/\s+/);
  if (want.length > MAX_DIFF_WORDS) return null;
  // The file from the passage's first words on, a little longer than the copy.
  const have = hay.slice(head[0]).split(/\s+/).slice(0, Math.ceil(want.length * 1.5) + 20);
  const hunks = wordDiff(have, want);
  if (hunks.length === 0) return null;
  const quote = (words: string[]): string => {
    const t = words.join(' ');
    return t.length > 120 ? `${t.slice(0, 117)}…` : t;
  };
  const lines = hunks.slice(0, MAX_DIFFERENCES_SHOWN).map((h, n) => {
    const at = h.before.length > 0 ? `after "…${quote(h.before)}", ` : '';
    const where = h.file.length > 0 && h.copy.length > 0
      ? `the file has "${quote(h.file)}" where yours has "${quote(h.copy)}"`
      : h.file.length > 0
        ? `the file has "${quote(h.file)}", which yours leaves out`
        : `yours has "${quote(h.copy)}", which the file doesn't`;
    return `(${n + 1}) ${at}${where}`;
  });
  const more = hunks.length > MAX_DIFFERENCES_SHOWN ? ` (and ${hunks.length - MAX_DIFFERENCES_SHOWN} more)` : '';
  return `Your old_string starts as in the file but isn't an exact copy of it. Where they differ${more}: ${lines.join('; ')}.`;
}

/** Where a copy (`copy`) differs from the file's words (`file`), ignoring file words past the copy's end. */
function wordDiff(file: string[], copy: string[]): Array<{ before: string[]; file: string[]; copy: string[] }> {
  // Longest common subsequence, then walk it.
  const n = file.length;
  const m = copy.length;
  const lcs = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      lcs[i][j] = file[i] === copy[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
    }
  }
  const hunks: Array<{ before: string[]; file: string[]; copy: string[] }> = [];
  let i = 0;
  let j = 0;
  let current: { before: string[]; file: string[]; copy: string[] } | null = null;
  const close = (): void => {
    if (current) hunks.push(current);
    current = null;
  };
  while (j < m) {
    if (i < n && file[i] === copy[j]) {
      close();
      i++;
      j++;
    } else {
      current ??= { before: copy.slice(Math.max(0, j - 4), j), file: [], copy: [] };
      if (i < n && lcs[i + 1][j] >= lcs[i][j + 1]) current.file.push(file[i++]);
      else current.copy.push(copy[j++]);
    }
  }
  close();
  return hunks;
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

/** Edge paragraphs shorter than this aren't checked for doubling ("Yes." can repeat). */
const DOUBLED_MIN_CHARS = 20;
/** Two copies this close (normalized characters apart) count as doubled. */
const DOUBLED_WITHIN = 2000;

/**
 * Paragraphs at the start or end of an Edit's new text that the file now has
 * twice, close together, where it had them once. A model that rewrites a
 * passage from memory often lets its new text run on past the end of the
 * text it replaced (or start before it), repeating the paragraph that was
 * already next to it.
 */
export function doubledParagraphs(before: string, after: string, replacement: string): string[] {
  const paragraphs = replacement.split(/\n\s*\n/).map((p) => p.trim()).filter((p) => p.length >= DOUBLED_MIN_CHARS);
  if (paragraphs.length === 0) return [];
  const edges = [...new Set([paragraphs[0], paragraphs[paragraphs.length - 1]])];
  const was = normalize(before).text;
  const now = normalize(after).text;
  return edges.filter((p) => {
    const needle = normalize(p).text;
    const at = allOccurrences(now, needle);
    if (at.length < 2 || at.length <= allOccurrences(was, needle).length) return false;
    return at.some((pos, i) => i > 0 && pos - at[i - 1] < DOUBLED_WITHIN);
  });
}

function allOccurrences(haystack: string, needle: string): number[] {
  const found: number[] = [];
  for (let at = haystack.indexOf(needle); at !== -1; at = haystack.indexOf(needle, at + needle.length)) found.push(at);
  return found;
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
