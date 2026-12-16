/**
 * What Auto Draft is about to write, and how long each chapter should be.
 *
 * The author sets a word range per chapter for the book (saved in about.json);
 * a chapter in the scene outline can carry its own "Length target:" line,
 * which wins for that chapter. The prompts tell Verity the target and to
 * build the chapter scene by scene; a chapter that comes in under the minimum
 * is sent back to be continued.
 */

import { NEXT_CHAPTER_FOLDER_RULE } from './constants';

export type ChapterLength = { min: number; max: number };

/** Used when a book has no drafted chapters to go by. */
export const DEFAULT_CHAPTER_LENGTH: ChapterLength = { min: 3000, max: 5000 };

/** How many times a short chapter is sent back to be continued. */
export const MAX_CONTINUATIONS = 3;

export type OutlineChapter = {
  /** The heading as written, e.g. "Chapter Four: The Return & The Mask". */
  heading: string;
  /** The chapter's own length target from the outline, if it gives one. */
  target?: ChapterLength;
};

const NUMBER_WORDS = [
  'zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten',
  'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen', 'twenty',
  'twenty-one', 'twenty-two', 'twenty-three', 'twenty-four', 'twenty-five', 'twenty-six', 'twenty-seven', 'twenty-eight', 'twenty-nine', 'thirty',
];

/** A single chapter's heading ("## Chapter 4: …", "### Chapter Four — …"); not "Chapters 4–9". */
const CHAPTER_HEADING = new RegExp(
  String.raw`^#{1,4}\s*\**\s*chapter\s+(\d+|${NUMBER_WORDS.slice(1).join('|')})\b`,
  'i',
);

const toNumber = (s: string): number => Number(s.replace(/[,\s.]/g, ''));

/** A length target written in an outline section, e.g. "Length target: 7,000–8,000 words". */
export function parseLengthTarget(text: string): ChapterLength | undefined {
  const m = /length\s*(?:target)?\**\s*:\**\s*(?:about|around|~)?\s*([\d][\d,.]*)\s*(?:(?:–|—|-|to)\s*([\d][\d,.]*))?\s*(k\b)?\s*words?/i.exec(text);
  if (!m) return undefined;
  const scale = m[3] ? 1000 : 1;
  const a = toNumber(m[1]) * scale;
  const b = m[2] ? toNumber(m[2]) * scale : undefined;
  if (!Number.isFinite(a) || a < 100) return undefined;
  if (b !== undefined && Number.isFinite(b) && b >= a) return { min: a, max: b };
  // A single figure: about that many words.
  return { min: Math.round(a * 0.8), max: Math.round(a * 1.2) };
}

/** The chapters planned in the scene outline, in order, with any length target each gives. */
export function outlineChapters(outline: string): OutlineChapter[] {
  const lines = outline.split('\n');
  const chapters: { heading: string; body: string[] }[] = [];
  let current: { heading: string; body: string[] } | null = null;
  for (const line of lines) {
    if (CHAPTER_HEADING.test(line.trim())) {
      current = { heading: line.trim().replace(/^#+\s*/, '').replace(/\*\*/g, '').trim(), body: [] };
      chapters.push(current);
    } else if (/^#{1,4}\s/.test(line.trim())) {
      // Any other heading ends the chapter's section (a group heading, "Open Threads", …).
      current = null;
    } else if (current) {
      current.body.push(line);
    }
  }
  return chapters.map((c) => {
    const target = parseLengthTarget(c.body.join('\n'));
    return target ? { heading: c.heading, target } : { heading: c.heading };
  });
}

/** Story chapter folders: numbered 01 and up (front matter like 00-0-copyright doesn't count). */
export function isStoryChapter(folder: string): boolean {
  const m = /^(\d+)/.exec(folder);
  return !!m && Number(m[1]) >= 1;
}

/** A starting range from the chapters drafted so far, in round 500s. */
export function suggestedChapterLength(storyChapterWords: number[]): ChapterLength {
  const counts = storyChapterWords.filter((w) => w >= 300);
  if (counts.length === 0) return DEFAULT_CHAPTER_LENGTH;
  const min = Math.max(500, Math.floor(Math.min(...counts) / 500) * 500);
  const max = Math.max(min + 1000, Math.ceil(Math.max(...counts) / 500) * 500);
  return { min, max };
}

/** A saved range, if it is a usable one. */
export function validChapterLength(value: unknown): ChapterLength | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const { min, max } = value as Record<string, unknown>;
  if (typeof min !== 'number' || typeof max !== 'number') return undefined;
  if (!Number.isFinite(min) || !Number.isFinite(max) || min < 100 || max < min) return undefined;
  return { min: Math.round(min), max: Math.round(max) };
}

const fmt = (n: number): string => n.toLocaleString('en-US');

/** The target sentence for one chapter. */
export function lengthLine(length: ChapterLength): string {
  const aim = Math.round((length.min + length.max) / 2 / 100) * 100;
  return `about ${fmt(aim)} words — at least ${fmt(length.min)}, and no more than about ${fmt(length.max)}`;
}

/** The prompt for each Auto Draft chapter. */
export function autoDraftPrompt(length: ChapterLength, next?: OutlineChapter): string {
  const target = next?.target ?? length;
  const which = next ? ` The next one should be "${next.heading}".` : '';
  return `Write the next chapter of this novel according to the scene outline.${which}

Instructions:
1. Read source/scene-outline.md to identify all planned chapters in order. If source/story-plan.md exists, read it too — it holds the big-picture direction the author agreed with Spark, and where it differs from the outline for chapters not yet written, follow the story plan.
2. Check the chapters/ directory to see which chapters already have a draft.md.
3. Find the next chapter that is missing a draft.md and write the complete prose for it. ${NEXT_CHAPTER_FOLDER_RULE}
4. Length: ${lengthLine(target)}. Build the chapter scene by scene rather than in one go: create draft.md with the opening scene, then add each following scene to the end of the file (Write with "append": true) until every beat the outline gives this chapter is on the page. Give each scene room — dialogue, sensation and interiority as the voice profile describes — rather than summarizing it; a beat the outline gives one line still deserves a full scene.
5. After writing the chapter, update source/story-bible.md to record any new characters, locations, or significant plot developments introduced.
6. If all chapters in the scene outline already have draft files, respond with only the text: DRAFT_COMPLETE`;
}

/** Sent when a chapter came in under its minimum. */
export function continuePrompt(chapterFolder: string, words: number, length: ChapterLength): string {
  return `chapters/${chapterFolder}/draft.md is ${fmt(words)} words; this chapter should be ${lengthLine(length)}. Lengthen it:\n`
    + `1. Read the chapter and its part of source/scene-outline.md.\n`
    + `2. Most chapters come up short because their scenes are rushed, not because scenes are missing. Deepen the scenes that are there first: `
    + `pick the thinnest passages and replace each with a fuller version using Edit (old_string copied exactly from the chapter) — more sensory detail, interiority, dialogue and room to breathe, as the voice profile describes. Add no new events.\n`
    + `3. Only if a beat the outline gives this chapter is missing altogether, write it where it belongs (at the end: Write with "append": true).\n`
    + `Don't rewrite the chapter whole, don't repeat a scene that is already there, and don't start the next chapter.`;
}
