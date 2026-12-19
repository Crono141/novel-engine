import { describe, expect, it } from 'vitest';
import {
  NOT_RUN_RESULT,
  closeTranscript,
  forLaterTurns,
  parseTranscript,
  transcriptFromServer,
  transcriptText,
  transcriptToServer,
  transcriptWords,
  withAllResults,
  type ServerMessage,
  type TranscriptEntry,
} from './transcript';

const CH4 = 'chapters/04-return/draft.md';
const chapter = 'She woke before the alarm. '.repeat(80);

describe('forLaterTurns', () => {
  it('leaves out what a Read returned and the text of a whole-file Write, and keeps Edits whole', () => {
    const edit = { file_path: CH4, old_string: 'lean toward Hiro', new_string: 'brace for the day' };
    const entries: TranscriptEntry[] = [
      { role: 'assistant', content: 'Reading first.', toolCalls: [{ id: 'a', name: 'Read', arguments: { file_path: CH4 } }] },
      { role: 'tool', toolCallId: 'a', name: 'Read', content: chapter },
      { role: 'assistant', content: '', toolCalls: [
        { id: 'b', name: 'Edit', arguments: edit },
        { id: 'c', name: 'Write', arguments: { file_path: 'source/notes.md', content: chapter } },
      ] },
      { role: 'tool', toolCallId: 'b', name: 'Edit', content: `Successfully edited ${CH4}` },
      { role: 'tool', toolCallId: 'c', name: 'Write', content: 'Successfully wrote 2000 characters to source/notes.md' },
      { role: 'assistant', content: 'Done: she braces for the day now.' },
    ];
    const out = forLaterTurns(entries);

    expect(out[1]).toMatchObject({ role: 'tool', content: expect.stringMatching(/^\[What `chapters\/04-return\/draft\.md` said then \(400 words\) is left out here: .*Read it again/) });
    expect(out[2]).toMatchObject({ toolCalls: [{ arguments: edit }, { arguments: { file_path: 'source/notes.md', content: expect.stringMatching(/^\[400 words, left out here\. Read `source\/notes\.md`/) } }] });
    expect(out[3]).toEqual(entries[3]);
    expect(out[5]).toEqual(entries[5]);
    // Nothing of the chapter's text is kept.
    expect(transcriptText(out)).not.toContain('She woke before the alarm. She woke');
  });

  it('shortens other long results to their start', () => {
    const long = `Edit failed: old_string not found. The closest passage is:\n\n${chapter}`;
    const [, result] = forLaterTurns([
      { role: 'assistant', content: '', toolCalls: [{ id: 'a', name: 'Edit', arguments: { file_path: CH4, old_string: 'x', new_string: 'y' } }] },
      { role: 'tool', toolCallId: 'a', name: 'Edit', content: long },
    ]);
    expect(result.content.startsWith('Edit failed: old_string not found.')).toBe(true);
    expect(result.content.length).toBeLessThan(500);
    expect(result.content).toContain('left out here');
  });
});

describe('withAllResults', () => {
  it('gives a call the reply ended before running a "not run" result, right after its answered siblings', () => {
    const out = withAllResults([
      { role: 'assistant', content: '', toolCalls: [{ id: 'a', name: 'Edit', arguments: {} }, { id: 'b', name: 'Edit', arguments: {} }] },
      { role: 'tool', toolCallId: 'a', name: 'Edit', content: 'ok' },
    ]);
    expect(out.slice(1)).toEqual([
      { role: 'tool', toolCallId: 'a', name: 'Edit', content: 'ok' },
      { role: 'tool', toolCallId: 'b', name: 'Edit', content: NOT_RUN_RESULT },
    ]);
  });
});

describe('to and from the server', () => {
  const server: ServerMessage[] = [
    { role: 'assistant', content: null, tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'Edit', arguments: JSON.stringify({ file_path: CH4, old_string: 'a', new_string: 'b' }) } }] },
    { role: 'tool', tool_call_id: 'call_1', content: `Successfully edited ${CH4}` },
    { role: 'user', content: '(Note from Novel Engine, not the author — an automatic check before you finish.)' },
    { role: 'assistant', content: '' },
    { role: 'assistant', content: 'Changed it.' },
  ];

  it('keeps the calls with their results and the app\'s notes, and drops empty messages', () => {
    const entries = transcriptFromServer(server);
    expect(entries).toEqual([
      { role: 'assistant', content: '', toolCalls: [{ id: 'call_1', name: 'Edit', arguments: { file_path: CH4, old_string: 'a', new_string: 'b' } }] },
      { role: 'tool', toolCallId: 'call_1', name: 'Edit', content: `Successfully edited ${CH4}` },
      { role: 'user', content: server[2].content },
      { role: 'assistant', content: 'Changed it.' },
    ]);
    expect(transcriptWords(entries)).toBe('Changed it.');
  });

  it('goes back as the same server messages', () => {
    expect(transcriptToServer(transcriptFromServer(server))).toEqual([server[0], server[1], server[2], server[4]]);
  });

  it('keeps a call whose arguments came through garbled', () => {
    const [entry] = transcriptFromServer([{ role: 'assistant', content: null, tool_calls: [{ id: 'x', type: 'function', function: { name: 'Edit', arguments: '{not json' } }] }]);
    expect(entry).toMatchObject({ toolCalls: [{ arguments: { raw: '{not json' } }] });
  });
});

describe('closeTranscript', () => {
  const entries: TranscriptEntry[] = [{ role: 'assistant', content: 'I looked at the bible.' }];

  it('adds the app\'s notes from the reply and how it ended', () => {
    const reply = 'I looked at the bible.\n\n> **Novel Engine:** Verity changed source/story-bible.md, which a markup discussion must not touch. The earlier version has been put back.\n\n';
    expect(closeTranscript(entries, reply, '*[Stopped by the writer.]*')).toEqual([
      ...entries,
      { role: 'assistant', content: '> **Novel Engine:** Verity changed source/story-bible.md, which a markup discussion must not touch. The earlier version has been put back.\n\n*[Stopped by the writer.]*' },
    ]);
  });

  it('leaves a transcript with nothing to add as it is, and no transcript as none', () => {
    expect(closeTranscript(entries, 'I looked at the bible.')).toBe(entries);
    expect(closeTranscript(undefined, 'text', 'marker')).toBeUndefined();
  });
});

describe('parseTranscript', () => {
  it('reads a stored transcript and skips anything malformed', () => {
    expect(parseTranscript(JSON.stringify([{ role: 'assistant', content: 'hi' }, { role: 'tool', content: 'no id' }, 7]))).toEqual([{ role: 'assistant', content: 'hi' }]);
    expect(parseTranscript('not json')).toBeNull();
    expect(parseTranscript('[]')).toBeNull();
    expect(parseTranscript(null)).toBeNull();
  });
});
