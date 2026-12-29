import { describe, expect, it } from 'vitest';
import type { Message, ProjectManifest } from '@domain/types';
import { BOOK_NOW_HEADING, BOOK_NOW_NOTE_INTRO, ContextBuilder, localModelReminder } from './ContextBuilder';

function makeManifest(files: { path: string; wordCount: number }[] = []): ProjectManifest {
  return {
    meta: {
      slug: 'book',
      title: 'The Book',
      author: 'Auth',
      status: 'first-draft',
      created: '2026-01-01T00:00:00.000Z',
      coverImage: '',
    },
    files,
    chapterCount: 2,
    totalWordCount: 1234,
  };
}

function makeMessages(count: number, contentLength = 20): Message[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `m${i}`,
    conversationId: 'conv',
    role: i % 2 === 0 ? ('user' as const) : ('assistant' as const),
    content: `${i}:`.padEnd(contentLength, 'x'),
    thinking: '',
    timestamp: '2026-01-01 00:00:00',
  }));
}

function makeMessage(role: 'user' | 'assistant', content: string): Message {
  return { id: content, conversationId: 'conv', role, content, thinking: '', timestamp: '2026-01-01 00:00:00' };
}

const builder = new ContextBuilder();

describe('system prompt assembly', () => {
  it('layers agent prompt, manifest, guidance, write instructions, series and purpose sections in order', () => {
    const result = builder.build({
      agentName: 'Verity',
      agentSystemPrompt: 'VERITY CORE PROMPT',
      manifest: makeManifest([{ path: 'source/pitch.md', wordCount: 100 }]),
      messages: makeMessages(2),
      purposeInstructions: 'PURPOSE SECTION',
      authorProfilePath: '/abs/author-profile.md',
      seriesBiblePath: '/abs/series/saga/series-bible.md',
    });

    const sp = result.systemPrompt;
    expect(sp.indexOf('VERITY CORE PROMPT')).toBe(0);
    expect(sp).toContain('## Active Book');
    expect(sp).toContain('| `source/pitch.md` | 100 |');
    expect(sp).toContain('## Context Loading Guidance'); // Verity is creative
    expect(sp).toContain('## File Writing');
    expect(sp).toContain('### Series Context');
    expect(sp).toContain('PURPOSE SECTION');

    // Ordering: purpose comes last, guidance before write instructions
    expect(sp.indexOf('## Context Loading Guidance')).toBeLessThan(sp.indexOf('## File Writing'));
    expect(sp.indexOf('PURPOSE SECTION')).toBeGreaterThan(sp.indexOf('### Series Context'));
  });

  it('substitutes absolute author-profile and series-bible paths into the read guidance', () => {
    const result = builder.build({
      agentName: 'Spark', // guidance includes `author-profile.md` and `series-bible.md`
      agentSystemPrompt: 'p',
      manifest: makeManifest(),
      messages: [],
      authorProfilePath: '/abs/author-profile.md',
      seriesBiblePath: '/abs/series-bible.md',
    });

    const guidance = result.systemPrompt.split('## Context Loading Guidance')[1];
    expect(guidance).toContain('`/abs/author-profile.md`');
    expect(guidance).toContain('`/abs/series-bible.md`');
    expect(guidance).not.toContain('`author-profile.md`');
  });

  it('uses a read-guidance override in place of the agent default and lists the story plan file', () => {
    const result = builder.build({
      agentName: 'Spark', // default guidance skips chapters/
      agentSystemPrompt: 'p',
      manifest: makeManifest(),
      messages: [],
      readGuidance: { alwaysRead: [], readIfRelevant: ['chapters/'], neverRead: [] },
    });

    const guidance = result.systemPrompt.split('## Context Loading Guidance')[1].split('## File Writing')[0];
    expect(guidance).toContain('**Read if relevant to this task**: `chapters/`');
    expect(guidance).not.toContain('**Skip**');
    expect(guidance).not.toContain('**Always read**');
    expect(result.systemPrompt).toContain('`source/story-plan.md` — big-picture direction');
  });

  it("names the author for every agent except Ghostlight, who reads as a stranger", () => {
    const forAgent = (agentName: 'Ghostlight' | 'Lumen') =>
      builder.build({ agentName, agentSystemPrompt: 'P', manifest: makeManifest(), messages: [] }).systemPrompt;
    expect(forAgent('Lumen')).toContain('- **Author**: Auth');
    expect(forAgent('Ghostlight')).not.toContain('Auth\n');
    expect(forAgent('Ghostlight')).not.toContain('**Author**');
  });

  it('tells every agent that files read in earlier replies are gone, so it reads before quoting', () => {
    for (const agentName of ['Verity', 'Wrangler'] as const) {
      const prompt = builder.build({ agentName, agentSystemPrompt: 'P', manifest: makeManifest(), messages: [] }).systemPrompt;
      expect(prompt).toContain('Files from earlier replies are gone');
      expect(prompt).toContain('Read that file in this reply');
      expect(prompt).toContain('Never quote or paraphrase the text from memory');
    }
  });

  it('repeats the rule beside the newest message once there are earlier replies, without changing the saved messages', () => {
    const msgs = [makeMessage('user', 'Fix chapter 1'), makeMessage('assistant', 'Done'), makeMessage('user', 'Now tweak that line')];
    const later = builder.build({ agentName: 'Verity', agentSystemPrompt: 'P', manifest: makeManifest(), messages: msgs });
    const sent = later.conversationMessages.at(-1)!.content;
    expect(sent.startsWith('Now tweak that line\n\n')).toBe(true);
    expect(sent).toContain('you have not read any files in this reply yet');
    expect(sent).toContain('Reading is not a go-ahead to change anything');
    expect(later.conversationMessages[0].content).toBe('Fix chapter 1');
    expect(msgs[2].content).toBe('Now tweak that line');

    // The first message gets the book as it is now, but not the earlier-replies rule.
    const first = builder.build({ agentName: 'Verity', agentSystemPrompt: 'P', manifest: makeManifest(), messages: [makeMessage('user', 'Hi')] });
    expect(first.conversationMessages.at(-1)!.content).toBe(`Hi\n\n${BOOK_NOW_NOTE_INTRO}\n\n${first.bookNowNote}`);
  });

  it('omits read guidance for non-creative agents and shows the empty-book note', () => {
    const result = builder.build({
      agentName: 'Wrangler',
      agentSystemPrompt: 'p',
      manifest: makeManifest([]),
      messages: [],
    });

    expect(result.systemPrompt).not.toContain('## Context Loading Guidance');
    expect(result.systemPrompt).toContain('*No files yet — this is a new book.*');
    // Agents are told to leave the author's archive alone.
    expect(result.systemPrompt).toContain('`_archive/` folder holds material the author has set aside');
  });

  it('reports diagnostics for files and turn compaction', () => {
    const result = builder.build({
      agentName: 'Spark',
      agentSystemPrompt: 'p',
      manifest: makeManifest([{ path: 'about.json', wordCount: 5 }]),
      messages: makeMessages(3),
    });

    expect(result.diagnostics.filesAvailable).toEqual(['about.json']);
    expect(result.diagnostics.conversationTurnsSent).toBe(3);
    expect(result.diagnostics.conversationTurnsDropped).toBe(0);
    expect(result.diagnostics.manifestTokenEstimate).toBeGreaterThan(0);
  });
});

