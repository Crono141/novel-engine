import { describe, expect, it } from 'vitest';
import { attachmentForAgent, buildAttachment, markdownBlocks, paragraphRange, type SelectedPassage } from './selectedPassage';

const chapter = ['# Chapter Three', 'Kaori woke early.', 'The fever had broken.', '', 'She ran a bath.', '', '* * *', '', 'At school, nothing felt the same.'].join('\n');
const passage = (over: Partial<SelectedPassage> = {}): SelectedPassage => ({
  path: 'chapters/03-saturation/draft.md',
  chapterTitle: 'Ch 3 — Saturation',
  startBlock: 1,
  endBlock: 2,
  blockCount: 5,
  selectedText: 'Kaori woke early. The fever had broken.\n\nShe ran a bath.',
  ...over,
});

describe('markdownBlocks', () => {
  it('returns each top-level block\'s exact Markdown', () => {
    expect(markdownBlocks(chapter)).toEqual([
      '# Chapter Three',
      'Kaori woke early.\nThe fever had broken.',
      'She ran a bath.',
      '* * *',
      'At school, nothing felt the same.',
    ]);
  });
});

describe('buildAttachment', () => {
  it('maps the selection onto the source paragraphs and keeps their exact Markdown', () => {
    const a = buildAttachment(passage(), chapter);
    expect(a).toMatchObject({ firstParagraph: 2, lastParagraph: 3, paragraphCount: 5 });
    expect(a.sourceExcerpt).toBe('Kaori woke early.\nThe fever had broken.\n\nShe ran a bath.');
    expect(paragraphRange(a)).toBe('¶2–3');
  });

  it('maps proportionally when the view counted blocks differently', () => {
    const a = buildAttachment(passage({ startBlock: 8, endBlock: 9, blockCount: 10 }), chapter);
    expect(a.firstParagraph).toBe(5);
    expect(a.lastParagraph).toBe(5);
  });

  it('keeps the first and last paragraphs of a long selection and says what it left out', () => {
    const long = Array.from({ length: 12 }, (_, i) => `Paragraph ${i + 1}. ${'word '.repeat(80)}`).join('\n\n');
    const a = buildAttachment(passage({ startBlock: 0, endBlock: 11, blockCount: 12, selectedText: long }), long, 1_500);
    expect(a.omitted).toEqual({ from: 3, to: 10 });
    expect(a.sourceExcerpt).toContain('Paragraph 1.');
    expect(a.sourceExcerpt).toContain('Paragraph 12.');
    expect(a.sourceExcerpt).not.toContain('Paragraph 6.');
    expect(a.sourceExcerpt).toContain('paragraphs 3–10 left out — read them in chapters/03-saturation/draft.md');
    expect(a.selectedText.length).toBeLessThan(1_600);
  });
});

describe('attachmentForAgent', () => {
  it('tells the agent where the passage is, what was selected, and the exact source to edit', () => {
    const text = attachmentForAgent(buildAttachment(passage({ selectedText: 'The fever had broken.' }), chapter));
    expect(text).toContain('[The writer selected a passage in Ch 3 — Saturation (`chapters/03-saturation/draft.md`), paragraphs 2–3 of 5.');
    expect(text).toContain('Selected text:\n"""\nThe fever had broken.\n"""');
    expect(text).toContain('use this text when editing');
  });

  it('leaves out the source copy when it is the same as the selection (RAW)', () => {
    const raw = passage({ startBlock: 2, endBlock: 2, selectedText: 'She ran a bath.' });
    expect(attachmentForAgent(buildAttachment(raw, chapter))).not.toContain('use this text when editing');
  });
});
