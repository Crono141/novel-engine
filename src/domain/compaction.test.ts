import { describe, expect, it } from 'vitest';
import { cleanSummary, messagesToSummarize, summarizerInput, summaryChunks, summaryTokenTarget } from './compaction';

const sized = (...tokens: number[]) => tokens.map((t) => ({ tokens: t }));

describe('messagesToSummarize', () => {
  it('keeps the recent messages that fit in about a seventh of the room, and summarizes the rest', () => {
    // Room 10,000 → keep up to 1,400 tokens of recent messages.
    expect(messagesToSummarize(sized(500, 500, 500, 500, 500, 500), 10_000)).toBe(4);
  });

  it('always keeps the newest message, even when it alone is larger', () => {
    expect(messagesToSummarize(sized(100, 100, 5_000), 10_000)).toBe(2);
  });

  it('has nothing to summarize when everything fits', () => {
    expect(messagesToSummarize(sized(100, 100), 10_000)).toBe(0);
  });
});

describe('summaryTokenTarget', () => {
  it('is about 6% of the room, within sensible bounds', () => {
    expect(summaryTokenTarget(50_000)).toBe(3_000);
    expect(summaryTokenTarget(2_000)).toBe(600);
    expect(summaryTokenTarget(500_000)).toBe(6_000);
  });
});

describe('summaryChunks', () => {
  it('splits into runs that each fit one call, oldest first; an oversized message is a run of its own', () => {
    const chunks = summaryChunks(sized(400, 400, 400, 2_000, 100), 1_000);
    expect(chunks.map((c) => c.map((m) => m.tokens))).toEqual([[400, 400], [400], [2_000], [100]]);
  });
});

describe('summarizerInput / cleanSummary', () => {
  it('puts the previous summary first and labels who said what', () => {
    const text = summarizerInput('## Decisions made\n- A.', [{ role: 'user', content: 'Hi' }, { role: 'assistant', content: 'Hello' }], 'Verity');
    expect(text.indexOf('## Previous summary')).toBeLessThan(text.indexOf('### Writer'));
    expect(text).toContain('### Verity\n\nHello');
  });

  it('removes thinking tags and a wrapping code fence', () => {
    expect(cleanSummary('<think>hmm</think>\n```markdown\n## Decisions made\n- A.\n```')).toBe('## Decisions made\n- A.');
  });
});
