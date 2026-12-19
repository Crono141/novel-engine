import { describe, expect, it } from 'vitest';
import { CHANGE_RECORD_HEADING, excerpt, failureReason, formatChangeRecord, ownChangeListNote, splitChangeRecord, unresolvedFailures, writesOwnChangeList, type RecordedChange } from './changeRecord';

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

  it('a garbled call (more than the path in file_path) is made good by the retry that landed', () => {
    const changes: RecordedChange[] = [
      { kind: 'failed', path: `${CH2}, new_string: "I drifted to my seat"`, tool: 'Edit', before: 'I made my way to my seat', reason: 'no such file' },
      { kind: 'edit', path: CH2, before: 'I made my way to my seat', after: 'I drifted to my seat' },
    ];
    expect(unresolvedFailures(changes)).toEqual([]);
  });

  it('a repeat of an edit already made earlier in the reply is not a failure', () => {
    const passage = 'I felt my posture stiffen, my shoulders squaring as I fought the urge to lean toward Hiro.';
    const better = 'I felt my posture stiffen, my shoulders squaring against the pull of the day ahead.';
    const changes: RecordedChange[] = [
      { kind: 'edit', path: CH2, before: passage, after: better },
      { kind: 'failed', path: CH2, tool: 'Edit', before: passage, after: better, reason: "the text it replaces wasn't found in the file" },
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
    expect(failureReason("Error executing Write: ENAMETOOLONG: name too long, open '/home/x'")).toBe('the tool call came through garbled');
  });
});

describe('splitChangeRecord', () => {
  it("turns the app's record into the edits it made, and takes it out of the reply's words", () => {
    const record = formatChangeRecord([
      { kind: 'edit', path: CH2, before: 'heads turned', after: 'heads snapped' },
      { kind: 'write', path: 'source/notes.md', created: true, words: 12 },
      { kind: 'failed', path: CH2, tool: 'Edit', before: 'gone line', reason: "the text it replaces wasn't found in the file" },
    ]);
    const { text, toolCalls } = splitChangeRecord(`I tightened the verbs.\n\n---\n\n${record}`);
    expect(text).toBe('I tightened the verbs.');
    expect(toolCalls).toEqual([
      { name: 'Edit', arguments: { file_path: CH2, old_string: 'heads turned', new_string: 'heads snapped' }, result: `Successfully edited ${CH2}` },
      { name: 'Write', arguments: { file_path: 'source/notes.md', content: '(12 words — not repeated here)' }, result: 'Successfully wrote source/notes.md' },
      { name: 'Edit', arguments: { file_path: CH2, old_string: 'gone line', new_string: '…' }, result: "Edit failed: the text it replaces wasn't found in the file" },
    ]);
  });

  it('drops a change list the agent wrote itself, keeping the rest of its words', () => {
    const reply = [
      'Chapter 1 is polished.',
      '',
      '**Changes made in this reply** (recorded by Novel Engine)',
      '- `chapters/01/draft.md`: "Pale skin that goes gray" $\\rightarrow$ "Pale skin that went gray"',
      '',
      '**Changes made in this reply:**',
      '',
      '// I have already completed the polish.',
      'Shall I go on to Chapter 2?',
    ].join('\n');
    const { text, toolCalls } = splitChangeRecord(reply);
    expect(toolCalls).toEqual([]);
    expect(text).not.toContain('Changes made');
    expect(text).not.toContain('Pale skin');
    expect(text).toContain('Chapter 1 is polished.');
    expect(text).toContain('Shall I go on to Chapter 2?');
  });

  it('leaves a reply without a change list alone', () => {
    expect(splitChangeRecord('Just thoughts.')).toEqual({ text: 'Just thoughts.', toolCalls: [] });
  });
});

describe('the agent writing its own change list', () => {
  it('is noticed, and the note says whether anything changed', () => {
    expect(writesOwnChangeList('Done!\n\n**Changes made in this reply:**\n- ch1')).toBe(true);
    expect(writesOwnChangeList('Done!')).toBe(false);
    expect(ownChangeListNote(false)).toContain('No file was changed in this reply.');
    expect(ownChangeListNote(true)).toContain('What actually changed is listed below.');
  });
});

describe('appended text in the record', () => {
  it('is listed as added to, and comes back as an append Write', () => {
    const record = formatChangeRecord([{ kind: 'write', path: 'chapters/04-a/draft.md', created: false, words: 1200, appended: true }]);
    expect(record).toContain('- `chapters/04-a/draft.md`: added to (1,200 words)');
    const { toolCalls } = splitChangeRecord(`Done.\n\n---\n\n${record}`);
    expect(toolCalls[0]).toMatchObject({ name: 'Write', arguments: { file_path: 'chapters/04-a/draft.md', append: true } });
  });
});