describe('compactConversation — fixed rules (no budget)', () => {
  it('keeps everything at ≤20 turns', () => {
    expect(builder.compactConversation(makeMessages(20)).length).toBe(20);
    expect(builder.compactConversation([])).toEqual([]);
  });

  it('keeps 8 recent turns plus a two-message note at 21–40 turns', () => {
    const compacted = builder.compactConversation(makeMessages(30));
    expect(compacted.length).toBe(10);
    expect(compacted[0].content).toContain('22 earlier messages omitted');
    expect(compacted[1].role).toBe('assistant');
    expect(compacted.at(-1)?.content).toBe(makeMessages(30).at(-1)?.content);
  });

  it('keeps 6 recent turns plus the note beyond 40 turns', () => {
    const compacted = builder.compactConversation(makeMessages(50));
    expect(compacted.length).toBe(8);
    expect(compacted[0].content).toContain('44 earlier messages omitted');
  });
});

describe('compactConversation — token budget', () => {
  it('keeps every message that fits, with no cap on the count (a small window is not a "critical" tier) — #52', () => {
    const messages = makeMessages(30, 20); // tiny messages
    expect(builder.compactConversation(messages, 5_000).length).toBe(30);
    expect(builder.compactConversation(messages, 2_000).length).toBe(30);
  });

  it('drops only the older messages that do not fit, noting how many', () => {
    const messages = makeMessages(30, 4000); // 1000 tokens each
    expect(builder.compactConversation(messages, 82_000).length).toBe(30);
    const tight = builder.compactConversation(messages, 3_300); // 3×1000 + the note's 200
    expect(tight.length).toBe(3 + 2);
    expect(tight[0].content).toContain('27 earlier messages left out');
  });

  it('force-keeps the newest message even when the budget cannot fit it', () => {
    const messages = makeMessages(5, 40_000); // 10k tokens each
    const compacted = builder.compactConversation(messages, 1_000);
    expect(compacted.length).toBe(3);
    expect(compacted.at(-1)?.content).toBe(messages.at(-1)?.content);
    expect(compacted[0].content).toContain('4 earlier messages left out');
  });

  it('puts the summary of the earlier messages first, then the messages after it', () => {
    const messages = makeMessages(4, 40);
    const compacted = builder.compactConversation(messages, 50_000, { content: '## Decisions made\n- Kaori stays home.', messagesCovered: 26 });
    expect(compacted.length).toBe(2 + 4);
    expect(compacted[0].role).toBe('user');
    expect(compacted[0].content).toContain('its first 26 messages were summarized');
    expect(compacted[0].content).toContain('Kaori stays home.');
    expect(compacted[1].role).toBe('assistant');
    expect(compacted.slice(2).map((m) => m.content)).toEqual(messages.map((m) => m.content));
  });
});

