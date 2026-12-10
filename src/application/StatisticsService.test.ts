import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { StatisticsService } from './StatisticsService';
import { makeConversation, makeDb, makeUsage } from '../test/db';
import { makeFakeFs, type FakeFileSystem } from '../test/fakes';

// Cost model under test (see domain/usageCost.ts): a provider-reported cost is
// used as is; otherwise the model's MODEL_PRICING (opus: $4/M input, $20/M
// output on output + thinking); unpriced models (local) cost $0. Rounded to cents.

let db: ReturnType<typeof makeDb>;
let fs: FakeFileSystem;
let service: StatisticsService;

beforeEach(() => {
  db = makeDb();
  fs = makeFakeFs(
    {
      'chapters/00-0-copyright/draft.md': 'legal boilerplate text',
      'chapters/01-first/draft.md': 'one two three four five',
      'chapters/02-second/draft.md': 'six seven eight',
    },
    { bookSlug: 'book-a' }
  );
  service = new StatisticsService(db, fs);
});

afterEach(() => {
  db.close();
});

function seedUsage(): void {
  const a = makeConversation(db, { bookSlug: 'book-a', agentName: 'Spark', pipelinePhase: 'pitch' });
  const b = makeConversation(db, { bookSlug: 'book-a', agentName: 'Verity', pipelinePhase: null });
  const c = makeConversation(db, { bookSlug: 'book-b', agentName: 'Spark', pipelinePhase: 'first-draft' });
  // a: older Claude record without a reported cost → priced at Opus rates
  makeUsage(db, a.id, { inputTokens: 1_000_000, outputTokens: 100_000, thinkingTokens: 100_000, model: 'opus' });
  // b: local model → $0
  makeUsage(db, b.id, { inputTokens: 500_000, outputTokens: 0, thinkingTokens: 0, model: 'gemma4-12b' });
  // c: Claude CLI call that reported its own cost → used as is
  makeUsage(db, c.id, { inputTokens: 200_000, outputTokens: 40_000, thinkingTokens: 0, model: 'opus', costUsd: 1.23 });
}

describe('getStatistics', () => {
  it('aggregates totals and estimates cost from the default pricing entry', async () => {
    seedUsage();

    const stats = await service.getStatistics();

    expect(stats.totalTokens).toEqual({ input: 1_700_000, output: 140_000, thinking: 100_000 });
    expect(stats.conversationCount).toBe(3);
    // a: 1M * $4/M + 200k * $20/M = 8.00; b: 0; c: reported 1.23
    expect(stats.totalCostEstimate).toBe(9.23);
    expect(stats.usageOverTime).toHaveLength(1); // all seeded today
    expect(stats.usageOverTime[0]).toMatchObject({
      inputTokens: 1_700_000,
      outputTokens: 140_000,
      thinkingTokens: 100_000,
    });
  });

  it('breaks usage down per agent with hand-computed costs, ordered by total tokens', async () => {
    seedUsage();

    const { perAgent } = await service.getStatistics();

    expect(perAgent.map((r) => r.agentName)).toEqual(['Spark', 'Verity']);
    // Spark: a 8.00 + c 1.23
    expect(perAgent[0]).toMatchObject({
      inputTokens: 1_200_000,
      outputTokens: 140_000,
      thinkingTokens: 100_000,
      conversationCount: 2,
      estimatedCost: 9.23,
    });
    // Verity: local model → $0
    expect(perAgent[1]).toMatchObject({ inputTokens: 500_000, estimatedCost: 0 });
  });

  it('breaks usage down per phase, bucketing NULL pipeline phase as adhoc', async () => {
    seedUsage();

    const { perPhase } = await service.getStatistics();

    const byPhase = Object.fromEntries(perPhase.map((r) => [r.phase, r.estimatedCost]));
    expect(byPhase).toEqual({ pitch: 8, adhoc: 0, 'first-draft': 1.23 });
  });

  it('scopes usage, history, and chapter words to the requested book', async () => {
    seedUsage();
    db.recordWordCountSnapshot('book-a', 8, 3);
    db.recordWordCountSnapshot('book-b', 999, 9);

    const stats = await service.getStatistics('book-a');

    expect(stats.totalTokens).toEqual({ input: 1_500_000, output: 100_000, thinking: 100_000 });
    expect(stats.conversationCount).toBe(2);
    expect(stats.wordCountHistory.map((s) => s.wordCount)).toEqual([8]);
    // fs fake: front matter 0 words, body chapters counted, sorted
    expect(stats.wordsPerChapter).toEqual([
      { slug: '00-0-copyright', wordCount: 0 },
      { slug: '01-first', wordCount: 5 },
      { slug: '02-second', wordCount: 3 },
    ]);
  });

  it('omits wordsPerChapter when no book is given', async () => {
    seedUsage();
    expect((await service.getStatistics()).wordsPerChapter).toEqual([]);
  });

  it('returns empty wordsPerChapter when the filesystem read fails', async () => {
    fs.countWordsPerChapter = async () => {
      throw new Error('book gone');
    };
    const stats = await service.getStatistics('book-a');
    expect(stats.wordsPerChapter).toEqual([]);
  });

  it('returns zeroed shapes for an empty database', async () => {
    const stats = await service.getStatistics();

    expect(stats).toMatchObject({
      usageOverTime: [],
      perAgent: [],
      perPhase: [],
      wordCountHistory: [],
      totalCostEstimate: 0,
      totalTokens: { input: 0, output: 0, thinking: 0 },
      conversationCount: 0,
    });
  });
});

describe('recordWordCountSnapshot', () => {
  it('records body-word totals and chapter count (front matter counts as a chapter at 0 words)', async () => {
    await service.recordWordCountSnapshot('book-a');

    const history = db.getWordCountHistory('book-a');
    expect(history).toHaveLength(1);
    expect(history[0]).toMatchObject({ bookSlug: 'book-a', wordCount: 8, chapterCount: 3 });
  });

  it('silently skips when the filesystem read fails', async () => {
    fs.countWordsPerChapter = async () => {
      throw new Error('book gone');
    };

    await expect(service.recordWordCountSnapshot('book-a')).resolves.toBeUndefined();
    expect(db.getWordCountHistory('book-a')).toEqual([]);
  });
});
