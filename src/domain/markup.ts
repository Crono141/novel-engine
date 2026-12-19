/**
 * Markup: the author's comments on a chapter, made while reading it whole.
 *
 * Comments live beside the chapter (chapters/NN-slug/markup.json), never in
 * its text, and stay until the author clears them. Each one remembers the
 * words it's about (plus a little of the text either side), not a position,
 * so it finds its passage again after edits; when the passage itself was
 * rewritten the comment is kept and shown as "passage changed".
 *
 * Sending markup puts every comment in the chat as one message (the agent's
 * copy). The agent sorts each comment: a prose change, a note about the story
 * that belongs in the backing docs (bible, outline, plan), both, or just a
 * reminder for the author. "Discuss" changes nothing; "Revise" makes the
 * changes. Pure helpers, shared by the renderer and the main process.
 */

export const MARKUP_FILE = 'markup.json';

/** Book-relative path of a chapter's markup. */
export function markupPathFor(chapterSlug: string): string {
  return `chapters/${chapterSlug}/${MARKUP_FILE}`;
}

/** Whether a book file (relative, or absolute with either separator) is a chapter's markup. */
export function isMarkupPath(filePath: string): boolean {
  return new RegExp(`(^|/)chapters/[^/]+/${MARKUP_FILE.replace('.', '\\.')}$`).test(filePath.replace(/\\/g, '/'));
}

/** A chapter folder name that's safe to build a path from (no separators, no dot-folders). */
export function isMarkupChapterSlug(slug: string): boolean {
  return typeof slug === 'string' && /^[^/\\.][^/\\]*$/.test(slug) && slug.length <= 200;
}

export type MarkupComment = {
  id: string;
  /** What the author wrote. */
  note: string;
  /** The passage as read (whitespace collapsed); '' for a note on the whole chapter. */
  quote: string;
  /** Up to MARKUP_CONTEXT_CHARS of the text just before and after the passage. */
  before: string;
  after: string;
  createdAt: string;
  /** The last time it went to an agent, and which one. */
  sentAt?: string;
  sentTo?: string;
};

export type ChapterMarkup = { comments: MarkupComment[] };

/** Characters of surrounding text kept with a comment, to tell repeated phrases apart. */
export const MARKUP_CONTEXT_CHARS = 40;

/** Whitespace runs (spaces, line breaks, paragraph breaks) become one space. */
export function collapseWhitespace(text: string): string {
  return text.replace(/\s+/g, ' ');
}

const str = (v: unknown): string => (typeof v === 'string' ? v : '');

/** Read markup.json; anything unreadable is treated as no comments (the file is only ever written by the app). */
export function parseMarkup(json: string | null | undefined): ChapterMarkup {
  if (!json) return { comments: [] };
  try {
    const data = JSON.parse(json) as { comments?: unknown };
    const raw = Array.isArray(data?.comments) ? data.comments : [];
    const comments: MarkupComment[] = [];
    for (const item of raw as Record<string, unknown>[]) {
      if (!item || typeof item.id !== 'string' || typeof item.note !== 'string') continue;
      comments.push({
        id: item.id,
        note: item.note,
        quote: str(item.quote),
        before: str(item.before),
        after: str(item.after),
        createdAt: str(item.createdAt),
        ...(typeof item.sentAt === 'string' ? { sentAt: item.sentAt } : {}),
        ...(typeof item.sentTo === 'string' ? { sentTo: item.sentTo } : {}),
      });
    }
    return { comments };
  } catch {
    return { comments: [] };
  }
}

export function serializeMarkup(markup: ChapterMarkup): string {
  return `${JSON.stringify({ version: 1, comments: markup.comments }, null, 2)}\n`;
}

/** Length of the common ending of two strings. */
function commonSuffix(a: string, b: string): number {
  let n = 0;
  while (n < a.length && n < b.length && a[a.length - 1 - n] === b[b.length - 1 - n]) n++;
  return n;
}

/** Length of the common start of two strings. */
function commonPrefix(a: string, b: string): number {
  let n = 0;
  while (n < a.length && n < b.length && a[n] === b[n]) n++;
  return n;
}

/**
 * Where a comment's passage is in `text` (whitespace already collapsed), as
 * [start, end), or null when it isn't there any more (or it's a note on the
 * whole chapter). A phrase that appears more than once goes to the place
 * whose surrounding text matches best.
 */
