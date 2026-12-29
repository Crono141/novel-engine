import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConversationPurpose, PipelinePhaseId, StreamEvent } from '@domain/types';
import {
  AGENT_REGISTRY,
  AGENT_RESPONSE_BUFFER,
  CHARS_PER_TOKEN,
  CLAUDE_CLI_PROVIDER_ID,
  CONTEXT_RESERVE_TOKENS,
  DEFAULT_SETTINGS,
  LLAMA_SERVER_PROVIDER_ID,
  STORY_PLANNING_UNKNOWN_WINDOW_TOKENS,
} from '@domain/constants';
import { ChatService } from './ChatService';
import { StreamManager } from './StreamManager';
import { BOOK_NOW_NOTE_INTRO } from './ContextBuilder';
import { makeDb } from '../test/db';
import {
  makeFakeAdhocRevision,
  makeFakeAgents,
  makeFakeFs,
  makeFakeHotTake,
  makeFakePitchRoom,
  makeFakeRegistry,
  makeFakeSeries,
  makeFakeSettings,
  makeFakeVersion,
  makeModelInfo,
  makeNoopChapterValidator,
  makeScriptedProvider,
  makeUsageRecorder,
} from '../test/fakes';
import { HOT_TAKE_SYNTHESIS_OPENING } from '@domain/hotTakeDiscussion';
import { markupHandoff, placeComments } from '@domain/markup';

const MODEL = DEFAULT_SETTINGS.model;

type Harness = ReturnType<typeof makeHarness>;

function makeHarness(opts: {
  fsFiles?: Record<string, string>;
  registryModels?: string[];
  providerId?: string;
  /** Context window reported for the models (undefined = not reported). */
  contextWindow?: number;
} = {}) {
  const db = makeDb();
  const settings = makeFakeSettings();
  const agents = makeFakeAgents();
  const provider = makeScriptedProvider({ providerId: opts.providerId });
  const registry = makeFakeRegistry(provider, {
    models: (opts.registryModels ?? [MODEL]).map((id) => ({
      ...makeModelInfo(id, provider.providerId),
      ...(opts.contextWindow !== undefined ? { contextWindow: opts.contextWindow } : {}),
    })),
  });
  const fs = makeFakeFs(opts.fsFiles ?? { 'source/pitch.md': 'a pitch' });
  const recorder = makeUsageRecorder();
  const streamManager = new StreamManager(db, recorder.usage);
  const pitchRoom = makeFakePitchRoom();
  const hotTake = makeFakeHotTake();
  const adhoc = makeFakeAdhocRevision();

  const chapterValidator = makeNoopChapterValidator();
  const version = makeFakeVersion();
  const chat = new ChatService(
    settings,
    agents,
    db,
    registry,
    fs,
    chapterValidator,
    pitchRoom,
    hotTake,
    adhoc,
    streamManager,
    makeFakeSeries(),
    version
  );

  return { db, settings, agents, provider, registry, fs, chat, streamManager, pitchRoom, hotTake, adhoc, chapterValidator, version, usageRecords: recorder.records };
}

let h: Harness;
let events: StreamEvent[];

async function newConversation(
  purpose: ConversationPurpose = 'pipeline',
  agentName: Parameters<Harness['chat']['createConversation']>[0]['agentName'] = 'Spark',
  pipelinePhase: PipelinePhaseId | null = null
): Promise<string> {
  const conversation = await h.chat.createConversation({
    bookSlug: 'test-book',
    agentName,
    pipelinePhase,
    purpose,
  });
  return conversation.id;
}

function send(conversationId: string, overrides: Partial<Parameters<Harness['chat']['sendMessage']>[0]> = {}) {
  return h.chat.sendMessage({
    agentName: 'Spark',
    message: 'Pitch me something.',
    conversationId,
    bookSlug: 'test-book',
    onEvent: (e) => events.push(e),
    ...overrides,
  });
}

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  h = makeHarness();
  events = [];
});

afterEach(() => {
  h.db.close();
  vi.restoreAllMocks();
});