describe('build — the room for conversation follows the model window', () => {
  it('reports the room and what was dropped for a small (32k) model', () => {
    const result = builder.build({
      agentName: 'Spark',
      agentSystemPrompt: 'p',
      manifest: makeManifest([]),
      messages: makeMessages(40, 2000), // 500 tokens each, 20k in all
      maxContextTokens: 32_000,
    });
    const room = result.diagnostics.turnBudgetTokens ?? 0;
    expect(room).toBeGreaterThan(1_000);
    expect(room).toBeLessThan(32_000);
    // Everything that fits is kept (far more than the old "critical" 2).
    expect(result.diagnostics.conversationTurnsSent).toBeGreaterThan(4);
    expect(result.diagnostics.conversationTurnsSent + result.diagnostics.conversationTurnsDropped).toBe(40 + (result.diagnostics.conversationTurnsDropped > 0 ? 2 : 0));
  });
});

describe('earlier work and the task list (local models)', () => {
  const record = [
    'I tightened the verbs.',
    '',
    '---',
    '',
    '**Changes made in this reply** (recorded by Novel Engine)',
    '- `chapters/01/draft.md`: "heads turned" → "heads snapped" (2 → 2 words)',
  ].join('\n');
  const messages = [
    makeMessage('user', 'Polish chapter 1.'),
    makeMessage('assistant', record),
    makeMessage('user', 'Now chapter 2.'),
  ];

  it("sends earlier replies' edits as tool calls, with no change list left in their words", () => {
    const result = builder.build({ agentName: 'Verity', agentSystemPrompt: 'V', manifest: makeManifest(), messages, toolHistory: true });
    const reply = result.conversationMessages[1];
    expect(reply.content).toBe('I tightened the verbs.');
    expect(reply.toolCalls).toEqual([
      { name: 'Edit', arguments: { file_path: 'chapters/01/draft.md', old_string: 'heads turned', new_string: 'heads snapped' }, result: 'Successfully edited chapters/01/draft.md' },
    ]);
    expect(result.systemPrompt).toContain('What you changed is in your tool calls');
    expect(result.systemPrompt).not.toContain('Changes made in this reply');
    expect(result.conversationMessages[2].content).toContain('a change whose call succeeded is made, so do not redo it');
  });

  it('keeps the record in the words for providers without tool history (Claude)', () => {
    const result = builder.build({ agentName: 'Verity', agentSystemPrompt: 'V', manifest: makeManifest(), messages });
    expect(result.conversationMessages[1].content).toContain('Changes made in this reply');
    expect(result.conversationMessages[1].toolCalls).toBeUndefined();
    expect(result.systemPrompt).toContain('What you changed is on record');
  });

  it('sends the task list with the newest message, not in the instructions', () => {
    const result = builder.build({
      agentName: 'Verity', agentSystemPrompt: 'V', manifest: makeManifest(), messages, toolHistory: true,
      taskList: '## Task list for this chat (kept by Novel Engine)\n\n1. [x] Ch 1 verbs',
    });
    expect(result.systemPrompt).not.toContain('1. [x] Ch 1 verbs');
    expect(result.conversationMessages.at(-1)!.content).toContain('1. [x] Ch 1 verbs');
  });

  it('replaces a reply that described changes it never made with a placeholder', () => {
    const result = builder.build({
      agentName: 'Verity', agentSystemPrompt: 'V', manifest: makeManifest(), toolHistory: true,
      messages: [
        makeMessage('user', 'Polish chapter 2.'),
        makeMessage('assistant', 'Chapter 2 is polished! Before → After: …'),
        makeMessage('assistant', '> **Novel Engine:** No files were changed in this turn. The reply above describes a change, but no Write or Edit call succeeded — ask the agent to make the change with its tools.'),
        makeMessage('user', 'Yes, please proceed.'),
      ],
      taskList: '## Task list for this chat (kept by Novel Engine)',
    });
    expect(result.conversationMessages.map((m) => m.content.slice(0, 40))).toEqual([
      'Polish chapter 2.',
      '(Novel Engine: this reply described chan',
      `Yes, please proceed.\n\n${BOOK_NOW_NOTE_INTRO}`.slice(0, 40),
    ]);
    expect(result.conversationMessages[2].content).toContain('put the steps on the task list with TaskAdd, then work through them one at a time');
  });

  it('keeps the note beside the newest message short, and leaves the task list out of it when there is none (Auto Draft)', () => {
    const messages = [makeMessage('user', 'Write chapter 3.'), makeMessage('assistant', 'Done.'), makeMessage('user', 'Write chapter 4.')];
    // The reminder comes last, after the book-now note.
    const note = (taskList?: string): string => {
      const built = builder.build({ agentName: 'Verity', agentSystemPrompt: 'V', manifest: makeManifest(), toolHistory: true, messages, taskList });
      return built.conversationMessages.at(-1)!.content.slice(`Write chapter 4.\n\n${BOOK_NOW_NOTE_INTRO}\n\n${built.bookNowNote}\n\n`.length);
    };
    expect(note()).toBe(localModelReminder(false));
    expect(note()).not.toContain('TaskAdd');
    expect(note('## Task list')).toContain('TaskAdd');
    expect(note('## Task list').length).toBeLessThan(700);
  });
});