export function locateQuote(text: string, comment: Pick<MarkupComment, 'quote' | 'before' | 'after'>): [number, number] | null {
  const quote = collapseWhitespace(comment.quote).trim();
  if (!quote) return null;
  let best: [number, number] | null = null;
  let bestScore = -1;
  for (let at = text.indexOf(quote); at >= 0; at = text.indexOf(quote, at + 1)) {
    const end = at + quote.length;
    const score =
      commonSuffix(text.slice(Math.max(0, at - MARKUP_CONTEXT_CHARS), at), collapseWhitespace(comment.before)) +
      commonPrefix(text.slice(end, end + MARKUP_CONTEXT_CHARS), collapseWhitespace(comment.after));
    if (score > bestScore) {
      best = [at, end];
      bestScore = score;
    }
  }
  return best;
}

/** A comment with where its passage is now (null: whole chapter, or the passage changed). */
export type PlacedComment = { comment: MarkupComment; at: [number, number] | null; changed: boolean };

/**
 * Comments in reading order: notes on the whole chapter first, then by where
 * their passage is, then those whose passage changed (oldest first).
 */
export function placeComments(text: string, comments: MarkupComment[]): PlacedComment[] {
  const placed = comments.map((comment) => {
    const at = locateQuote(text, comment);
    return { comment, at, changed: Boolean(comment.quote.trim()) && at === null };
  });
  const rank = (p: PlacedComment): number => (p.changed ? 2 : p.at ? 1 : 0);
  return placed
    .map((p, i) => ({ p, i }))
    .sort((a, b) => rank(a.p) - rank(b.p) || (a.p.at?.[0] ?? 0) - (b.p.at?.[0] ?? 0) || a.i - b.i)
    .map(({ p }) => p);
}

/**
 * Roughly the text a reader sees, from a chapter's Markdown: emphasis marks,
 * heading and quote markers, escapes and Pandoc span/div syntax removed,
 * whitespace collapsed. Used to tell whether a comment's passage is still
 * there when the chapter isn't on screen (sending from the Workspace).
 */
