/**
 * A passage the writer selected in a chapter, sent to the agent with their
 * message ("we need to rework this section"). Pure helpers shared by the
 * renderer (finding the paragraphs a selection covers) and the main process
 * (turning it into the text the agent reads).
 */

/** What the renderer sends along with a chat message. */
export type SelectedPassage = {
  /** Book-relative file, e.g. chapters/03-saturation/draft.md. */
  path: string;
  /** Human title, e.g. "Ch 3 — Saturation". */
  chapterTitle: string;
  /** First and last block (0-based) the selection touches, in the view it was made in. */
  startBlock: number;
  endBlock: number;
  /** Number of blocks in that view (to map onto the Markdown when counts differ). */
  blockCount: number;
  /** The selected text as shown (rendered text in Reader/Editor; Markdown source in RAW). */
  selectedText: string;
};

/** Stored with the user message: the passage plus the exact source paragraphs at send time. */
export type MessageAttachment = SelectedPassage & {
  /** First and last paragraph (1-based) in the Markdown source. */
  firstParagraph: number;
  lastParagraph: number;
  /** Total paragraphs (top-level blocks) in the source. */
  paragraphCount: number;
  /** Exact Markdown of those paragraphs (possibly shortened — see `omitted`). */
  sourceExcerpt: string;
  /** Paragraphs (1-based, inclusive) left out of the excerpt because the selection was long. */
  omitted?: { from: number; to: number };
};

// ── Markdown blocks ─────────────────────────────────────────────────────────

/**
 * Index of the first source line of each top-level Markdown block: runs of
 * non-blank lines separated by blank lines. ATX headings are blocks of their
 * own; fenced code (``` / ~~~) and Pandoc fenced divs (:::) stay one block
 * even with blank lines inside, as they render as one block.
 */
export function markdownBlockStartLines(markdown: string): number[] {
  const lines = markdown.split('\n');
  const starts: number[] = [];
  let inBlock = false;
  let fence: string | null = null;
  let divDepth = 0;

  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();

    if (fence) {
      if (trimmed.startsWith(fence)) fence = null;
      continue;
    }
    if (divDepth > 0) {
      if (/^:{3,}\s*$/.test(trimmed)) divDepth--;
      else if (/^:{3,}\s*\S/.test(trimmed)) divDepth++;
      continue;
    }

    if (trimmed === '') {
      inBlock = false;
      continue;
    }
    const opensFence = /^(```|~~~)/.exec(trimmed);
    const opensDiv = /^:{3,}\s*\S/.test(trimmed);
    const isHeading = /^#{1,6}\s/.test(trimmed);

    if (!inBlock || isHeading || opensFence || opensDiv) starts.push(i);
    inBlock = !isHeading; // a heading ends its own block
    if (opensFence) fence = opensFence[1];
    if (opensDiv) divDepth = 1;
  }
  return starts;
}

/** Index of the block containing source line `line`. */
export function blockOfLine(starts: number[], line: number): number {
  let block = 0;
  for (let i = 0; i < starts.length && starts[i] <= line; i++) block = i;
  return block;
}

/** The Markdown of each top-level block, trailing blank lines trimmed. */
export function markdownBlocks(markdown: string): string[] {
  const lines = markdown.split('\n');
  const starts = markdownBlockStartLines(markdown);
  return starts.map((start, i) => lines.slice(start, i + 1 < starts.length ? starts[i + 1] : lines.length).join('\n').trimEnd());
}

/** Map a block index from a view with `from` blocks onto one with `to` blocks. */
export function mapBlockIndex(index: number, from: number, to: number): number {
  const mapped = from === to ? index : Math.round((index / Math.max(1, from)) * to);
  return Math.min(Math.max(0, mapped), Math.max(0, to - 1));
}

// ── Attachment ──────────────────────────────────────────────────────────────

/** Characters of selected text / source sent in full before shortening. */
export const SELECTION_CHAR_LIMIT = 3_000;
/** Smaller limit for models with a small context window. */
export const SELECTION_CHAR_LIMIT_SMALL = 1_500;
/** Paragraphs kept at each end of a long excerpt. */
const KEEP_AT_EACH_END = 2;

function shorten(text: string, limit: number): string {
  if (text.length <= limit) return text;
  const half = Math.floor(limit / 2);
  return `${text.slice(0, half).trimEnd()}\n[…]\n${text.slice(text.length - half).trimStart()}`;
}

/**
 * The attachment stored with a message: the selection mapped onto the
 * Markdown source's paragraphs, with the exact source of those paragraphs
 * (long ones keep the first and last few and say what was left out).
 */
export function buildAttachment(passage: SelectedPassage, markdown: string, limit = SELECTION_CHAR_LIMIT): MessageAttachment {
  const blocks = markdownBlocks(markdown);
  const count = Math.max(1, blocks.length);
  const first = mapBlockIndex(Math.min(passage.startBlock, passage.endBlock), passage.blockCount, count);
  const last = Math.max(first, mapBlockIndex(Math.max(passage.startBlock, passage.endBlock), passage.blockCount, count));
  const chosen = blocks.slice(first, last + 1);

  let sourceExcerpt = chosen.join('\n\n');
  let omitted: MessageAttachment['omitted'];
  if (sourceExcerpt.length > limit && chosen.length > KEEP_AT_EACH_END * 2) {
    const head = chosen.slice(0, KEEP_AT_EACH_END);
    const tail = chosen.slice(-KEEP_AT_EACH_END);
    omitted = { from: first + KEEP_AT_EACH_END + 1, to: last - KEEP_AT_EACH_END + 1 };
    sourceExcerpt = [...head, `[… paragraphs ${omitted.from}–${omitted.to} left out — read them in ${passage.path} …]`, ...tail].join('\n\n');
  }
  sourceExcerpt = shorten(sourceExcerpt, limit + 400);

  return {
    ...passage,
    selectedText: shorten(passage.selectedText.trim(), limit),
    firstParagraph: first + 1,
    lastParagraph: last + 1,
    paragraphCount: blocks.length,
    sourceExcerpt,
    ...(omitted ? { omitted } : {}),
  };
}

/** "¶12–14" or "¶12". */
export function paragraphRange(a: Pick<MessageAttachment, 'firstParagraph' | 'lastParagraph'>): string {
  return a.firstParagraph === a.lastParagraph ? `¶${a.firstParagraph}` : `¶${a.firstParagraph}–${a.lastParagraph}`;
}

/** The note the agent reads before the writer's message. */
export function attachmentForAgent(a: MessageAttachment): string {
  const where = `${a.chapterTitle} (\`${a.path}\`), paragraph${a.firstParagraph === a.lastParagraph ? '' : 's'} ${paragraphRange(a).slice(1)} of ${a.paragraphCount}`;
  const sameAsSource = a.selectedText.replace(/\s+/g, ' ').trim() === a.sourceExcerpt.replace(/\s+/g, ' ').trim();
  const parts = [
    `[The writer selected a passage in ${where}. Their message below is about it.]`,
    '',
    'Selected text:',
    '"""',
    a.selectedText,
    '"""',
  ];
  if (!sameAsSource) {
    parts.push(
      '',
      `Those paragraphs in the file (exact Markdown${a.omitted ? ', shortened' : ''} — use this text when editing):`,
      '"""',
      a.sourceExcerpt,
      '"""',
    );
  }
  return parts.join('\n');
}