describe('sendMessage — happy path', () => {
  it('persists both sides, records usage, forwards events, and returns changed files', async () => {
    const conversationId = await newConversation();
    h.provider.scriptNext([
      { type: 'textDelta', text: 'Here is ' },
      { type: 'textDelta', text: 'a pitch.' },
      { type: 'filesChanged', paths: ['source/pitch.md'] },
      { type: 'done', inputTokens: 100, outputTokens: 40, thinkingTokens: 0, filesTouched: { 'source/pitch.md': 1 } },
    ]);

    const result = await send(conversationId);

    expect(result.changedFiles).toEqual(['source/pitch.md']);

    const messages = h.db.getMessages(conversationId);
    expect(messages.map((m) => m.role)).toEqual(['user', 'assistant']);
    expect(messages[1].content).toBe('Here is a pitch.');

    expect(h.usageRecords).toEqual([
      { conversationId, inputTokens: 100, outputTokens: 40, thinkingTokens: 0, model: MODEL },
    ]);

    // Session created then completed
    expect(h.db.getActiveStreamSessions()).toEqual([]);

    const types = events.map((e) => e.type);
    expect(types).toContain('status'); // preparing + waiting
    expect(types).toContain('callStart');
    expect(types.at(-1)).toBe('done');
  });

  it('warns when the agent wrote a near-duplicate of an existing file (scene_outline.md beside scene-outline.md)', async () => {
    h = makeHarness({ fsFiles: { 'source/pitch.md': 'a pitch', 'source/scene-outline.md': 'real', 'source/scene_outline.md': 'stray' } });
    const conversationId = await newConversation();
    h.provider.scriptNext([
      { type: 'done', inputTokens: 1, outputTokens: 1, thinkingTokens: 0, filesTouched: { '/fake/books/test-book/source/scene_outline.md': 1, 'source/pitch.md': 1 } },
    ]);

    await send(conversationId);

    const warnings = events.filter((e) => e.type === 'warning').map((e) => (e as { message: string }).message);
    expect(warnings).toEqual([
      expect.stringContaining('wrote "source/scene_outline.md", but "source/scene-outline.md" already exists'),
    ]);
    // Also kept in the conversation, so it's still there when the chat reloads.
    expect(h.db.getMessages(conversationId).at(-1)?.content).toContain('**Novel Engine:**');
  });

  it('sends the selected passage to the agent with the message, and keeps it for later turns', async () => {
    h = makeHarness({ fsFiles: { 'source/pitch.md': 'a pitch', 'chapters/03-a/draft.md': 'Opening.\n\nThe bath scene.\n\nSchool.' } });
    const conversationId = await newConversation();
    h.provider.scriptNext([{ type: 'done', inputTokens: 1, outputTokens: 1, thinkingTokens: 0, filesTouched: {} }]);

    await send(conversationId, {
      message: 'we need to rework this section',
      selection: { path: 'chapters/03-a/draft.md', chapterTitle: 'Ch 3 — A', startBlock: 1, endBlock: 1, blockCount: 3, selectedText: 'The bath scene.' },
    });

    const sent = h.provider.calls[0].messages.at(-1);
    expect(sent?.content).toContain('[The writer selected a passage in Ch 3 — A (`chapters/03-a/draft.md`), paragraph 2 of 3.');
    expect(sent?.content).toContain('The bath scene.');
    expect(sent?.content.split(`\n\n${BOOK_NOW_NOTE_INTRO}`)[0]).toMatch(/we need to rework this section$/);
    const saved = h.db.getMessages(conversationId)[0];
    expect(saved.content).toBe('we need to rework this section');
    expect(saved.attachment).toMatchObject({ firstParagraph: 2, lastParagraph: 2 });
  });

  describe('compaction (#52)', () => {
    const fill = (conversationId: string, count: number, chars: number): void => {
      for (let i = 0; i < count; i++) {
        h.db.saveMessage({ conversationId, role: i % 2 === 0 ? 'user' : 'assistant', content: `M${i}. ${'word '.repeat(chars / 5)}`, thinking: '' });
      }
    };
    /** The fake model: writes "Summary N" when asked to summarize, otherwise just finishes. */
    const answer = (opts: { failSummaries?: boolean } = {}): void => {
      let n = 0;
      h.provider.setImpl(async (params) => {
        if (params.systemPrompt.includes('working memory')) {
          if (opts.failSummaries) {
            params.onEvent({ type: 'error', message: 'model unavailable' });
            return;
          }
          n++;
          params.onEvent({ type: 'textDelta', text: `## Decisions made\n- Summary ${n}: Kaori stays home; the bath scene moves to chapter 3.` });
          params.onEvent({ type: 'done', inputTokens: 900, outputTokens: 120, thinkingTokens: 0, filesTouched: {} });
          return;
        }
        params.onEvent({ type: 'done', inputTokens: 1, outputTokens: 1, thinkingTokens: 0, filesTouched: {} });
      });
    };
    const summarizing = () => h.provider.calls.filter((c) => c.systemPrompt.includes('working memory'));

    it('folds the older messages into a summary with the same model, then sends summary + recent messages', async () => {
      h = makeHarness({ contextWindow: 100_000 });
      const conversationId = await newConversation();
      fill(conversationId, 60, 8_000); // ~2,000 tokens each: far more than fits
      answer();

      await send(conversationId, { message: 'Where were we?' });

      const runs = summarizing();
      const agentCall = h.provider.calls.at(-1)!;
      expect(runs.length).toBeGreaterThanOrEqual(2); // too long for one summarizing call: done in runs
      expect(runs[0].maxTurns).toBe(1);
      expect(runs[0].model).toBe(agentCall.model);
      expect(runs[1].messages[0].content).toContain('## Previous summary');
      expect(runs[1].messages[0].content).toContain('Summary 1');
      expect(agentCall.messages[0].content).toContain('messages were summarized');
      expect(agentCall.messages[0].content).toContain(`Summary ${runs.length}`);
      expect(agentCall.messages.at(-1)?.content.split(`\n\n${BOOK_NOW_NOTE_INTRO}`)[0]).toBe('Where were we?');
      // After compacting only a few recent messages are word for word (about a fifth of the room).
      expect(agentCall.messages.length).toBeLessThan(10);

      const saved = h.db.getConversationSummary(conversationId);
      expect(saved?.content).toContain(`Summary ${runs.length}`);
      expect(saved?.messagesCovered).toBe(61 - (agentCall.messages.length - 2));
      expect(events).toContainEqual({ type: 'status', message: `Compacting the conversation… (1 of ${runs.length})` });
      expect(h.usageRecords.some((r) => r.conversationId === conversationId && r.inputTokens === 900)).toBe(true);
      // The writer's transcript is untouched.
      expect(h.db.getMessages(conversationId)).toHaveLength(62);
    });

    it('the context counter reflects the compacted conversation: summary + recent messages, about a fifth of the room', async () => {
      h = makeHarness({ contextWindow: 100_000 });
      const conversationId = await newConversation();
      fill(conversationId, 60, 8_000); // ~120K tokens of history: more than fits
      answer();

      await send(conversationId, { message: 'Where were we?' });

      const diagnostics = h.chat.getLastDiagnostics(conversationId);
      expect(diagnostics?.contextWindowTokens).toBe(100_000);
      // Instructions + summary + the few recent messages — far below the window, not the ~120K before.
      expect(diagnostics?.contextTokens).toBeGreaterThan(0);
      expect(diagnostics!.contextTokens!).toBeLessThan(40_000);
    });

    it('uses the stored summary on later turns without compacting again while it fits', async () => {
      h = makeHarness({ contextWindow: 100_000 });
      const conversationId = await newConversation();
      fill(conversationId, 60, 8_000);
      answer();
      await send(conversationId, { message: 'First.' });
      const runs = summarizing().length;

      await send(conversationId, { message: 'Second.' });
      expect(summarizing().length).toBe(runs); // no new compaction
      expect(h.provider.calls.at(-1)?.messages[0].content).toContain(`Summary ${runs}`);
    });

    it('if summarizing fails, says so and drops the oldest messages as before', async () => {
      h = makeHarness({ contextWindow: 100_000 });
      const conversationId = await newConversation();
      fill(conversationId, 60, 8_000);
      answer({ failSummaries: true });

      await send(conversationId, { message: 'Hello again.' });

      const warning = events.find((e) => e.type === 'warning');
      expect(warning && 'message' in warning ? warning.message : '').toContain('summarizing the earlier messages failed (model unavailable)');
      expect(h.provider.calls.at(-1)?.messages[0].content).toContain('earlier messages left out');
      expect(h.db.getConversationSummary(conversationId)).toBeNull();
    });
  });

  it('assembles the provider call from settings, agent registry, and built context', async () => {
    const conversationId = await newConversation();

    await send(conversationId, { maxTurnsOverride: undefined });

    const call = h.provider.calls[0];
    expect(call.model).toBe(MODEL);
    expect(call.maxTokens).toBe(DEFAULT_SETTINGS.maxTokens);
    expect(call.maxTurns).toBe(AGENT_REGISTRY.Spark.maxTurns);
    expect(call.thinkingBudget).toBe(0); // enableThinking=false by default → explicitly off
    expect(call.bookSlug).toBe('test-book');
    expect(call.conversationId).toBe(conversationId);
    expect(call.systemPrompt).toContain('Spark system prompt');
    // The file table changes from turn to turn: it goes with the message, not in the system prompt.
    expect(call.systemPrompt).not.toContain('| `source/pitch.md` | 2 |');
    expect(call.messages).toHaveLength(1);
    expect(call.messages[0].role).toBe('user');
    expect(call.messages[0].content.startsWith(`Pitch me something.\n\n${BOOK_NOW_NOTE_INTRO}\n\n`)).toBe(true);
    expect(call.messages[0].content).toContain('| `source/pitch.md` | 2 |');

    // maxTurnsOverride wins over the registry value
    h.provider.scriptNext([{ type: 'done', inputTokens: 0, outputTokens: 0, thinkingTokens: 0, filesTouched: {} }]);
    await send(conversationId, { maxTurnsOverride: 99 });
    expect(h.provider.calls[1].maxTurns).toBe(99);
  });

  it("sends an agent's calls to the model chosen for it, and the other agents' to the primary", async () => {
    h = makeHarness({ registryModels: [MODEL, 'ghost-model'] });
    await h.settings.update({ agentModels: { Ghostlight: 'ghost-model' } });

    const ghostChat = await newConversation('pipeline', 'Ghostlight');
    h.provider.scriptNext([{ type: 'done', inputTokens: 0, outputTokens: 0, thinkingTokens: 0, filesTouched: {} }]);
    await send(ghostChat, { agentName: 'Ghostlight', message: 'Thoughts on chapter 1?' });
    // The pipeline Ghostlight's first message goes through its multi-step read — on its own model too.
    expect(h.provider.calls.length).toBeGreaterThan(0);
    expect(h.provider.calls.every((c) => c.model === 'ghost-model')).toBe(true);

    const hotTake = await newConversation('hot-take', 'Ghostlight');
    await send(hotTake, { agentName: 'Ghostlight', message: 'Go.' });
    expect(vi.mocked(h.hotTake.handleMessage).mock.calls[0][0].appSettings.model).toBe('ghost-model');

    const before = h.provider.calls.length;
    const sparkChat = await newConversation();
    h.provider.scriptNext([{ type: 'done', inputTokens: 0, outputTokens: 0, thinkingTokens: 0, filesTouched: {} }]);
    await send(sparkChat);
    expect(h.provider.calls[before].model).toBe(MODEL);
  });

  it('sends nothing, and says why, when the chosen model is unavailable (never a substitute)', async () => {
    h = makeHarness({ registryModels: ['other-model'] });
    const conversationId = await newConversation();

    await send(conversationId);

    expect(h.provider.calls).toHaveLength(0);
    expect(events.find((e) => e.type === 'error')).toMatchObject({
      message: expect.stringContaining("isn't available right now, so nothing was sent"),
    });
    expect(events.some((e) => e.type === 'warning')).toBe(false);
  });

  it('builds Verity pipeline prompts from the composite phase files', async () => {
    const conversationId = await newConversation('pipeline', 'Verity', 'scaffold');
    // Second message avoids the multi-call branch (Verity has none anyway)
    await send(conversationId, { agentName: 'Verity', message: 'Build the outline.' });

    const call = h.provider.calls[0];
    expect(call.systemPrompt).toContain('[VERITY-CORE.md]');
    expect(call.systemPrompt).toContain('[VERITY-SCAFFOLD.md]');
    expect(call.systemPrompt).toContain('[VERITY-LEDGER.md]');
  });

  it('exposes context diagnostics per conversation after a send', async () => {
    const conversationId = await newConversation();
    await send(conversationId);

    const diagnostics = h.chat.getLastDiagnostics(conversationId);
    expect(diagnostics?.filesAvailable).toContain('source/pitch.md');
    expect(h.chat.getLastDiagnostics('unknown')).toBeNull();
    expect(h.chat.getLastDiagnostics()).not.toBeNull(); // most-recent fallback
  });
});