describe('an older markup on the same chapter', () => {
  it('reaches the model folded to one line, with a budget or without', async () => {
    const { markupHandoff, foldedMarkupNote } = await import('@domain/markup');
    const send = (note: string) => markupHandoff({
      chapterTitle: 'Ch 4',
      chapterPath: 'chapters/04-return/draft.md',
      mode: 'revise',
      comments: [{ comment: { id: note, note, quote: '', before: '', after: '', createdAt: '2026-12-17T00:00:00Z' }, at: null, changed: false }],
    });
    const messages = [
      makeMessage('user', send('the first set')),
      makeMessage('assistant', 'Done.'),
      makeMessage('user', send('the second set')),
    ];
    const builder = new ContextBuilder();
    for (const maxContextTokens of [undefined, 200_000]) {
      const sent = builder.build({ agentName: 'Verity', agentSystemPrompt: 'V', manifest: makeManifest(), messages, maxContextTokens }).conversationMessages;
      const all = sent.map((m) => m.content).join('\n');
      expect(all).toContain(foldedMarkupNote('Ch 4', 1));
      expect(all).not.toContain('the first set');
      expect(all).toContain('the second set');
    }
    // The stored messages are untouched.
    expect(messages[0].content).toContain('the first set');
  });
});

describe('an earlier reply with its transcript (local models)', () => {
  const transcript = [
    { role: 'assistant' as const, content: 'Fixing.', toolCalls: [{ id: 'c1', name: 'Edit', arguments: { file_path: 'chapters/01/draft.md', old_string: 'a', new_string: 'b' } }] },
    { role: 'tool' as const, toolCallId: 'c1', name: 'Edit', content: 'Successfully edited chapters/01/draft.md' },
    { role: 'assistant' as const, content: 'Fixed.' },
  ];
  const record = 'Fixed.\n\n---\n\n**Changes made in this reply** (recorded by Novel Engine)\n- `chapters/01/draft.md`: "a" → "b" (1 → 1 words)';
  const messages = (): Message[] => [
    makeMessage('user', 'Fix chapter 1.'),
    { ...makeMessage('assistant', record), transcript },
    makeMessage('user', 'Thanks. Now chapter 2.'),
  ];

  it('goes to the model with its transcript, not rebuilt from its change record', () => {
    const sent = new ContextBuilder().build({ agentName: 'Verity', agentSystemPrompt: 'V', manifest: makeManifest(), messages: messages(), toolHistory: true }).conversationMessages;
    expect(sent[1]).toEqual({ role: 'assistant', content: record, transcript });
  });

  it('goes as plain text to a provider that takes no tool history', () => {
    const sent = new ContextBuilder().build({ agentName: 'Verity', agentSystemPrompt: 'V', manifest: makeManifest(), messages: messages() }).conversationMessages;
    expect(sent[1]).toEqual({ role: 'assistant', content: record });
  });

  it('is measured by its transcript when fitting the history in', () => {
    const big = [{ role: 'assistant' as const, content: 'x'.repeat(40_000) }];
    const long: Message[] = [makeMessage('user', 'Hi'), { ...makeMessage('assistant', 'short'), transcript: big }, makeMessage('user', 'Again')];
    const kept = new ContextBuilder().compactConversation(long, 2_000);
    expect(kept.some((m) => m.content === 'short')).toBe(false);
  });
});

