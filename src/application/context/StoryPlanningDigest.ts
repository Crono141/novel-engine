import type { IFileSystemService } from '@domain/interfaces';
import type { ProjectManifest } from '@domain/types';
import { CHARS_PER_TOKEN, STORY_PLAN_FILE } from '@domain/constants';
import { TokenEstimator } from './TokenEstimator';

/**
 * Source documents a planning session sees, in priority order. The pitch is
 * shown as the record of where the book started; the scene outline, story
 * bible and voice profile show the current plan.
 */
const SOURCE_DOCS: readonly { path: string; label: string }[] = [
  { path: 'source/pitch.md', label: 'Pitch — where the book started (a record; never edit it)' },
  { path: STORY_PLAN_FILE, label: 'Story plan — direction agreed in earlier planning sessions' },
  { path: 'source/scene-outline.md', label: 'Scene outline' },
  { path: 'source/story-bible.md', label: 'Story bible' },
  { path: 'source/voice-profile.md', label: 'Voice profile' },
];

/** Share of the digest budget for source documents and for chapter notes. */
const SOURCE_SHARE = 0.45;
const NOTES_SHARE = 0.1;

/** Most a chapter gets before the "recent chapters in full" pass. */
const CHAPTER_EXCERPT_TOKENS = 1_500;

/** Rough per-entry cost of the wrapper tags and headings around each file. */
const ENTRY_OVERHEAD_TOKENS = 30;

type ReadableFs = Pick<IFileSystemService, 'readFile' | 'fileExists'>;

type Chapter = {
  slug: string;
  draftPath: string;
  notesPath: string | null;
  wordCount: number;
};

export type StoryPlanningDigest = {
  /** Markdown section to append to the system prompt. */
  text: string;
  /** Estimated size of `text` in tokens. */
  tokens: number;
  /** Chapter slugs included word for word. */
  chaptersInFull: string[];
  /** Chapter slugs shown only as their opening and ending. */
  chaptersExcerpted: string[];
  /** Source documents that had to be shortened. */
  shortenedSources: string[];
};

/**
 * Builds the "book so far" section for a story-planning session: the pitch,
 * story plan, outline, bible and voice profile, the author's chapter notes,
 * and the chapters written so far — all within a token budget.
 *
 * Inlining matters because not every provider reads files reliably on its own
 * (and Spark's default turn budget is small). When the chapters do not fit,
 * the most recent chapters are kept in full and earlier ones shrink to their
 * opening and ending, so Spark always knows where the story actually is.
 */
export class StoryPlanningDigestBuilder {
  private tokens = new TokenEstimator();

  constructor(private fs: ReadableFs) {}

