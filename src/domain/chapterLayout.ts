/**
 * Pure rules for chapter folder names under `chapters/`:
 *
 *   00-N-slug  front matter (00-0 copyright and 00-1 dedication are fixed)
 *   NN-slug    story chapters — the number is the chapter's position
 *   zN-slug    back matter
 *
 * plus helpers to renumber a section, rewrite references to renamed
 * folders, and renumber a "Chapter N" heading. No Node.js dependencies.
 */

export type ChapterSection = 'front' | 'body' | 'back';

export type ParsedChapterFolder = {
  folder: string;
  section: ChapterSection;
  number: number;
  /** The title part after the number, e.g. `the-storm`. */
  titleSlug: string;
  /** Copyright (00-0) and dedication (00-1) keep their slots — never moved or renamed. */
  fixed: boolean;
};

/** Temporary folder-name prefix used while chapters are being renumbered. Never a chapter. */
export const RESTRUCTURE_TEMP_PREFIX = '.restructure-';

/**
 * The chapter folder name a leftover `.restructure-…` folder stands for, or
 * null if it can't be told. Two formats exist:
 *   `.restructure-<stamp>-<n>-<i>-<from>` (current: the chapter's own name)
 *   `.restructure-<stamp>-<n>-<to>`       (early builds: the name it was moving to)
 * `<i>` never has a leading zero and chapter folders never start with "0-",
 * so the two can't be confused.
 */
export function chapterNameFromTempFolder(name: string): string | null {
  if (!name.startsWith(RESTRUCTURE_TEMP_PREFIX)) return null;
  const rest = name.slice(RESTRUCTURE_TEMP_PREFIX.length);
  // Real chapter folders start with a two-digit number or zN- (00-N-…, NN-…, zN-…).
  const looksLikeFolder = (folder: string): boolean => /^(\d{2,}|z\d+)-/i.test(folder) && parseChapterFolder(folder) !== null;
  const current = /^[0-9a-z]+-\d+-(?:0|[1-9]\d*)-(.+)$/.exec(rest);
  if (current && looksLikeFolder(current[1])) return current[1];
  const early = /^[0-9a-z]+-\d+-(.+)$/.exec(rest);
  if (early && looksLikeFolder(early[1])) return early[1];
  return null;
}

/** Front-matter slots 0 and 1 belong to the copyright page and the dedication. */
export const FIRST_FREE_FRONT_MATTER_SLOT = 2;

export function parseChapterFolder(folder: string): ParsedChapterFolder | null {
  // Books from before the 00-N- front-matter scheme: 00-copyright / 01-dedication.
  const legacy = /^(00-copyright|01-dedication)$/i.exec(folder);
  if (legacy) {
    const dedication = legacy[1].toLowerCase() === '01-dedication';
    return { folder, section: 'front', number: dedication ? 1 : 0, titleSlug: dedication ? 'dedication' : 'copyright', fixed: true };
  }
  const front = /^00-(\d+)-(.+)$/.exec(folder);
  if (front) {
    const number = parseInt(front[1], 10);
    return { folder, section: 'front', number, titleSlug: front[2], fixed: number < FIRST_FREE_FRONT_MATTER_SLOT };
  }
  const back = /^z(\d+)-(.+)$/i.exec(folder);
  if (back) return { folder, section: 'back', number: parseInt(back[1], 10), titleSlug: back[2], fixed: false };
  const body = /^(\d+)-(.+)$/.exec(folder);
  if (body) return { folder, section: 'body', number: parseInt(body[1], 10), titleSlug: body[2], fixed: false };
  return null;
}

/** Digits used for story-chapter numbers: at least two (`03`), more past 99. */
export function bodyNumberWidth(maxNumber: number): number {
  return Math.max(2, String(maxNumber).length);
}

export function formatChapterFolder(section: ChapterSection, number: number, titleSlug: string, width = 2): string {
  switch (section) {
    case 'front':
      return `00-${number}-${titleSlug}`;
    case 'back':
      return `z${number}-${titleSlug}`;
    case 'body':
      return `${String(number).padStart(width, '0')}-${titleSlug}`;
  }
}

/** "The Fever!" → "the-fever". Empty when nothing usable remains. */
export function slugifyTitle(title: string): string {
  return title
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
    .replace(/-+$/g, '');
}

/** "the-fever" → "The Fever". */
export function humanizeSlug(slug: string): string {
  return slug
    .split('-')
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');
}

/**
 * Folder names for a section laid out in `order` (title slugs), numbered
 * from `start`. Story chapters keep their usual two-digit padding.
 */
export function numberSection(section: ChapterSection, titleSlugs: string[], start: number): string[] {
  const width = bodyNumberWidth(start + titleSlugs.length - 1);
  return titleSlugs.map((slug, i) => formatChapterFolder(section, start + i, slug, width));
}