describe("Verity's book reference", () => {
  it('Verity gets the current outline, bible and plan in her instructions; other agents don\'t', async () => {
    h = makeHarness({
      fsFiles: {
        'source/scene-outline.md': 'OUTLINE: Ch 1 Infection, Ch 2 Onset',
        'source/story-bible.md': 'BIBLE: Kaori Takahashi, Hana',
        'source/story-plan.md': 'PLAN: the fever runs two days',
      },
    });
    const verity = await newConversation('pipeline', 'Verity', 'first-draft');
    await send(verity, { agentName: 'Verity', message: 'Polish chapter 2.' });
    const prompt = h.provider.calls[0].systemPrompt;
    expect(prompt).toContain('## Book reference (current, kept by Novel Engine)');
    for (const text of ['OUTLINE: Ch 1 Infection', 'BIBLE: Kaori Takahashi', 'PLAN: the fever runs two days']) expect(prompt).toContain(text);

    // Changed on disk: the next turn has the new text.
    await h.fs.writeFile('test-book', 'source/story-bible.md', 'BIBLE: Kaori Takahashi, Hana, Hiro');
    h.provider.scriptNext([{ type: 'done', inputTokens: 0, outputTokens: 0, thinkingTokens: 0, filesTouched: {} }]);
    await send(verity, { agentName: 'Verity', message: 'And chapter 3.' });
    expect(h.provider.calls[1].systemPrompt).toContain('BIBLE: Kaori Takahashi, Hana, Hiro');

    h.provider.scriptNext([{ type: 'done', inputTokens: 0, outputTokens: 0, thinkingTokens: 0, filesTouched: {} }]);
    const spark = await newConversation();
    await send(spark);
    expect(h.provider.calls[2].systemPrompt).not.toContain('## Book reference');
  });
});

describe('task lists on the author\'s turns', () => {
  it('local models get the list and the task tools; Auto Draft\'s own requests get neither', async () => {
    h = makeHarness({ providerId: LLAMA_SERVER_PROVIDER_ID });
    const chat = await newConversation('pipeline', 'Verity', 'first-draft');
    await send(chat, { agentName: 'Verity', message: 'Tighten chapter 2.' });
    expect(h.provider.calls[0].taskHost).toBeDefined();
    expect(h.provider.calls[0].systemPrompt).not.toContain('## Task list for this chat (kept by Novel Engine)');
    expect(h.provider.calls[0].messages.at(-1)!.content).toContain('## Task list for this chat (kept by Novel Engine)');
    expect(h.provider.calls[0].allowChapterRewrite).toBe(false);

    h.provider.scriptNext([{ type: 'done', inputTokens: 0, outputTokens: 0, thinkingTokens: 0, filesTouched: {} }]);
    await send(chat, { agentName: 'Verity', message: 'Write the next chapter.', autoDraft: true });
    expect(h.provider.calls[1].taskHost).toBeUndefined();
    expect(h.provider.calls[1].systemPrompt).not.toContain('## Task list for this chat');

    h.provider.scriptNext([{ type: 'done', inputTokens: 0, outputTokens: 0, thinkingTokens: 0, filesTouched: {} }]);
    await send(chat, { agentName: 'Verity', message: 'Rewrite chapter 2 from the train on.' });
    expect(h.provider.calls[2].allowChapterRewrite).toBe(true);
  });
});

describe('a local model\'s earlier replies', () => {
  it('reach the next turn as they happened: the tool calls and results saved with the reply', async () => {
    h = makeHarness({ providerId: LLAMA_SERVER_PROVIDER_ID });
    const chat = await newConversation('pipeline', 'Verity', 'first-draft');
    const transcript = [
      { role: 'assistant' as const, content: '', toolCalls: [{ id: 'c1', name: 'Edit', arguments: { file_path: 'chapters/01-one/draft.md', old_string: 'a', new_string: 'b' } }] },
      { role: 'tool' as const, toolCallId: 'c1', name: 'Edit', content: 'Successfully edited chapters/01-one/draft.md' },
      { role: 'assistant' as const, content: 'Tightened.' },
    ];
    h.provider.setImpl(async (params) => {
      params.onEvent({ type: 'textDelta', text: 'Tightened.' });
      params.onEvent({ type: 'transcript', entries: transcript });
      params.onEvent({ type: 'done', inputTokens: 0, outputTokens: 0, thinkingTokens: 0, filesTouched: {} });
    });
    await send(chat, { agentName: 'Verity', message: 'Tighten chapter 1.' });
    await send(chat, { agentName: 'Verity', message: 'Now chapter 2.' });

    const reply = h.provider.calls[1].messages.find((m) => m.role === 'assistant');
    expect(reply).toMatchObject({ content: 'Tightened.', transcript });
  });
});