export function readableText(markdown: string): string {
  // Escaped characters are set aside first, so `\*` isn't read as emphasis.
  const escaped: string[] = [];
  const text = markdown
    .replace(/\\([\\`*_{}[\]()#+\-.!>~|"'])/g, (_, ch: string) => `${escaped.push(ch) - 1}`)
    .replace(/^\s{0,3}#{1,6}\s+/gm, '')
    .replace(/^\s{0,3}>\s?/gm, '')
    .replace(/^:{3,}.*$/gm, '')
    .replace(/\[([^\]]*)\]\{[^}]*\}/g, '$1')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/(\*{1,3}|_{1,3}|~~)(?=\S)([\s\S]*?\S)\1/g, '$2')
    .replace(/<[^>]+>/g, '')
    .replace(/(\d+)/g, (_, i: string) => escaped[Number(i)]);
  return collapseWhitespace(text).trim();
}

// ── Sending ──────────────────────────────────────────────────────────────────

export type MarkupMode = 'discuss' | 'revise';

/** Longest passage quoted in full in the message; longer ones keep their start and end. */
const QUOTE_LIMIT = 400;

function shortQuote(quote: string): string {
  const q = collapseWhitespace(quote).trim();
  if (q.length <= QUOTE_LIMIT) return q;
  return `${q.slice(0, 220).trimEnd()} … ${q.slice(q.length - 150).trimStart()}`;
}

const HANDOFF_PATTERN = /^Markup on (.+): (\d+) comments?, to (discuss|revise)\. \(Sent by the app\.\)/;

/**
 * Every markup carries all the comments still open on the chapter, so the
 * newest one is the whole of it: earlier markups and the talk about them are
 * done (their comments were cleared or sent again here).
 */
export const LATEST_MARKUP_ONLY =
  'These comments are the whole markup. If this conversation has an earlier markup on this chapter, it is done: '
  + 'any comment I still wanted is in this list again, and the rest I cleared. Work only from the comments here '
  + "(and my note, if there is one), not from an earlier markup or what was said about it.";

const KINDS = [
  '- a change to the prose of this chapter;',
  '- a note about the story itself (a fact, a character, the timeline, something later chapters must follow) that belongs in the backing docs: the story bible, the scene outline or the story plan in `source/`;',
  '- both;',
  '- or just a reminder for me, with nothing to change.',
];

/**
 * The message that gives the agent the markup: every comment, numbered, with
 * the passage it's about, then what to do with them.
 */
export function markupHandoff(params: {
  chapterTitle: string;
  chapterPath: string;
  comments: PlacedComment[];
  mode: MarkupMode;
  /** What the author wrote to go with the markup (optional). */
  authorNote?: string;
}): string {
  const { chapterTitle, chapterPath, comments, mode } = params;
  const authorNote = params.authorNote?.trim() ?? '';
  const count = comments.length;
  const lines: string[] = [
    `Markup on ${chapterTitle}: ${count} comment${count === 1 ? '' : 's'}, to ${mode}. (Sent by the app.)`,
    '',
    `I read the whole chapter (\`${chapterPath}\`) and left these comments.`,
    '',
  ];
  if (authorNote) {
    lines.push('My note with the markup (read it first, and follow it where it says how to handle the comments):', '', ...authorNote.split('\n').map((l) => (l ? `> ${l}` : '>')), '', 'The comments:', '');
  }
  comments.forEach(({ comment, changed }, i) => {
    const note = comment.note.trim().replace(/\n+/g, ' ');
    if (!comment.quote.trim()) {
      lines.push(`${i + 1}. On the whole chapter: ${note}`);
    } else {
      const where = changed ? ' (this passage has changed since I wrote the comment; find where it is now, or tell me it\'s gone)' : '';
      lines.push(`${i + 1}. On "${shortQuote(comment.quote)}"${where}: ${note}`);
    }
  });
  lines.push('', '---', '', LATEST_MARKUP_ONLY, '');

  if (mode === 'discuss') {
    lines.push(
      "Don't change any files yet. Go through the comments by number. For each one, say what kind of note it is:",
      ...KINDS,
      '',
      'and what you would change (for the backing docs, say which doc). Re-read the passages in the chapter before you quote them. Ask me about anything that depends on what I intend instead of guessing.',
      '',
      'Hold for author comments.',
    );
  } else {
    lines.push(
      'Work through every comment, in order. For each one, first decide what kind of note it is:',
      ...KINDS,
      '',
      'Then:',
      '- Prose: re-read the passage in the chapter file, then change it to answer the comment. Change only what the comment is about; leave the rest of the chapter as it is.',
      '- Backing docs: update the doc the note belongs in, so later chapters follow it. Add or correct only what the comment is about.',
      "- A question, or a comment you're not sure how to read: don't guess. Leave it and ask me.",
      '',
      'When you\'re done, go through the comments by number: what you changed and in which file, or what you left alone and why.',
    );
  }
  return lines.join('\n');
}

/** Whether a message is the app's markup hand-off, and which kind. */
export function markupHandoffMode(message: string): MarkupMode | null {
  const m = HANDOFF_PATTERN.exec(message);
  return m ? (m[3] as MarkupMode) : null;
}

const HANDOFF_CHAPTER_PATTERN = /^I read the whole chapter \(`([^`]+)`\)/m;

/** The stand-in the model reads for an earlier markup a later one replaced. */
export function foldedMarkupNote(chapterTitle: string, count: number): string {
  return `(Earlier markup on ${chapterTitle}: ${count} comment${count === 1 ? '' : 's'}, sent by the app. `
    + 'A later markup on this chapter replaces it: every comment the author still had open went out again with that one, '
    + 'and the rest were cleared. Its comments are left out here; don\'t work from them, or from earlier replies about them.)';
}

/**
 * The conversation as the model should read it: when the author has sent more
 * than one markup on the same chapter, only the newest stays in full. Each
 * markup carries every comment still open on the chapter, so an older one
 * only holds comments the author has since cleared or sent again — left in,
 * the model mixes the two lists. The author's own view of the chat is unchanged.
 */
export function foldEarlierMarkups<M extends { role: string; content: string }>(messages: M[]): M[] {
  const keyOf = (content: string): string | null => {
    const header = HANDOFF_PATTERN.exec(content);
    if (!header) return null;
    return HANDOFF_CHAPTER_PATTERN.exec(content)?.[1] ?? header[1];
  };
  const newest = new Map<string, number>();
  messages.forEach((m, i) => {
    const key = m.role === 'user' ? keyOf(m.content) : null;
    if (key !== null) newest.set(key, i);
  });
  return messages.map((m, i) => {
    const key = m.role === 'user' ? keyOf(m.content) : null;
    if (key === null || newest.get(key) === i) return m;
    const header = HANDOFF_PATTERN.exec(m.content)!;
    return { ...m, content: foldedMarkupNote(header[1], Number(header[2])) };
  });
}
