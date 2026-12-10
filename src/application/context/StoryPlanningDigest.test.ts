import { afterEach, describe, expect, it, vi } from 'vitest';
import { CHARS_PER_TOKEN } from '@domain/constants';
import { makeFakeFs } from '../../test/fakes';
import { StoryPlanningDigestBuilder, chapterAllocation, clip, fairShare } from './StoryPlanningDigest';

afterEach(() => {
  vi.restoreAllMocks();
});

/** A chapter of roughly `words` words with recognisable opening/ending markers. */
function chapterText(n: number, words: number): string {
  const body = Array.from({ length: words - 2 }, (_, i) => `w${i}`).join(' ');
  return `OPEN-${n} ${body} END-${n}`;
}

function bookFiles(chapterWords: number[]): Record<string, string> {
  const files: Record<string, string> = {
    'source/pitch.md': '# Pitch\nA lighthouse keeper hears the sea talk.',
    'source/scene-outline.md': '# Outline\n## Ch 1\nArrival.\n## Ch 2\nThe voice.\n## Ch 3\nUnwritten turn.',
    'source/story-bible.md': '# Bible\nMara — keeper.',
    'source/voice-profile.md': '# Voice\nSpare, cold.',
    'source/story-plan.md': '# Story Plan\n## Plan — earlier\nMidpoint at the storm.',
  };
  chapterWords.forEach((words, i) => {
    const slug = `${String(i + 1).padStart(2, '0')}-chapter`;
    files[`chapters/${slug}/draft.md`] = chapterText(i + 1, words);
  });
  files['chapters/01-chapter/notes.md'] = 'Author note: the gull is a clue.';
  return files;
}

async function build(files: Record<string, string>, budgetTokens: number, canReadFiles = true, today?: string) {
  const fs = makeFakeFs(files);
  const manifest = await fs.getProjectManifest('test-book');
  return new StoryPlanningDigestBuilder(fs).build({ bookSlug: 'test-book', manifest, budgetTokens, canReadFiles, today });
}

describe('StoryPlanningDigestBuilder', () => {
  it('includes every source document, the chapter notes and all chapters in full when they fit', async () => {
    const digest = await build(bookFiles([300, 300]), 50_000);

    expect(digest.text).toContain('## The Book So Far');
    expect(digest.text).toContain('**Chapters written:** 2');
    expect(digest.text).toContain('after `02-chapter` is not written yet');
    for (const marker of ['A lighthouse keeper', 'Unwritten turn.', 'Mara — keeper.', 'Spare, cold.', 'Midpoint at the storm.', 'the gull is a clue']) {
      expect(digest.text).toContain(marker);
    }
    expect(digest.text).toContain('<file path="source/pitch.md">');
    expect(digest.text).toContain('Every chapter is included in full below.');
    expect(digest.chaptersInFull).toEqual(['01-chapter', '02-chapter']);
    expect(digest.chaptersExcerpted).toEqual([]);
    expect(digest.shortenedSources).toEqual([]);
    expect(digest.text).toContain('w295'); // chapter bodies are word for word
  });

  it('keeps the most recent chapters in full and shows earlier ones as opening and ending within a tight budget', async () => {
    // ~2,500 tokens per chapter, ~15,000 in all — does not fit in 12,000
    const digest = await build(bookFiles([2_000, 2_000, 2_000, 2_000, 2_000, 2_000]), 12_000);

    expect(digest.tokens).toBeLessThanOrEqual(12_000 * 1.05);
    expect(digest.chaptersInFull.length).toBeGreaterThan(0);
    expect(digest.chaptersExcerpted.length).toBeGreaterThan(0);
    // Full-text chapters are the newest run
    expect(digest.chaptersInFull.at(-1)).toBe('06-chapter');
    expect(digest.chaptersExcerpted[0]).toBe('01-chapter');
    // Excerpts keep the opening and the ending of each chapter
    expect(digest.text).toContain('OPEN-1');
    expect(digest.text).toContain('END-1');
    expect(digest.text).toMatch(/\[… about [\d,]+ words left out here …\]/);
    expect(digest.text).toContain('Use the Read tool on a chapter\'s `draft.md`');
    expect(digest.text).toMatch(/#### 01-chapter \([\d,]+ words, opening and ending only\)/);
  });

  it('tells a model without file tools to ask the author instead of reading', async () => {
    const digest = await build(bookFiles([3_000, 3_000, 3_000]), 4_000, false);

    expect(digest.chaptersExcerpted.length).toBeGreaterThan(0);
    expect(digest.text).toContain('Ask the author about anything you cannot see in an excerpt.');
    expect(digest.text).not.toContain('Read tool');
  });

  it('shortens oversized source documents and reports them', async () => {
    const files = bookFiles([100]);
    files['source/story-bible.md'] = 'BIBLE-START ' + 'lore '.repeat(20_000) + 'BIBLE-END';
    const digest = await build(files, 6_000);

    expect(digest.shortenedSources).toEqual(['source/story-bible.md']);
    expect(digest.text).toContain('<file path="source/story-bible.md" shortened="true">');
    expect(digest.text).toContain('BIBLE-START');
    expect(digest.text).toContain('BIBLE-END');
    expect(digest.tokens).toBeLessThanOrEqual(6_000 * 1.05);
  });

  it("states today's date when given, so dated plan sections are right", async () => {
    expect((await build(bookFiles([10]), 10_000, true, '2026-12-10')).text).toContain("**Today's date:** 2026-12-10");
    expect((await build(bookFiles([10]), 10_000)).text).not.toContain("Today's date");
  });

  it('says so when no chapters are written yet', async () => {
    const digest = await build({ 'source/pitch.md': 'pitch text' }, 10_000);

    expect(digest.text).toContain('**Chapters written:** none yet.');
    expect(digest.text).not.toContain('### The chapters');
    expect(digest.chaptersInFull).toEqual([]);
  });

  it('orders chapters numerically and skips unreadable files with an error log', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const fs = makeFakeFs({
      'chapters/10-ten/draft.md': 'ten',
      'chapters/2-two/draft.md': 'two',
      'source/pitch.md': 'p',
    });
    const manifest = await fs.getProjectManifest('test-book');
    const readFile = fs.readFile.bind(fs);
    fs.readFile = async (slug: string, path: string) => {
      if (path === 'source/pitch.md') throw new Error('EACCES');
      return readFile(slug, path);
    };

    const digest = await new StoryPlanningDigestBuilder(fs).build({
      bookSlug: 'test-book', manifest, budgetTokens: 10_000, canReadFiles: true,
    });

    expect(digest.chaptersInFull).toEqual(['2-two', '10-ten']);
    expect(digest.text).not.toContain('source/pitch.md');
    expect(error).toHaveBeenCalledWith(expect.stringContaining('Could not read source/pitch.md'), expect.any(Error));
  });
});

