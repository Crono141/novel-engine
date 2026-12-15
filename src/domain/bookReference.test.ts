import { describe, expect, it } from 'vitest';
import { BOOK_REFERENCE_FILES, BOOK_REFERENCE_HEADING, buildBookReference } from './bookReference';

const files = (outline: string | null, bible: string | null, plan: string | null) =>
  BOOK_REFERENCE_FILES.map((f, i) => ({ ...f, content: [outline, bible, plan][i] }));

describe('buildBookReference', () => {
  it('puts the outline, bible and plan in front of Verity, in that order, saying she needn\'t Read them', () => {
    const text = buildBookReference(files('OUTLINE: ch1 infection', 'BIBLE: Kaori, Hana', 'PLAN: two-day fever'), 10_000) ?? '';
    expect(text.startsWith(BOOK_REFERENCE_HEADING)).toBe(true);
    expect(text).toContain('you do not need to Read them');
    expect(text.indexOf('OUTLINE')).toBeLessThan(text.indexOf('BIBLE'));
    expect(text.indexOf('BIBLE')).toBeLessThan(text.indexOf('PLAN'));
    expect(text).toContain('### Scene outline (`source/scene-outline.md`)');
    expect(text).toContain('where it differs from the outline for chapters not yet written, follow the plan');
  });

  it('leaves out files that don\'t exist, and is absent when none do', () => {
    const text = buildBookReference(files('OUTLINE', null, '  '), 10_000) ?? '';
    expect(text).toContain('OUTLINE');
    expect(text).not.toContain('Story bible');
    expect(text).not.toContain('Story plan');
    expect(buildBookReference(files(null, null, null), 10_000)).toBeNull();
  });

  it('shortens each file to fit a small budget, saying where it was cut', () => {
    const text = buildBookReference(files('o'.repeat(4000), 'b'.repeat(4000), null), 1000) ?? '';
    expect(text).toContain('(…cut here to fit — Read `source/scene-outline.md` for the rest.)');
    expect(text).toContain('(…cut here to fit — Read `source/story-bible.md` for the rest.)');
    expect(text.length).toBeLessThan(5000);
  });
});