  async build(params: {
    bookSlug: string;
    manifest: ProjectManifest;
    budgetTokens: number;
    /** Whether the model has a Read tool, so it can fetch excerpted chapters in full. */
    canReadFiles: boolean;
    /** Today's date (YYYY-MM-DD), so dated plan sections are dated correctly. */
    today?: string;
  }): Promise<StoryPlanningDigest> {
    const { bookSlug, manifest, canReadFiles, today } = params;
    const budget = Math.max(0, Math.floor(params.budgetTokens));
    const chapters = this.chaptersFrom(manifest);

    // ── Load everything first so sizes are known ───────────────────
    const sources: { path: string; label: string; content: string }[] = [];
    for (const doc of SOURCE_DOCS) {
      const content = await this.readIfPresent(bookSlug, doc.path);
      if (content !== null && content.trim()) sources.push({ ...doc, content });
    }

    const notes: { slug: string; path: string; content: string }[] = [];
    const drafts: { chapter: Chapter; content: string }[] = [];
    for (const chapter of chapters) {
      const draft = await this.readIfPresent(bookSlug, chapter.draftPath);
      drafts.push({ chapter, content: draft ?? '' });
      if (chapter.notesPath) {
        const note = await this.readIfPresent(bookSlug, chapter.notesPath);
        if (note !== null && note.trim()) notes.push({ slug: chapter.slug, path: chapter.notesPath, content: note });
      }
    }

    // ── Fixed part: what exists, and how it is shown ───────────────
    const header = this.buildHeader(manifest, chapters, today);
    let remaining = Math.max(0, budget - this.tokens.estimate(header));

    // ── Source documents ──────────────────────────────────────────
    const sourceBudget = Math.floor(remaining * SOURCE_SHARE);
    const sourceAlloc = fairShare(
      sources.map((s) => this.tokens.estimate(s.content)),
      Math.max(0, sourceBudget - sources.length * ENTRY_OVERHEAD_TOKENS),
    );
    const shortenedSources: string[] = [];
    const sourceBlocks = sources.map((s, i) => {
      const clipped = clip(s.content, sourceAlloc[i]);
      if (clipped.shortened) shortenedSources.push(s.path);
      return `### ${s.label}\n\n<file path="${s.path}"${clipped.shortened ? ' shortened="true"' : ''}>\n${clipped.text}\n</file>`;
    });
    const sourceSection = sourceBlocks.join('\n\n');
    remaining = Math.max(0, remaining - this.tokens.estimate(sourceSection));

    // ── Author's chapter notes ────────────────────────────────────
    const notesBudget = Math.floor(remaining * NOTES_SHARE);
    const notesAlloc = fairShare(
      notes.map((n) => this.tokens.estimate(n.content)),
      Math.max(0, notesBudget - notes.length * ENTRY_OVERHEAD_TOKENS),
    );
    const notesSection = notes.length > 0
      ? '### Author notes on the chapters\n\n' + notes
          .map((n, i) => `<file path="${n.path}">\n${clip(n.content, notesAlloc[i]).text}\n</file>`)
          .join('\n\n')
      : '';
    remaining = Math.max(0, remaining - this.tokens.estimate(notesSection));

    // ── Chapter text: excerpts for all, then full text newest-first ─
    const chapterBudget = Math.max(0, remaining - drafts.length * ENTRY_OVERHEAD_TOKENS);
    const sizes = drafts.map((d) => this.tokens.estimate(d.content));
    const alloc = chapterAllocation(sizes, chapterBudget);

    const chaptersInFull: string[] = [];
    const chaptersExcerpted: string[] = [];
    const chapterBlocks = drafts.map((d, i) => {
      const full = alloc[i] >= sizes[i];
      (full ? chaptersInFull : chaptersExcerpted).push(d.chapter.slug);
      const shown = full ? d.content : clip(d.content, alloc[i]).text;
      const how = full ? 'full text' : 'opening and ending only';
      return `#### ${d.chapter.slug} (${d.chapter.wordCount.toLocaleString()} words, ${how})\n\n<file path="${d.chapter.draftPath}"${full ? '' : ' shortened="true"'}>\n${shown}\n</file>`;
    });

    const coverage = this.describeCoverage(chaptersInFull, chaptersExcerpted, canReadFiles);
    const chapterSection = drafts.length > 0
      ? `### The chapters\n\n${coverage}\n\n${chapterBlocks.join('\n\n')}`
      : '';

    const text = [header, sourceSection, notesSection, chapterSection]
      .filter(Boolean)
      .join('\n\n');

    return {
      text,
      tokens: this.tokens.estimate(text),
      chaptersInFull,
      chaptersExcerpted,
      shortenedSources,
    };
  }

  private chaptersFrom(manifest: ProjectManifest): Chapter[] {
    const paths = new Set(manifest.files.map((f) => f.path));
    return manifest.files
      .filter((f) => /^chapters\/[^/]+\/draft\.md$/.test(f.path))
      .map((f) => {
        const slug = f.path.slice('chapters/'.length, -'/draft.md'.length);
        const notesPath = `chapters/${slug}/notes.md`;
        return {
          slug,
          draftPath: f.path,
          notesPath: paths.has(notesPath) ? notesPath : null,
          wordCount: f.wordCount,
        };
      })
      .sort((a, b) => a.slug.localeCompare(b.slug, undefined, { numeric: true }));
  }

  private buildHeader(manifest: ProjectManifest, chapters: Chapter[], today?: string): string {
    const lines: string[] = [
      '## The Book So Far',
      '',
      'This is what is actually on the page right now, gathered for this planning session.',
      'Treat it as the truth about where the story is — not where the pitch said it would go.',
      '',
    ];
    if (today) lines.push(`**Today's date:** ${today}`, '');
    if (chapters.length === 0) {
      lines.push('**Chapters written:** none yet.');
      return lines.join('\n');
    }
    const words = chapters.reduce((sum, c) => sum + c.wordCount, 0);
    lines.push(
      `**Chapters written:** ${chapters.length} (${words.toLocaleString()} words). ` +
        `Everything in the scene outline after \`${chapters[chapters.length - 1].slug}\` is not written yet.`,
      '',
      '| Chapter | Words |',
      '|---------|-------|',
      ...chapters.map((c) => `| \`${c.slug}\` | ${c.wordCount.toLocaleString()} |`),
    );
    return lines.join('\n');
  }