describe('fairShare', () => {
  it('gives small items what they need and splits the rest evenly', () => {
    expect(fairShare([10, 1_000, 1_000], 610)).toEqual([10, 300, 300]);
    expect(fairShare([5, 5], 100)).toEqual([5, 5]);
    expect(fairShare([], 100)).toEqual([]);
    expect(fairShare([50], -10)).toEqual([0]);
  });
});

describe('chapterAllocation', () => {
  it('upgrades the newest chapters to full text first, then stops', () => {
    // floor = min(3000/6, 1500) = 500 → leftover 1000 is not enough for any chapter
    expect(chapterAllocation([2_000, 2_000, 2_000, 2_000], 3_000)).toEqual([500, 500, 500, 500]);
    // floor = 1316 → leftover 2636 upgrades the three newest (684 each); the oldest does not fit
    expect(chapterAllocation([2_000, 2_000, 2_000, 2_000], 7_900)).toEqual([1_316, 2_000, 2_000, 2_000]);
    // a chapter that does not fit stops the upgrade run, even if an older one would fit
    expect(chapterAllocation([1_600, 4_000, 2_000], 5_000)).toEqual([1_000, 1_000, 2_000]);
    expect(chapterAllocation([100, 200], 10_000)).toEqual([100, 200]);
    expect(chapterAllocation([], 10)).toEqual([]);
  });
});

describe('clip', () => {
  it('returns short text unchanged', () => {
    expect(clip('a b c', 10)).toEqual({ text: 'a b c', shortened: false });
  });

  it('keeps the opening and ending, cut on word boundaries', () => {
    const text = Array.from({ length: 2_000 }, (_, i) => `word${i}`).join(' ');
    const result = clip(text, 100);

    expect(result.shortened).toBe(true);
    expect(result.text.length).toBeLessThanOrEqual(100 * CHARS_PER_TOKEN + 20);
    expect(result.text.startsWith('word0 word1')).toBe(true);
    expect(result.text.endsWith('word1999')).toBe(true);
    expect(result.text).toMatch(/word\d+\n\n\[… about [\d,]+ words left out here …\]\n\nword\d+/);
  });

  it('collapses to a word count when there is no room at all', () => {
    expect(clip('one two three four five six seven eight nine ten eleven twelve thirteen', 0)).toEqual({
      text: "[13 words left out to fit the model's context]",
      shortened: true,
    });
  });
});
