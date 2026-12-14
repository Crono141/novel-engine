import { describe, expect, it } from 'vitest';
import { CHANGE_RECORD_HEADING, excerpt, failureReason, formatChangeRecord, unresolvedFailures, type RecordedChange } from './changeRecord';

const CH2 = 'chapters/02-onset/draft.md';

describe('formatChangeRecord', () => {
  it('lists what changed, with the old and new text, and what was not made', () => {
    const record = formatChangeRecord([
      { kind: 'edit', path: CH2, before: 'the teacher, Mr. Sato', after: 'the teacher, Mr. Ito' },
      { kind: 'failed', path: CH2, tool: 'Edit', before: 'The television was loud enough to hear', after: 'x', reason: "the text it replaces wasn't found in the file" },
      { kind: 'write', path: 'source/story-bible.md', created: false, words: 1234 },
    ]);
    expect(record).toBe([
      `${CHANGE_RECORD_HEADING} (recorded by Novel Engine)`,
      '- `chapters/02-onset/draft.md`: "the teacher, Mr. Sato" → "the teacher, Mr. Ito" (4 → 4 words)',
      '- `source/story-bible.md`: rewritten in full (1,234 words)',
      '- **Not made** — `chapters/02-onset/draft.md`: replacing "The television was loud enough to hear" (the text it replaces wasn\'t found in the file)',
    ].join('\n'));
  });

  it('says so when nothing landed, and is absent when nothing was tried', () => {
    const record = formatChangeRecord([{ kind: 'failed', path: CH2, tool: 'Edit', before: 'gone', reason: 'x' }]);
    expect(record).toContain('- No file was changed.');
    expect(record).toContain('**Not made**');
    expect(formatChangeRecord([])).toBeNull();
  });

  it('a failed edit that a later edit made good is not listed as not made', () => {
    const changes: RecordedChange[] = [
      { kind: 'failed', path: CH2, tool: 'Edit', before: 'Hana  said gently.', after: 'Hana said quietly.', reason: 'x' },
      { kind: 'edit', path: CH2, before: 'Hana said.', after: 'Hana said quietly.' },
    ];
    expect(unresolvedFailures(changes)).toEqual([]);
    expect(formatChangeRecord(changes)).not.toContain('Not made');
  });
});

describe('helpers', () => {
  it('shortens long passages to their opening and end', () => {
    const long = `${'word '.repeat(60)}the very end.`;
    const short = excerpt(long);
    expect(short.length).toBeLessThanOrEqual(163);
    expect(short).toContain(' … ');
    expect(short.endsWith('the very end.')).toBe(true);
    expect(excerpt('  a\n short   line ')).toBe('a short line');
  });

  it('puts tool errors in plain words', () => {
    expect(failureReason('Edit failed: old_string not found in x.md. The closest passage…')).toBe("the text it replaces wasn't found in the file");
    expect(failureReason('Edit failed: old_string appears multiple times in x.md.')).toBe('the text it replaces appears more than once');
    expect(failureReason('Error executing Write: Missing required parameter: content')).toBe('Missing required parameter: content');
  });
});