describe('markup sent from the Manuscript', () => {
  const files = { 'chapters/01-one/draft.md': 'Chapter one text.', 'source/story-bible.md': 'BIBLE' };
  const handoff = (mode: 'discuss' | 'revise'): string => markupHandoff({
    chapterTitle: 'Ch 1 — One',
    chapterPath: 'chapters/01-one/draft.md',
    mode,
    comments: placeComments('Chapter one text.', [{ id: 'a', note: 'Flat.', quote: 'one text', before: '', after: '', createdAt: '' }]),
  });
  const editsChapterAndBible = (): void => h.provider.setImpl(async (params) => {
    await h.fs.writeFile('test-book', 'chapters/01-one/draft.md', 'REWRITTEN');
    await h.fs.writeFile('test-book', 'source/story-bible.md', 'BIBLE + note');
    params.onEvent({ type: 'toolUse', tool: { toolName: 'Edit', toolId: 'e1', filePath: 'chapters/01-one/draft.md', status: 'complete' } });
    params.onEvent({ type: 'toolUse', tool: { toolName: 'Edit', toolId: 'e2', filePath: 'source/story-bible.md', status: 'complete' } });
    params.onEvent({ type: 'textDelta', text: 'Done.' });
    params.onEvent({ type: 'done', inputTokens: 0, outputTokens: 0, thinkingTokens: 0, filesTouched: { 'chapters/01-one/draft.md': 1, 'source/story-bible.md': 1 } });
  });

  it('to discuss: talk only; a change to the chapter or the backing docs is put back', async () => {
    h = makeHarness({ fsFiles: files });
    const chat = await newConversation('pipeline', 'Verity', 'first-draft');
    editsChapterAndBible();
    events = [];

    await send(chat, { agentName: 'Verity', message: handoff('discuss') });

    expect(h.provider.calls[0].verifyEdits).toBe(false);
    expect(h.fs.files.get('test-book/chapters/01-one/draft.md')).toBe('Chapter one text.');
    expect(h.fs.files.get('test-book/source/story-bible.md')).toBe('BIBLE');
    const said = [
      ...h.db.getMessages(chat).map((m) => m.content),
      ...events.flatMap((e) => (e.type === 'warning' ? [e.message] : [])),
    ].join('\n');
    expect(said).toContain('a markup discussion must not touch');
  });

  it('to revise: an ordinary turn that may change the chapter and the backing docs (edits, not a rewrite)', async () => {
    h = makeHarness({ fsFiles: files });
    const chat = await newConversation('pipeline', 'Verity', 'first-draft');
    editsChapterAndBible();

    await send(chat, { agentName: 'Verity', message: handoff('revise') });

    expect(h.provider.calls[0].verifyEdits).toBe(true);
    expect(h.provider.calls[0].allowChapterRewrite).toBe(false);
    expect(h.fs.files.get('test-book/chapters/01-one/draft.md')).toBe('REWRITTEN');
    expect(h.fs.files.get('test-book/source/story-bible.md')).toBe('BIBLE + note');
  });
});

describe('hot-take conversations', () => {
  const START = 'Read the full manuscript and give me your honest reaction.';
  const files = {
    'about.json': JSON.stringify({ title: 'T', genre: 'Literary Erotica', comp_titles: ['Some Comp'] }),
    'chapters/01-one/draft.md': 'Chapter one text.',
  };

  async function hotTakeDelivered(): Promise<string> {
    const conversationId = await newConversation('hot-take', 'Ghostlight');
    await send(conversationId, { agentName: 'Ghostlight', message: START });
    // What the read leaves behind (HotTakeService is faked here).
    h.db.saveMessage({ conversationId, role: 'user', content: 'Read the manuscript chapters as a first-time reader.\n\n- chapters/01-one/draft.md', thinking: '' });
    h.db.saveMessage({ conversationId, role: 'assistant', content: 'Batch notes written.', thinking: '' });
    h.db.saveMessage({ conversationId, role: 'user', content: `${HOT_TAKE_SYNTHESIS_OPENING}\n\nRead your batch notes…`, thinking: '' });
    h.db.saveMessage({ conversationId, role: 'assistant', content: 'THE HOT TAKE: chapter 1 lost me.', thinking: '' });
    return conversationId;
  }

  it('the first message runs the read; a reply discusses the hot take with Ghostlight instead of reading again', async () => {
    h = makeHarness({ fsFiles: files });
    const conversationId = await hotTakeDelivered();
    expect(h.hotTake.handleMessage).toHaveBeenCalledTimes(1);
    expect(h.provider.calls).toHaveLength(0);

    await send(conversationId, { agentName: 'Ghostlight', message: "It isn't meant to be satire. Does that change chapter 1?" });

    expect(h.hotTake.handleMessage).toHaveBeenCalledTimes(1);
    const call = h.provider.calls[0];
    expect(call.systemPrompt).toContain('[raw:HOT-TAKE-DISCUSSION.md]');
    expect(call.systemPrompt).toContain('**Comparable titles:** Some Comp');
    expect(call.verifyEdits).toBe(false);
    // The read's working steps are left out: the opening request, the hot take, the reply.
    expect(call.messages.map((m) => m.role)).toEqual(['user', 'assistant', 'user']);
    expect(call.messages[0].content).toBe(START);
    expect(call.messages[1].content).toBe('THE HOT TAKE: chapter 1 lost me.');
    expect(call.messages[2].content).toContain("It isn't meant to be satire.");
  });

  it('a discussion that changes a chapter has the change put back, and says so', async () => {
    h = makeHarness({ fsFiles: files });
    const conversationId = await hotTakeDelivered();
    h.provider.setImpl(async (params) => {
      await h.fs.writeFile('test-book', 'chapters/01-one/draft.md', 'REWRITTEN');
      params.onEvent({ type: 'toolUse', tool: { toolName: 'Write', toolId: 't1', filePath: 'chapters/01-one/draft.md', status: 'complete' } });
      params.onEvent({ type: 'textDelta', text: 'I tightened it.' });
      params.onEvent({ type: 'done', inputTokens: 0, outputTokens: 0, thinkingTokens: 0, filesTouched: { 'chapters/01-one/draft.md': 1 } });
    });
    events = [];

    await send(conversationId, { agentName: 'Ghostlight', message: 'Fix chapter 1 for me.' });

    expect(h.fs.files.get('test-book/chapters/01-one/draft.md')).toBe('Chapter one text.');
    // Said in the reply, or (if the change landed as the reply ended) as a warning.
    const said = [
      ...h.db.getMessages(conversationId).map((m) => m.content),
      ...events.flatMap((e) => (e.type === 'warning' ? [e.message] : [])),
    ].join('\n');
    expect(said).toContain('which a hot-take discussion must not touch. The earlier version has been put back.');
  });

  it('a read that stopped before the hot take is read again on the next message', async () => {
    h = makeHarness({ fsFiles: files });
    const conversationId = await newConversation('hot-take', 'Ghostlight');
    await send(conversationId, { agentName: 'Ghostlight', message: START });
    h.db.saveMessage({ conversationId, role: 'user', content: 'Read the manuscript chapters as a first-time reader.', thinking: '' });

    await send(conversationId, { agentName: 'Ghostlight', message: 'Try again?' });

    expect(h.hotTake.handleMessage).toHaveBeenCalledTimes(2);
    expect(h.provider.calls).toHaveLength(0);
  });
});