describe('the system prompt stays the same from turn to turn', () => {
  const chapter = (words: number) => makeManifest([
    { path: 'chapters/01-start/draft.md', wordCount: 3000 },
    { path: 'chapters/02-next/draft.md', wordCount: words },
    { path: 'source/story-bible.md', wordCount: 1100 },
  ]);
  const turn = (words: number, edits: string, tasks: string, messages: Message[]) => builder.build({
    agentName: 'Verity',
    agentSystemPrompt: 'VERITY',
    manifest: { ...chapter(words), totalWordCount: 4100 + words },
    messages,
    toolHistory: true,
    authorEditsSection: `## Author Edits Since Your Last Draft\n\n${edits}`,
    taskList: `## Task list for this chat (kept by Novel Engine)\n\n${tasks}`,
    bookReference: '## Book reference\n\nThe outline.',
  });

  it('is identical in two turns with a chapter edit between them; the newest message carries the book as it is now', () => {
    const first = [makeMessage('user', 'Tighten chapter 2.')];
    const before = turn(2500, '(none yet)', '1. [>] Tighten ch 2 — in progress', first);
    // The author edits chapter 2 by hand; the agent's task is done.
    const second = [...first, makeMessage('assistant', 'Tightened.'), makeMessage('user', 'Now the ending.')];
    const after = turn(2650, '### `chapters/02-next/draft.md` (+3 / -1 lines)', '1. [x] Tighten ch 2 — done', second);

    expect(after.systemPrompt).toBe(before.systemPrompt);
    for (const gone of ['2,500', '2,650', '6,600', '6,750', '(+3 / -1 lines)', 'Tighten ch 2']) {
      expect(after.systemPrompt).not.toContain(gone);
    }
    const sent = after.conversationMessages.at(-1)!.content;
    expect(sent.startsWith(`Now the ending.\n\n${BOOK_NOW_NOTE_INTRO}\n\n${BOOK_NOW_HEADING}`)).toBe(true);
    expect(sent).toContain('| `chapters/02-next/draft.md` | 2,650 |');
    expect(sent).toContain('- **Total words**: 6,750');
    expect(sent).toContain('(+3 / -1 lines)');
    expect(sent).toContain('1. [x] Tighten ch 2 — done');
    // The earlier message goes as it was saved: the note is only on the newest.
    expect(after.conversationMessages[0].content).toBe('Tighten chapter 2.');
    expect(after.systemPrompt).toContain('in the note from Novel Engine with the author\'s latest message');
  });

  it('puts the book as it is now in the system prompt when no author message ends the conversation, or leaves it to the caller', () => {
    const none = turn(2500, 'x', 'y', []);
    expect(none.systemPrompt).toContain('| `chapters/02-next/draft.md` | 2,500 |');
    expect(none.systemPrompt).toContain('under "The Book Now" below');

    const forCaller = builder.build({ agentName: 'Verity', agentSystemPrompt: 'V', manifest: chapter(2500), messages: [makeMessage('user', 'Go')], bookNowIn: 'caller' });
    expect(forCaller.systemPrompt).not.toContain('2,500');
    expect(forCaller.conversationMessages.at(-1)!.content).toBe('Go');
    expect(forCaller.bookNowNote).toContain('| `chapters/02-next/draft.md` | 2,500 |');

    const inSystem = builder.build({ agentName: 'Verity', agentSystemPrompt: 'V', manifest: chapter(2500), messages: [makeMessage('user', 'Go')], bookNowIn: 'system' });
    expect(inSystem.systemPrompt).toContain('| `chapters/02-next/draft.md` | 2,500 |');
    expect(inSystem.conversationMessages.at(-1)!.content).toBe('Go');
  });

  it('puts today\'s date in the note, not the system prompt', () => {
    const built = builder.build({ agentName: 'Spark', agentSystemPrompt: 'S', manifest: chapter(1), messages: [makeMessage('user', 'Plan')], today: '2026-12-29' });
    expect(built.systemPrompt).not.toContain('2026-12-29');
    expect(built.conversationMessages.at(-1)!.content).toContain("- **Today's date**: 2026-12-29");
  });
});
