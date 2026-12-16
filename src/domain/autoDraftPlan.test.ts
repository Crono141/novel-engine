import { describe, expect, it } from 'vitest';
import {
  DEFAULT_CHAPTER_LENGTH,
  autoDraftPrompt,
  continuePrompt,
  isStoryChapter,
  outlineChapters,
  parseLengthTarget,
  suggestedChapterLength,
  validChapterLength,
} from './autoDraftPlan';

const OUTLINE = `# Scene Outline — A Book

## Chapter One: The Temperature of Small Things
Beats.
## Chapter Two: A Warm Room
Beats.
## Chapter Three: The Fever
Beats.

## Chapters 4–9: The Middle
Group note, not a chapter.

### Chapter Four: The Return & The Mask
Beats.
**Length target:** 7,000–8,000 words
### Chapter Five: The Bridge
Beats. Length: about 4,500 words.
### Chapter 10 — Numbers work too

## Open Threads / Narrative Debts
- Length target: 99,000 words (not a chapter's)
`;

describe('outlineChapters', () => {
  it('lists single chapters in order, skipping group headings, with each one\'s own target', () => {
    const chapters = outlineChapters(OUTLINE);
    expect(chapters.map((c) => c.heading)).toEqual([
      'Chapter One: The Temperature of Small Things',
      'Chapter Two: A Warm Room',
      'Chapter Three: The Fever',
      'Chapter Four: The Return & The Mask',
      'Chapter Five: The Bridge',
      'Chapter 10 — Numbers work too',
    ]);
    expect(chapters[3].target).toEqual({ min: 7000, max: 8000 });
    expect(chapters[4].target).toEqual({ min: 3600, max: 5400 });
    expect(chapters[5].target).toBeUndefined();
    expect(chapters[0].target).toBeUndefined();
  });

  it('is empty for an outline without chapter headings', () => {
    expect(outlineChapters('Just notes.')).toEqual([]);
  });
});

describe('parseLengthTarget', () => {
  it('reads ranges, single figures and k', () => {
    expect(parseLengthTarget('Length target: 3,000 to 6,000 words')).toEqual({ min: 3000, max: 6000 });
    expect(parseLengthTarget('Length: 5k words')).toEqual({ min: 4000, max: 6000 });
    expect(parseLengthTarget('Nothing here about words')).toBeUndefined();
  });
});

describe('chapter length', () => {
  it('suggests a range in round 500s from the drafted chapters', () => {
    expect(suggestedChapterLength([3128, 5381, 4565])).toEqual({ min: 3000, max: 5500 });
    expect(suggestedChapterLength([106, 2])).toEqual(DEFAULT_CHAPTER_LENGTH); // front matter only
    expect(suggestedChapterLength([2100, 2200])).toEqual({ min: 2000, max: 3000 });
  });

  it('only story chapters count', () => {
    expect(['00-0-copyright', '00-1-dedication', '01-infection', '12-end', 'notes'].filter(isStoryChapter)).toEqual(['01-infection', '12-end']);
  });

  it('accepts only a usable saved range', () => {
    expect(validChapterLength({ min: 3000, max: 6000 })).toEqual({ min: 3000, max: 6000 });
    expect(validChapterLength({ min: 6000, max: 3000 })).toBeUndefined();
    expect(validChapterLength({ min: '3000', max: 6000 })).toBeUndefined();
    expect(validChapterLength(undefined)).toBeUndefined();
  });
});

describe('prompts', () => {
  it('gives the target and says to build the chapter scene by scene', () => {
    const prompt = autoDraftPrompt({ min: 3000, max: 6000 });
    expect(prompt).toContain('about 4,500 words — at least 3,000, and no more than about 6,000');
    expect(prompt).toContain('"append": true');
    expect(prompt).toContain('DRAFT_COMPLETE');
    expect(prompt).not.toContain('The next one should be');
  });

  it('asks for a short chapter to be continued, not rewritten', () => {
    const prompt = continuePrompt('04-return', 904, { min: 3000, max: 6000 });
    expect(prompt).toContain('chapters/04-return/draft.md is 904 words');
    expect(prompt).toContain('Deepen the scenes that are there first');
    expect(prompt).toContain('using Edit');
    expect(prompt).toContain('Only if a beat the outline gives this chapter is missing altogether');
    expect(prompt).toContain("Don't rewrite the chapter whole");
  });
});