  private describeCoverage(full: string[], excerpted: string[], canReadFiles: boolean): string {
    if (excerpted.length === 0) return 'Every chapter is included in full below.';
    const readHint = canReadFiles
      ? ' Use the Read tool on a chapter\'s `draft.md` when you need its full text.'
      : ' Ask the author about anything you cannot see in an excerpt.';
    const fullPart = full.length > 0
      ? `The most recent ${full.length === 1 ? 'chapter is' : `${full.length} chapters are`} included in full; `
      : '';
    return `The whole draft does not fit in one message. ${fullPart}` +
      `${excerpted.length === 1 ? 'one earlier chapter is' : `${excerpted.length} chapters are`} shown as opening and ending only.${readHint}`;
  }

  private async readIfPresent(bookSlug: string, relativePath: string): Promise<string | null> {
    try {
      if (!(await this.fs.fileExists(bookSlug, relativePath))) return null;
      return await this.fs.readFile(bookSlug, relativePath);
    } catch (err) {
      console.error(`[StoryPlanningDigest] Could not read ${relativePath}:`, err);
      return null;
    }
  }
}

/**
 * Max-min fair split of `budget` across items of the given sizes: small items
 * get everything they need, large items share what is left equally.
 */
export function fairShare(sizes: number[], budget: number): number[] {
  const alloc = new Array<number>(sizes.length).fill(0);
  const order = sizes.map((_, i) => i).sort((a, b) => sizes[a] - sizes[b]);
  let remaining = Math.max(0, budget);
  let left = sizes.length;
  for (const i of order) {
    const share = Math.floor(remaining / left);
    alloc[i] = Math.min(sizes[i], share);
    remaining -= alloc[i];
    left--;
  }
  return alloc;
}

/**
 * Chapter budget split: every chapter first gets an excerpt allowance
 * (capped at CHAPTER_EXCERPT_TOKENS, and sized so about two chapters' worth
 * is left over); the leftover then upgrades chapters to full text from the
 * newest backwards, stopping at the first that won't fit, so the full-text
 * chapters are always the most recent run.
 */
export function chapterAllocation(sizes: number[], budget: number): number[] {
  if (sizes.length === 0) return [];
  const floor = Math.min(Math.floor(Math.max(0, budget) / (sizes.length + 2)), CHAPTER_EXCERPT_TOKENS);
  const alloc = sizes.map((size) => Math.min(size, floor));
  let leftover = Math.max(0, budget) - alloc.reduce((sum, a) => sum + a, 0);
  for (let i = sizes.length - 1; i >= 0; i--) {
    const extra = sizes[i] - alloc[i];
    if (extra > leftover) break;
    alloc[i] = sizes[i];
    leftover -= extra;
  }
  return alloc;
}

/**
 * Shorten text to about `maxTokens`, keeping the opening and the ending and
 * marking the gap. Cuts land on whitespace so words are never split.
 */
export function clip(text: string, maxTokens: number): { text: string; shortened: boolean } {
  const maxChars = Math.max(0, Math.floor(maxTokens)) * CHARS_PER_TOKEN;
  if (text.length <= maxChars) return { text, shortened: false };

  const MARKER_CHARS = 60;
  const keep = Math.max(0, maxChars - MARKER_CHARS);
  if (keep === 0) {
    return { text: `[${countWords(text).toLocaleString()} words left out to fit the model's context]`, shortened: true };
  }
  const headTarget = Math.ceil(keep / 2);
  const tailTarget = keep - headTarget;

  const headCut = text.lastIndexOf(' ', headTarget);
  const head = text.slice(0, headCut > 0 ? headCut : headTarget).trimEnd();
  const tailStartTarget = text.length - tailTarget;
  const tailCut = text.indexOf(' ', tailStartTarget);
  const tail = text.slice(tailCut >= 0 ? tailCut : tailStartTarget).trimStart();

  const omitted = countWords(text.slice(head.length, text.length - tail.length));
  return {
    text: `${head}\n\n[… about ${omitted.toLocaleString()} words left out here …]\n\n${tail}`,
    shortened: true,
  };
}

function countWords(text: string): number {
  return text.split(/\s+/).filter(Boolean).length;
}