describe('Hot Take from the chat with Verity (reviewHotTake)', () => {
  const files = {
    'about.json': JSON.stringify({ title: 'T', genre: 'Literary Erotica' }),
    'chapters/01-one/draft.md': 'Chapter one text.',
  };

  /** The faked read: progress, then what HotTakeService leaves in its conversation. */
  function readDelivers(hotTake: string | null) {
    vi.mocked(h.hotTake.handleMessage).mockImplementation(async (p: { conversationId: string; onEvent: (e: StreamEvent) => void }) => {
      p.onEvent({ type: 'multiCallProgress', step: 1, totalSteps: 2, label: 'Reading manuscript' });
      p.onEvent({ type: 'textDelta', text: 'batch notes' });
      p.onEvent({ type: 'toolUse', tool: { toolName: 'Read', toolId: 'r1', filePath: 'chapters/01-one/draft.md', status: 'complete' } });
      p.onEvent({ type: 'toolUse', tool: { toolName: 'Write', toolId: 'w1', filePath: 'source/.scratch/hot-take-batch-1.md', status: 'complete' } });
      h.db.saveMessage({ conversationId: p.conversationId, role: 'user', content: 'Read the manuscript chapters as a first-time reader.', thinking: '' });
      h.db.saveMessage({ conversationId: p.conversationId, role: 'assistant', content: 'Notes written.', thinking: '' });
      if (hotTake === null) {
        p.onEvent({ type: 'error', message: 'model went away' });
        return;
      }
      h.db.saveMessage({ conversationId: p.conversationId, role: 'user', content: `${HOT_TAKE_SYNTHESIS_OPENING}\n…`, thinking: '' });
      h.db.saveMessage({ conversationId: p.conversationId, role: 'assistant', content: hotTake, thinking: '' });
      p.onEvent({ type: 'done', inputTokens: 1, outputTokens: 1, thinkingTokens: 0, filesTouched: {} });
    });
  }

  it('Ghostlight reads in its own hot-take chat; Verity then reviews the hot take here, changing nothing', async () => {
    h = makeHarness({ fsFiles: files });
    const verityChat = await newConversation('pipeline', 'Verity', 'first-draft');
    readDelivers('THE HOT TAKE: chapter 3 lost me.');
    events = [];

    const { hotTakeConversationId } = await h.chat.reviewHotTake({ bookSlug: 'test-book', conversationId: verityChat, onEvent: (e) => events.push(e) });

    // The read ran as a hot take of its own, kept in the chat list.
    const read = h.db.getConversation(hotTakeConversationId);
    expect(read).toMatchObject({ purpose: 'hot-take', agentName: 'Ghostlight' });
    // This chat showed the read's progress, not its text, and ended once (after the review).
    expect(events.some((e) => e.type === 'multiCallProgress')).toBe(true);
    expect(events.some((e) => e.type === 'textDelta' && e.text === 'batch notes')).toBe(false);
    // Its reads show; its private scratch notes don't.
    const tools = events.flatMap((e) => (e.type === 'toolUse' ? [e.tool.toolName] : []));
    expect(tools).toEqual(['Read']);
    expect(events.filter((e) => e.type === 'done')).toHaveLength(1);

    // Verity got the hot take, with the request to review and hold.
    expect(h.provider.calls).toHaveLength(1);
    const call = h.provider.calls[0];
    expect(call.systemPrompt).toContain('Verity');
    expect(call.verifyEdits).toBe(false);
    const sent = call.messages[call.messages.length - 1].content;
    expect(sent).toContain('> THE HOT TAKE: chapter 3 lost me.');
    expect(sent).toContain('Hold for author comments.');
    expect(h.db.getMessages(verityChat).map((m) => m.role)).toEqual(['user', 'assistant']);
  });

  it("a review that tries to change a chapter has it put back", async () => {
    h = makeHarness({ fsFiles: files });
    const verityChat = await newConversation('pipeline', 'Verity', 'first-draft');
    readDelivers('THE HOT TAKE');
    h.provider.setImpl(async (params) => {
      await h.fs.writeFile('test-book', 'chapters/01-one/draft.md', 'REWRITTEN');
      params.onEvent({ type: 'toolUse', tool: { toolName: 'Edit', toolId: 'e1', filePath: 'chapters/01-one/draft.md', status: 'complete' } });
      params.onEvent({ type: 'done', inputTokens: 0, outputTokens: 0, thinkingTokens: 0, filesTouched: { 'chapters/01-one/draft.md': 1 } });
    });

    await h.chat.reviewHotTake({ bookSlug: 'test-book', conversationId: verityChat, onEvent: (e) => events.push(e) });

    expect(h.fs.files.get('test-book/chapters/01-one/draft.md')).toBe('Chapter one text.');
  });

  it("says so when the read doesn't deliver a hot take, and sends Verity nothing", async () => {
    h = makeHarness({ fsFiles: files });
    const verityChat = await newConversation('pipeline', 'Verity', 'first-draft');
    readDelivers(null);
    events = [];

    await h.chat.reviewHotTake({ bookSlug: 'test-book', conversationId: verityChat, onEvent: (e) => events.push(e) });

    expect(h.provider.calls).toHaveLength(0);
    expect(events.filter((e) => e.type === 'error')).toEqual([
      expect.objectContaining({ message: expect.stringContaining("Ghostlight's read didn't finish (model went away)") }),
    ]);
    expect(h.db.getMessages(verityChat)).toHaveLength(0);
  });

  it('stopping the chat during the read stops it, and Verity is not asked', async () => {
    h = makeHarness({ fsFiles: files });
    const verityChat = await newConversation('pipeline', 'Verity', 'first-draft');
    vi.mocked(h.hotTake.handleMessage).mockImplementation(async (p: { conversationId: string }) => {
      h.chat.abortStream(verityChat);
      h.db.saveMessage({ conversationId: p.conversationId, role: 'assistant', content: 'THE HOT TAKE', thinking: '' });
    });
    events = [];

    await h.chat.reviewHotTake({ bookSlug: 'test-book', conversationId: verityChat, onEvent: (e) => events.push(e) });

    expect(h.provider.abortStream).toHaveBeenCalled();
    expect(h.provider.calls).toHaveLength(0);
    expect(events.filter((e) => e.type === 'done')).toHaveLength(1);
  });
});

describe('sendMessage — guards and routing', () => {
  it("emits an error and saves nothing when the chosen model's provider is unavailable", async () => {
    h.provider.setImpl(async () => undefined);
    (h.provider as unknown as { isAvailable: () => Promise<boolean> }).isAvailable = async () => false;
    const conversationId = await newConversation();

    const result = await send(conversationId);

    expect(result.changedFiles).toEqual([]);
    expect(events).toEqual([
      { type: 'error', message: expect.stringContaining("isn't available right now, so nothing was sent") },
    ]);
    expect(h.db.getMessages(conversationId)).toEqual([]);
  });

  it.each([
    ['pitch-room', 'pitchRoom'],
    ['hot-take', 'hotTake'],
    ['adhoc-revision', 'adhoc'],
  ] as const)('routes %s conversations to the dedicated handler', async (purpose, handlerKey) => {
    const conversationId = await newConversation(purpose as ConversationPurpose);

    await send(conversationId);

    expect(h[handlerKey].handleMessage).toHaveBeenCalledOnce();
    expect(h[handlerKey].handleMessage).toHaveBeenCalledWith(
      expect.objectContaining({ conversationId, bookSlug: 'test-book' })
    );
    expect(h.provider.calls).toEqual([]); // normal pipeline skipped

    // User message is still persisted before routing
    expect(h.db.getMessages(conversationId).map((m) => m.role)).toEqual(['user']);
  });

  it('surfaces provider failures as error events and cleans up the session', async () => {
    h.provider.setImpl(async () => {
      throw new Error('provider exploded');
    });
    const conversationId = await newConversation();

    const result = await send(conversationId);

    expect(result.changedFiles).toEqual([]);
    expect(events.at(-1)).toEqual({ type: 'error', message: 'provider exploded' });
    expect(h.db.getActiveStreamSessions()).toEqual([]); // cleanupErroredStream ran
    expect(h.chat.getActiveStream()).toBeNull();
  });

  it('a provider that fails mid-reply keeps the reply so far, marked as cut off, and errors once', async () => {
    h.provider.setImpl(async ({ onEvent }) => {
      onEvent({ type: 'textDelta', text: 'Performing the edit now' });
      throw new TypeError('terminated');
    });
    const conversationId = await newConversation();

    await send(conversationId);

    expect(events.filter((e) => e.type === 'error')).toEqual([{ type: 'error', message: 'terminated' }]);
    expect(h.db.getMessages(conversationId).filter((m) => m.role === 'assistant').map((m) => m.content)).toEqual([
      'Performing the edit now\n\n*[Interrupted by an error \u2014 this reply is incomplete]*',
    ]);
    expect(h.db.getActiveStreamSessions()).toEqual([]);
  });

  it('a provider that reports the error itself (llama-server) keeps the reply so far, too', async () => {
    h.provider.setImpl(async ({ onEvent }) => {
      onEvent({ type: 'textDelta', text: 'Half a sentence' });
      onEvent({ type: 'error', message: 'llama-server closed the connection partway through the reply.' });
    });
    const conversationId = await newConversation();

    await send(conversationId);

    expect(events.filter((e) => e.type === 'error')).toHaveLength(1);
    expect(h.db.getMessages(conversationId).filter((m) => m.role === 'assistant').map((m) => m.content)).toEqual([
      'Half a sentence\n\n*[Interrupted by an error \u2014 this reply is incomplete]*',
    ]);
  });
});