/** Where numbering starts for a section, given its current numbers. */
export function sectionStart(section: ChapterSection, currentNumbers: number[]): number {
  if (section === 'front') return FIRST_FREE_FRONT_MATTER_SLOT;
  if (section === 'back') return 0;
  // Story chapters keep the book's own starting number (some books start at 01, older ones at 02).
  return currentNumbers.length > 0 ? Math.min(...currentNumbers) : 1;
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Replace every whole-token mention of a renamed chapter folder (bare
 * `03-the-storm`, or inside paths such as `@chapters/03-the-storm/draft.md`)
 * in one pass, so swaps like 03↔04 can't collide. Returns the input
 * unchanged when nothing matches.
 */
export function rewriteChapterRefs(text: string, renames: Record<string, string>): string {
  const olds = Object.keys(renames).filter((k) => k && renames[k] !== k);
  if (olds.length === 0 || !text) return text;
  // Longest first so `03-the-storm-2` wins over `03-the-storm`.
  olds.sort((a, b) => b.length - a.length);
  const re = new RegExp(`(?<![A-Za-z0-9_-])(${olds.map(escapeRegExp).join('|')})(?![A-Za-z0-9_-])`, 'g');
  return text.replace(re, (m) => renames[m] ?? m);
}

// ── "Chapter N" headings ─────────────────────────────────────────────────────

const ONES = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven',
  'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'];
const TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];

/** 1–99 in English words ("twenty-one"); null outside that range. */
export function numberToWords(n: number, joiner = '-'): string | null {
  if (!Number.isInteger(n) || n < 1 || n > 99) return null;
  if (n < 20) return ONES[n];
  const tens = TENS[Math.floor(n / 10)];
  const ones = n % 10;
  return ones === 0 ? tens : `${tens}${joiner}${ONES[ones]}`;
}

/** "Twenty-One" / "twenty one" / "THREE" → number; null when not a number word. */
export function wordsToNumber(words: string): number | null {
  const parts = words.toLowerCase().split(/[-\s]+/).filter(Boolean);
  if (parts.length === 1) {
    const one = ONES.indexOf(parts[0]);
    if (one > 0) return one;
    const ten = TENS.indexOf(parts[0]);
    return ten >= 2 ? ten * 10 : null;
  }
  if (parts.length === 2) {
    const ten = TENS.indexOf(parts[0]);
    const one = ONES.indexOf(parts[1]);
    if (ten >= 2 && one >= 1 && one <= 9) return ten * 10 + one;
  }
  return null;
}

function matchCase(sample: string, word: string): string {
  if (sample === sample.toUpperCase()) return word.toUpperCase();
  if (sample === sample.toLowerCase()) return word.toLowerCase();
  return word.replace(/(^|[-\s])([a-z])/g, (_m, sep: string, c: string) => sep + c.toUpperCase());
}

/** A chapter's position, as a folder number and as its 1-based place among story chapters. */
export type ChapterPosition = { folderNumber: number; ordinal: number };

export type HeadingChange = { before: string; after: string };

const HEADING_LINE_RE = /^(#{1,6}[ \t]+)(.*)$/m;
const CHAPTER_WORD_RE = /^(\s*chapter)(\s+)([0-9]+|[A-Za-z]+(?:[-\s][A-Za-z]+)?)/i;

/**
 * If the draft's first heading is a "Chapter <number>" heading whose number
 * matches the chapter's old position (folder number or place in the book),
 * return the line rewritten for the new position — same style (digits or
 * words, casing, zero padding) and the rest of the heading untouched.
 * Returns null when there's nothing to change.
 */
export function renumberChapterHeading(
  markdown: string,
  from: ChapterPosition,
  to: ChapterPosition,
): HeadingChange | null {
  const heading = HEADING_LINE_RE.exec(markdown);
  if (!heading) return null;
  const [line, hashes, text] = heading;
  const m = CHAPTER_WORD_RE.exec(text);
  if (!m) return null;
  const [, chapterWord, space] = m;
  let token = m[3];

  let value: number | null;
  const isDigits = /^[0-9]+$/.test(token);
  if (isDigits) {
    value = parseInt(token, 10);
  } else {
    value = wordsToNumber(token);
    if (value === null && /[-\s]/.test(token)) {
      // "One The Light" — only the first word is the number.
      token = token.split(/[-\s]/)[0];
      value = wordsToNumber(token);
    }
  }
  if (value === null) return null;

  let target: number;
  if (value === from.folderNumber) target = to.folderNumber;
  else if (value === from.ordinal) target = to.ordinal;
  else return null;
  if (target === value) return null;

  let replacement: string | null;
  if (isDigits) {
    replacement = String(target).padStart(token.length > 1 && token.startsWith('0') ? token.length : 1, '0');
  } else {
    const joiner = /\s/.test(token) ? ' ' : '-';
    const words = numberToWords(target, joiner);
    replacement = words === null ? null : matchCase(token, words);
  }
  if (replacement === null) return null;

  const rest = text.slice(chapterWord.length + space.length + token.length);
  const after = `${hashes}${chapterWord}${space}${replacement}${rest}`;
  return after === line ? null : { before: line, after };
}

/** Replace the first heading line `before` with `after`; null if the draft's first heading is no longer `before`. */
export function replaceFirstHeading(markdown: string, before: string, after: string): string | null {
  const heading = HEADING_LINE_RE.exec(markdown);
  if (!heading || heading[0] !== before) return null;
  return markdown.slice(0, heading.index) + after + markdown.slice(heading.index + before.length);
}