describe('honest file changes (local models)', () => {
  const NOTE = '> **Novel Engine:** No files were changed in this turn.';
  const CLAIM = 'Here is the new ending.\n\nI have updated `chapters/01-ch/draft.md` with this version.';

  async function draftConversation(): Promise<string> {
    h = makeHarness({ fsFiles: { 'source/pitch.md': 'a pitch', 'chapters/01-ch/draft.md': 'Chapter one.' } });
    events = [];
    return newConversation('pipeline', 'Verity', 'first-draft');
  }

  it('adds a note when a reply claims a change but nothing was written', async () => {
    const conversationId = await draftConversation();
    h.provider.scriptNext([
      { type: 'textDelta', text: CLAIM },
      { type: 'done', inputTokens: 1, outputTokens: 1, thinkingTokens: 0, filesTouched: {} },
    ]);

    await send(conversationId, { agentName: 'Verity', message: 'Rewrite the ending.' });

    const contents = h.db.getMessages(conversationId).map((m) => m.content);
    expect(contents.at(-1)).toContain(NOTE);
    expect(events.some((e) => e.type === 'warning' && e.message.startsWith('No files were changed'))).toBe(true);
  });

  it('no note when the change really was written, or when the reply claims nothing', async () => {
    const conversationId = await draftConversation();
    h.provider.scriptNext([
      { type: 'textDelta', text: CLAIM },
      { type: 'done', inputTokens: 1, outputTokens: 1, thinkingTokens: 0, filesTouched: { 'chapters/01-ch/draft.md': 1 } },
    ]);
    await send(conversationId, { agentName: 'Verity', message: 'Rewrite the ending.' });
    h.provider.scriptNext([
      { type: 'textDelta', text: 'Shall I update the draft with this version?' },
      { type: 'done', inputTokens: 1, outputTokens: 1, thinkingTokens: 0, filesTouched: {} },
    ]);
    await send(conversationId, { agentName: 'Verity', message: 'Try another ending.' });

    expect(h.db.getMessages(conversationId).some((m) => m.content.includes(NOTE))).toBe(false);
  });

  it('tells a drafting chat that only Write/Edit change files — and nothing about auto-save', async () => {
    const conversationId = await draftConversation();
    h.provider.scriptNext([{ type: 'done', inputTokens: 1, outputTokens: 1, thinkingTokens: 0, filesTouched: {} }]);

    await send(conversationId, { agentName: 'Verity', message: 'Rewrite the ending.' });

    const prompt = h.provider.calls[0].systemPrompt;
    expect(prompt).toContain('Files change ONLY when you call Write or Edit');
    expect(prompt).toContain('Never say you have written, updated, saved, added or revised anything');
    expect(prompt).toContain('Nothing in this conversation is saved automatically');
    expect(prompt).not.toMatch(/auto-saved|saved to .* when the turn ends/);
    expect(prompt).not.toContain('Read each chapter in order');
  });

  it('a report phase names its output file and the real auto-save fallback', async () => {
    h = makeHarness({ fsFiles: { 'source/pitch.md': 'a pitch', 'chapters/01-ch/draft.md': 'Chapter one.' } });
    events = [];
    const conversationId = await newConversation('pipeline', 'Spark', 'pitch');
    h.provider.scriptNext([{ type: 'done', inputTokens: 1, outputTokens: 1, thinkingTokens: 0, filesTouched: {} }]);

    await send(conversationId);

    const prompt = h.provider.calls[0].systemPrompt;
    expect(prompt).toContain('Write your final output with the Write tool to `source/pitch.md`.');
    expect(prompt).toContain("If you don't, the text of your final reply is saved to `source/pitch.md` when the turn ends.");
  });
});

describe('post-stream extraction fallback', () => {
  // Agents WITHOUT multi-call steps (Spark, Quill) — Ghostlight/Lumen/Sable/Forge
  // would route first pipeline messages into MultiCallOrchestrator instead.
  async function pipelineSend(agentName: 'Spark' | 'Quill', phase: PipelinePhaseId, response: string) {
    const conversationId = await newConversation('pipeline', agentName, phase);
    h.provider.scriptNext([
      { type: 'textDelta', text: response },
      { type: 'done', inputTokens: 1, outputTokens: 1, thinkingTokens: 0, filesTouched: {} },
    ]);
    await send(conversationId, { agentName, message: 'Go.' });
    return conversationId;
  }

  it('auto-saves the response to the phase output file when no files were written', async () => {
    h = makeHarness({ fsFiles: {} }); // no pre-existing pitch
    events = [];
    await pipelineSend('Spark', 'pitch', '# The Pitch\n\nA great concept.');

    expect(h.fs.files.get('test-book/source/pitch.md')).toBe('# The Pitch\n\nA great concept.');
    expect(events).toContainEqual({ type: 'filesChanged', paths: ['source/pitch.md'] });
    expect(events).toContainEqual({
      type: 'status',
      message: expect.stringContaining('Auto-saved response to source/pitch.md'),
    });
  });

  it('never overwrites an already-populated output file', async () => {
    await pipelineSend('Spark', 'pitch', 'conversational follow-up');

    // default harness seeds source/pitch.md with 'a pitch'
    expect(h.fs.files.get('test-book/source/pitch.md')).toBe('a pitch');
  });

  it('skips extraction when a content marker rejects narration (query-agents)', async () => {
    await pipelineSend('Quill', 'query-agents', "I'll research a few more agents, then compile the tracker.");

    expect(h.fs.files.has('test-book/source/query-tracker.md')).toBe(false);
    expect(events).toContainEqual({
      type: 'status',
      message: expect.stringContaining('did not contain the expected document format'),
    });
  });
});

describe('story planning ("Plan the story")', () => {
  /** ~2,500 tokens per chapter; END-n marks each chapter's last word. */
  function chapter(n: number, words = 2_000): string {
    return `OPEN-${n} ` + Array.from({ length: words - 2 }, (_, i) => `w${i}`).join(' ') + ` END-${n}`;
  }

  function midBook(chapters = 6): Record<string, string> {
    const files: Record<string, string> = {
      'source/pitch.md': 'PITCH: a lighthouse keeper hears the sea talk.',
      'source/scene-outline.md': 'OUTLINE: ch1..ch12',
      'source/story-bible.md': 'BIBLE: Mara.',
      'source/voice-profile.md': 'VOICE: spare.',
      'chapters/01-ch/notes.md': 'NOTE: the gull is a clue.',
    };
    for (let n = 1; n <= chapters; n++) files[`chapters/0${n}-ch/draft.md`] = chapter(n);
    return files;
  }

  async function planningSend(message = 'I am stuck on the middle.') {
    const conversationId = await newConversation('story-planning', 'Spark');
    const result = await send(conversationId, { message });
    return { conversationId, result, call: h.provider.calls[0] };
  }

  const estimateTokens = (text: string) => Math.ceil(text.length / CHARS_PER_TOKEN);

  it('runs in the normal chat path with planning instructions, planning read guidance and 12 turns', async () => {
    h = makeHarness({ fsFiles: midBook(2), providerId: CLAUDE_CLI_PROVIDER_ID, contextWindow: 200_000 });
    events = [];

    const { call } = await planningSend();

    expect(call.systemPrompt).toContain('Spark system prompt');
    expect(call.systemPrompt).toContain('[raw:STORY-PLANNING.md]');
    expect(call.systemPrompt).toContain('## The Book So Far');
    expect(call.systemPrompt).toContain('**Read if relevant to this task**: `chapters/`');
    expect(call.systemPrompt).not.toMatch(/\*\*Skip\*\* \(not your domain\): `chapters\/`/);
    expect(call.systemPrompt).not.toContain('## Available Project Files'); // pipeline-only guidance
    expect(call.maxTurns).toBe(12);
    expect(call.messages).toHaveLength(1);
    expect(call.messages[0].content.startsWith(`I am stuck on the middle.\n\n${BOOK_NOW_NOTE_INTRO}`)).toBe(true);
    // Today's date changes daily: it goes with the message, not in the system prompt.
    expect(call.messages[0].content).toMatch(/- \*\*Today's date\*\*: \d{4}-\d{2}-\d{2}/);
    expect(call.systemPrompt).not.toContain("Today's date");
    for (const handler of [h.pitchRoom, h.hotTake, h.adhoc]) expect(handler.handleMessage).not.toHaveBeenCalled();
  });

  it('gives Claude CLI every chapter in full, plus the sources and chapter notes', async () => {
    h = makeHarness({ fsFiles: midBook(6), providerId: CLAUDE_CLI_PROVIDER_ID, contextWindow: 200_000 });
    events = [];

    const { call } = await planningSend();

    expect(call.systemPrompt).toContain('Every chapter is included in full below.');
    for (const marker of ['PITCH:', 'OUTLINE:', 'BIBLE:', 'VOICE:', 'NOTE: the gull', 'OPEN-1', 'w1000', 'END-6']) {
      expect(call.systemPrompt).toContain(marker);
    }
  });

  it('fits a llama-server model with a small window: recent chapters in full, earlier ones excerpted', async () => {
    const window = 32_768;
    h = makeHarness({ fsFiles: midBook(6), providerId: LLAMA_SERVER_PROVIDER_ID, contextWindow: window });
    events = [];

    const { call } = await planningSend();

    expect(call.systemPrompt).toContain('#### 06-ch (2,000 words, full text)');
    expect(call.systemPrompt).toContain('#### 01-ch (2,000 words, opening and ending only)');
    expect(call.systemPrompt).toContain('OPEN-1');
    expect(call.systemPrompt).toContain('END-1');
    expect(call.systemPrompt).toContain("Use the Read tool on a chapter's `draft.md`");
    // Leaves room for Spark's reply and the standard reserve
    const reserve = AGENT_RESPONSE_BUFFER.Spark + CONTEXT_RESERVE_TOKENS;
    expect(estimateTokens(call.systemPrompt) + estimateTokens('I am stuck on the middle.')).toBeLessThan(window - reserve);
  });

  it('treats an unreported window on a non-Claude provider as small, but not on Claude CLI', async () => {
    h = makeHarness({ fsFiles: midBook(6), providerId: LLAMA_SERVER_PROVIDER_ID });
    events = [];
    const local = await planningSend();
    expect(local.call.systemPrompt).toContain('opening and ending only');
    expect(estimateTokens(local.call.systemPrompt)).toBeLessThan(STORY_PLANNING_UNKNOWN_WINDOW_TOKENS);

    h = makeHarness({ fsFiles: midBook(6), providerId: CLAUDE_CLI_PROVIDER_ID });
    events = [];
    const claude = await planningSend();
    expect(claude.call.systemPrompt).toContain('Every chapter is included in full below.');
  });

  it('never auto-saves the reply into a phase file and skips the chapter validator', async () => {
    h = makeHarness({ fsFiles: midBook(2) });
    events = [];
    h.provider.scriptNext([
      { type: 'textDelta', text: '# A Whole New Pitch\n\nLet us start over.' },
      { type: 'done', inputTokens: 1, outputTokens: 1, thinkingTokens: 0, filesTouched: {} },
    ]);

    const { result } = await planningSend();

    expect(result.changedFiles).toEqual([]);
    expect(h.fs.writes).toEqual([]);
    expect(h.fs.files.get('test-book/source/pitch.md')).toBe('PITCH: a lighthouse keeper hears the sea talk.');
    expect(h.chapterValidator.validateAndCorrect).not.toHaveBeenCalled();
  });

  it('puts back a chapter Spark rewrites, keeps the story plan, and says so in the reply', async () => {
    h = makeHarness({ fsFiles: midBook(2) });
    events = [];
    const original = h.fs.files.get('test-book/chapters/01-ch/draft.md');
    h.provider.setImpl(async ({ onEvent }) => {
      await h.fs.writeFile('test-book', 'source/story-plan.md', '# Story Plan\n\n## Plan — today');
      onEvent({ type: 'toolUse', tool: { toolName: 'Write', toolId: 't1', filePath: '/fake/books/test-book/source/story-plan.md', status: 'complete' } });
      await h.fs.writeFile('test-book', 'chapters/01-ch/draft.md', 'Spark rewrote the chapter');
      onEvent({ type: 'toolUse', tool: { toolName: 'Edit', toolId: 't2', filePath: '/fake/books/test-book/chapters/01-ch/draft.md', status: 'complete' } });
      await new Promise((resolve) => setTimeout(resolve, 0)); // let the live restore run
      onEvent({ type: 'textDelta', text: 'Saved the plan.' });
      onEvent({
        type: 'done', inputTokens: 1, outputTokens: 1, thinkingTokens: 0,
        filesTouched: { '/fake/books/test-book/source/story-plan.md': 1, '/fake/books/test-book/chapters/01-ch/draft.md': 1 },
      });
    });

    const { conversationId, result } = await planningSend('Save it.');

    expect(h.fs.files.get('test-book/chapters/01-ch/draft.md')).toBe(original);
    expect(h.fs.files.get('test-book/source/story-plan.md')).toBe('# Story Plan\n\n## Plan — today');
    expect(result.changedFiles).toContain('chapters/01-ch/draft.md');

    const reply = h.db.getMessages(conversationId).find((m) => m.role === 'assistant');
    expect(reply?.content).toContain('**Novel Engine:** Spark changed `chapters/01-ch/draft.md`');
    expect(reply?.content).toContain('The earlier version has been put back.');
    expect(reply?.content).toContain('Saved the plan.');
  });

  it('also restores protected files when the turn ends in an error', async () => {
    h = makeHarness({ fsFiles: midBook(1) });
    events = [];
    h.provider.setImpl(async ({ onEvent }) => {
      await h.fs.writeFile('test-book', 'source/pitch.md', 'NEW PITCH');
      onEvent({ type: 'filesChanged', paths: ['source/pitch.md'] });
      onEvent({ type: 'error', message: 'connection dropped' });
    });

    await planningSend();

    expect(h.fs.files.get('test-book/source/pitch.md')).toBe('PITCH: a lighthouse keeper hears the sea talk.');
    expect(events).toContainEqual({ type: 'warning', message: expect.stringContaining('`source/pitch.md`') });
  });

  it('fails with a clear error when the planning instructions file is missing', async () => {
    h = makeHarness({ fsFiles: midBook(1) });
    events = [];
    h.agents.loadRaw = async (filename: string) => {
      throw new Error(`Failed to read agent file "${filename}"`);
    };

    await planningSend();

    expect(events.at(-1)).toEqual({ type: 'error', message: expect.stringContaining('STORY-PLANNING.md') });
    expect(h.provider.calls).toEqual([]);
  });
});

describe('abort + recovery', () => {
  it('Stop ends the turn: the partial reply is saved once, marked stopped, with no error (#53)', async () => {
    const conversationId = await newConversation();
    let releaseProvider: (() => void) | undefined;
    h.provider.setImpl(async (params) => {
      params.onEvent({ type: 'textDelta', text: 'partial prose' });
      await new Promise<void>((resolve) => {
        releaseProvider = resolve;
      });
    });

    const pending = send(conversationId);
    await vi.waitFor(() => expect(h.chat.getActiveStream()).not.toBeNull());

    h.chat.abortStream(conversationId);
    expect(h.provider.abortStream).toHaveBeenCalledWith(conversationId);
    releaseProvider?.(); // the provider stops without reporting how
    await pending;

    const replies = h.db.getMessages(conversationId).filter((m) => m.role === 'assistant');
    expect(replies.map((m) => m.content)).toEqual(['partial prose\n\n*[Stopped by the writer]*']);
    expect(events.some((e) => e.type === 'error')).toBe(false);
    expect(events.at(-1)?.type).toBe('done');
    expect(h.db.getActiveStreamSessions()).toEqual([]);
    expect(h.chat.getActiveStream()).toBeNull();
  });

  it("Stop on a CLI: its exit after being stopped isn't shown as an error (#53)", async () => {
    const conversationId = await newConversation();
    let kill: (() => void) | undefined;
    h.provider.setImpl(async (params) => {
      await new Promise<void>((resolve) => {
        kill = () => {
          params.onEvent({ type: 'error', message: 'Claude CLI exited with code 143' });
          resolve();
        };
      });
      throw new Error('Claude CLI exited with code 143');
    });

    const pending = send(conversationId);
    await vi.waitFor(() => expect(h.chat.getActiveStream()).not.toBeNull());
    h.chat.abortStream(conversationId);
    kill?.();
    await pending;

    expect(events.some((e) => e.type === 'error')).toBe(false);
    expect(h.db.getMessages(conversationId).filter((m) => m.role === 'assistant').map((m) => m.content)).toEqual([
      '*[Stopped by the writer before a reply arrived.]*',
    ]);
  });

  it('recoverOrphanedSessions marks stale sessions interrupted and caches them', async () => {
    h.db.createStreamSession({
      id: 'orphan-1',
      conversationId: 'conv-x',
      agentName: 'Verity',
      model: MODEL,
      bookSlug: 'test-book',
      startedAt: '2026-01-01 00:00:00',
      endedAt: null,
      finalStage: 'drafting',
      filesTouched: {},
      interrupted: false,
    });

    const orphans = await h.chat.recoverOrphanedSessions();

    expect(orphans.map((o) => o.id)).toEqual(['orphan-1']);
    expect(h.db.getActiveStreamSessions()).toEqual([]);
    expect(h.chat.getRecoveredOrphans()).toBe(orphans);
  });

  it('isCliIdle reflects provider activity globally and per book', () => {
    expect(h.chat.isCliIdle()).toBe(true);
    expect(h.chat.isCliIdle('test-book')).toBe(true);
  });
});

describe('deepDive', () => {
  it('inlines the chapter draft into the user message and runs Lumen with 3 turns', async () => {
    h = makeHarness({
      fsFiles: {
        'chapters/03-turning/draft.md': 'The chapter prose body.',
        'chapters/03-turning/notes.md': 'author note',
        'source/scene-outline.md': 'outline text',
      },
    });
    events = [];

    const { conversationId } = await h.chat.deepDive({
      bookSlug: 'test-book',
      chapterSlug: '03-turning',
      onEvent: (e) => events.push(e),
    });

    const call = h.provider.calls[0];
    expect(call.maxTurns).toBe(3);
    expect(call.systemPrompt).toBe('Lumen system prompt');
    expect(call.messages[0].content).toContain('The chapter prose body.');
    expect(call.messages[0].content).toContain('author note');
    expect(call.messages[0].content).toContain('outline text');

    const saved = h.db.getMessages(conversationId);
    expect(saved[0].role).toBe('user');
    expect(saved[0].content).toContain('Chapter Deep Dive Request');
  });
});

describe('the system prompt stays the same from turn to turn (a local model reuses its cached reading)', () => {
  const done = () => h.provider.scriptNext([{ type: 'done', inputTokens: 0, outputTokens: 0, thinkingTokens: 0, filesTouched: {} }]);

  it('Verity: a hand edit to a chapter between two turns leaves the system prompt byte for byte the same', async () => {
    h = makeHarness({
      providerId: LLAMA_SERVER_PROVIDER_ID,
      contextWindow: 200_000,
      fsFiles: {
        'source/pitch.md': 'a pitch',
        'source/scene-outline.md': 'OUTLINE: ch1, ch2',
        'source/story-bible.md': 'BIBLE: Mara.',
        'chapters/01-start/draft.md': 'Mara climbs the stairs.',
        'chapters/02-next/draft.md': 'The lamp goes out.',
      },
    });
    const chat = await newConversation('pipeline', 'Verity', 'first-draft');
    done();
    await send(chat, { agentName: 'Verity', message: 'Tighten chapter 2.' });

    // Between turns the author edits chapter 2 by hand (the editor saves before the send).
    await h.fs.writeFile('test-book', 'chapters/02-next/draft.md', 'The lamp goes out. Mara waits in the dark, counting the waves.');
    vi.mocked(h.version.buildAuthorEditsSection).mockResolvedValue('## Author Edits Since Your Last Draft\n\n+Mara waits in the dark, counting the waves.');
    done();
    await send(chat, { agentName: 'Verity', message: 'Now the ending.' });

    const [first, second] = h.provider.calls;
    expect(second.systemPrompt).toBe(first.systemPrompt);
    expect(second.systemPrompt).not.toContain('counting the waves');
    // The model still sees the book as it is now, with the newest message.
    const sent = second.messages.at(-1)!.content;
    expect(sent).toContain('## The Book Now');
    expect(sent).toContain('| `chapters/02-next/draft.md` | 12 |');
    expect(sent).toContain('+Mara waits in the dark, counting the waves.');
    expect(sent).toContain('## Task list for this chat (kept by Novel Engine)');
    expect(first.messages.at(-1)!.content).toContain('| `chapters/02-next/draft.md` | 4 |');
  });

  it('story planning: the digest stays the same as the conversation grows, and today goes with the message', async () => {
    // A long book on a 64k window: the digest is cut to the room left, so it
    // would shrink with every message if that room followed the conversation.
    const files: Record<string, string> = { 'source/pitch.md': 'PITCH' };
    for (let n = 1; n <= 200; n++) files[`chapters/${String(n).padStart(3, '0')}-ch/draft.md`] = `START-${n} ${'word '.repeat(500)}END-${n}`;
    h = makeHarness({ fsFiles: files, providerId: LLAMA_SERVER_PROVIDER_ID, contextWindow: 65_536 });
    const conversationId = await newConversation('story-planning', 'Spark');
    done();
    await send(conversationId, { message: 'I am stuck on the middle.' });
    done();
    // About 3,000 tokens: the conversation grows, but stays within the room kept for it.
    await send(conversationId, { message: `What if the storm comes early? ${'Thinking it through. '.repeat(550)}` });

    const [first, second] = h.provider.calls;
    expect(first.systemPrompt).toContain('opening and ending only'); // the digest is cut to fit
    expect(second.systemPrompt).toBe(first.systemPrompt);
    expect(second.messages.at(-1)!.content).toMatch(/- \*\*Today's date\*\*: \d{4}-\d{2}-\d{2}/);
  });
});
