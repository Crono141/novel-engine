import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { StreamEvent } from '@domain/types';
import { STOPPED_BEFORE_REPLY, StreamManager } from './StreamManager';
import { INTERRUPTED_BEFORE_REPLY, INTERRUPTED_MARKER } from '@domain/constants';
import { makeConversation, makeDb } from '../test/db';
import { makeUsageRecorder } from '../test/fakes';

let db: ReturnType<typeof makeDb>;
let manager: StreamManager;
let usageRecords: ReturnType<typeof makeUsageRecorder>['records'];
let forwarded: StreamEvent[];
let conversationId: string;

function start(options: Parameters<StreamManager['startStream']>[1] = {}) {
  return manager.startStream(
    {
      conversationId,
      agentName: 'Verity',
      model: 'test-model',
      bookSlug: 'test-book',
      sessionId: 'session-1',
      callId: 'call-1',
      onEvent: (e) => forwarded.push(e),
    },
    options
  );
}

const doneEvent = (filesTouched: Record<string, number> = {}): StreamEvent => ({
  type: 'done',
  inputTokens: 10,
  outputTokens: 5,
  thinkingTokens: 2,
  filesTouched,
});

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  db = makeDb();
  const recorder = makeUsageRecorder();
  usageRecords = recorder.records;
  manager = new StreamManager(db, recorder.usage);
  forwarded = [];
  conversationId = makeConversation(db).id;
  db.createStreamSession({
    id: 'session-1',
    conversationId,
    agentName: 'Verity',
    model: 'test-model',
    bookSlug: 'test-book',
    startedAt: '2026-01-01 00:00:00',
    endedAt: null,
    finalStage: 'idle',
    filesTouched: {},
    interrupted: false,
  });
});

afterEach(() => {
  db.close();
  vi.restoreAllMocks();
});

describe('stream lifecycle', () => {
  it('registers the stream, emits callStart, and accumulates deltas', () => {
    const stream = start();

    expect(forwarded[0]).toMatchObject({ type: 'callStart', agentName: 'Verity', bookSlug: 'test-book' });
    expect(manager.getActiveStream()).toMatchObject({ conversationId, progressStage: 'idle' });
    expect(manager.getActiveStreamForBook('test-book')?.sessionId).toBe('session-1');
    expect(manager.getActiveStreamForBook('other-book')).toBeNull();

    stream.onEvent({ type: 'thinkingDelta', text: 'hmm ' });
    stream.onEvent({ type: 'textDelta', text: 'Hello' });
    stream.onEvent({ type: 'textDelta', text: ' world' });
    stream.onEvent({ type: 'progressStage', stage: 'drafting' });

    expect(stream.getResponseBuffer()).toBe('Hello world');
    expect(stream.getThinkingBuffer()).toBe('hmm ');
    expect(manager.getActiveStream()).toMatchObject({
      textBuffer: 'Hello world',
      thinkingBuffer: 'hmm ',
      progressStage: 'drafting',
    });
  });

  it('done saves the assistant message, records usage, ends the session, and clears the stream', () => {
    const stream = start();
    stream.onEvent({ type: 'textDelta', text: 'The reply.' });
    stream.onEvent({ type: 'thinkingDelta', text: 'reasoning' });
    stream.onEvent(doneEvent({ 'a.md': 1 }));

    const messages = db.getMessages(conversationId);
    expect(messages.at(-1)).toMatchObject({ role: 'assistant', content: 'The reply.', thinking: 'reasoning' });

    expect(usageRecords).toEqual([
      { conversationId, inputTokens: 10, outputTokens: 5, thinkingTokens: 2, model: 'test-model' },
    ]);

    expect(db.getActiveStreamSessions()).toEqual([]); // session ended
    expect(manager.getActiveStream()).toBeNull();
    expect(forwarded.at(-1)?.type).toBe('done'); // still forwarded to caller
  });

  it('records the cost the provider reported with the usage', () => {
    const stream = start();
    stream.onEvent({ ...doneEvent(), costUsd: 0.37 } as StreamEvent);
    expect(usageRecords).toEqual([
      { conversationId, inputTokens: 10, outputTokens: 5, thinkingTokens: 2, model: 'test-model', costUsd: 0.37 },
    ]);
  });

  it('an error keeps the reply so far, marked as cut off, and invokes onError with it', async () => {
    const onError = vi.fn(async () => undefined);
    const stream = start({ onError });

    stream.onEvent({ type: 'thinkingDelta', text: 'planning the edit' });
    stream.onEvent({ type: 'textDelta', text: 'partial out' });
    stream.onEvent({ type: 'error', message: 'terminated' });
    await stream.awaitPendingHook();

    expect(onError).toHaveBeenCalledWith('partial out');
    const saved = db.getMessages(conversationId).filter((m) => m.role === 'assistant');
    expect(saved).toHaveLength(1);
    expect(saved[0].content).toBe(`partial out\n\n${INTERRUPTED_MARKER}`);
    expect(saved[0].thinking).toBe('planning the edit');
    expect(usageRecords).toEqual([]);
    expect(manager.getActiveStream()).toBeNull();
    expect(db.getActiveStreamSessions()).toEqual([]);
  });

  it('an error after thinking but before any reply text keeps the thinking', () => {
    const stream = start();
    stream.onEvent({ type: 'thinkingDelta', text: 'hmm' });
    stream.onEvent({ type: 'error', message: 'terminated' });

    const saved = db.getMessages(conversationId).filter((m) => m.role === 'assistant');
    expect(saved.map((m) => [m.content, m.thinking])).toEqual([[INTERRUPTED_BEFORE_REPLY, 'hmm']]);
  });

  it('an error before anything arrived saves nothing, and a second error is ignored', () => {
    const stream = start();
    stream.onEvent({ type: 'error', message: 'refused' });
    stream.onEvent({ type: 'error', message: 'refused again' });

    expect(db.getMessages(conversationId).some((m) => m.role === 'assistant')).toBe(false);
    expect(forwarded.filter((e) => e.type === 'error')).toHaveLength(1);
  });

  it('awaitPendingHook waits for the async onDone hook (and resolves immediately without one)', async () => {
    let hookFinished = false;
    const stream = start({
      onDone: async () => {
        await new Promise((resolve) => setTimeout(resolve, 20));
        hookFinished = true;
      },
    });

    stream.onEvent(doneEvent());
    expect(hookFinished).toBe(false);
    await stream.awaitPendingHook();
    expect(hookFinished).toBe(true);

    const bare = start();
    await expect(bare.awaitPendingHook()).resolves.toBeUndefined();
  });
});

describe('file tracking', () => {
  it('keeps the book busy until the onDone/onError follow-up work has finished', async () => {
    let finish: () => void = () => undefined;
    const handle = start({ onDone: () => new Promise<void>((r) => { finish = r; }) });
    expect(manager.isBookBusy('test-book')).toBe(true); // streaming
    handle.onEvent(doneEvent());
    expect(manager.getActiveStreamForBook('test-book')).toBeNull();
    expect(manager.isBookBusy('test-book')).toBe(true); // validator/extraction still running
    finish();
    await handle.awaitPendingHook();
    expect(manager.isBookBusy('test-book')).toBe(false);

    const failing = start({ onError: async () => { throw new Error('boom'); } });
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    failing.onEvent({ type: 'error', message: 'x' } as StreamEvent);
    await failing.awaitPendingHook();
    expect(manager.isBookBusy('test-book')).toBe(false);
  });

  it('accumulates deduplicated filesChanged paths and tracks Write/Edit tool durations', () => {
    const stream = start();

    stream.onEvent({ type: 'filesChanged', paths: ['a.md', 'b.md'] });
    stream.onEvent({ type: 'filesChanged', paths: ['b.md', 'c.md'] });
    stream.onEvent({
      type: 'toolDuration',
      tool: { toolName: 'Write', toolId: 't1', filePath: 'a.md', status: 'complete', startedAt: 0, endedAt: 1, durationMs: 1 },
    });
    stream.onEvent({
      type: 'toolDuration',
      tool: { toolName: 'Read', toolId: 't2', filePath: 'x.md', status: 'complete', startedAt: 0, endedAt: 1, durationMs: 1 },
    });

    expect(stream.getChangedFiles()).toEqual(['a.md', 'b.md', 'c.md']);
    expect(manager.getActiveStream()?.filesTouched).toEqual({ 'a.md': 1 }); // Read not counted
  });

  it('trackFilesChanged: false disables accumulation', () => {
    const stream = start({ trackFilesChanged: false });
    stream.onEvent({ type: 'filesChanged', paths: ['a.md'] });
    expect(stream.getChangedFiles()).toEqual([]);
  });
});

describe('cleanup paths', () => {
  it('cleanupErroredStream ends the session and clears the entry', () => {
    start();
    manager.cleanupErroredStream(conversationId, 'session-1');

    expect(manager.getActiveStream()).toBeNull();
    expect(db.getActiveStreamSessions()).toEqual([]);
  });
});

describe('stopped by the writer (#53)', () => {
  it('a provider that reports a normal finish after the stop: the partial reply is saved once, marked stopped', () => {
    const onDone = vi.fn();
    const stream = start({ onDone });
    stream.onEvent({ type: 'textDelta', text: 'The stairs wound up' });
    manager.markStopped(conversationId);
    stream.onEvent({ type: 'textDelta', text: ' into the dark' });
    stream.onEvent(doneEvent());
    stream.onEvent(doneEvent()); // a straggler

    const saved = db.getMessages(conversationId);
    expect(saved).toHaveLength(1);
    expect(saved[0].content).toBe('The stairs wound up into the dark\n\n*[Stopped by the writer]*');
    expect(forwarded.filter((e) => e.type === 'done')).toHaveLength(1);
    expect(onDone).not.toHaveBeenCalled(); // no post-turn processing of half a reply
    expect(manager.getActiveStream()).toBeNull();
    expect(usageRecords).toHaveLength(1);
  });

  it("a CLI killed by the stop exits like an error: it's a stop, not an error", () => {
    const stream = start();
    manager.markStopped(conversationId);
    stream.onEvent({ type: 'error', message: 'Claude CLI exited with code 143' });

    expect(forwarded.some((e) => e.type === 'error')).toBe(false);
    expect(forwarded.at(-1)?.type).toBe('done');
    expect(db.getMessages(conversationId)[0].content).toBe(STOPPED_BEFORE_REPLY);
  });

  it('a provider that never reports back: the turn is ended by finishStopped, once', () => {
    const stream = start();
    stream.onEvent({ type: 'textDelta', text: 'Partial.' });
    manager.markStopped(conversationId);
    manager.finishStopped(conversationId);
    manager.finishStopped(conversationId);
    stream.onEvent(doneEvent()); // late

    expect(db.getMessages(conversationId).map((m) => m.content)).toEqual(['Partial.\n\n*[Stopped by the writer]*']);
    expect(forwarded.filter((e) => e.type === 'done')).toHaveLength(1);
  });

  it('the next turn is not treated as stopped', () => {
    start();
    manager.markStopped(conversationId);
    manager.finishStopped(conversationId);
    expect(manager.wasStopped(conversationId)).toBe(true);
    const next = start();
    expect(manager.wasStopped(conversationId)).toBe(false);
    next.onEvent({ type: 'textDelta', text: 'Full reply.' });
    next.onEvent(doneEvent());
    expect(db.getMessages(conversationId).at(-1)?.content).toBe('Full reply.');
  });
});

describe('a local model\'s transcript', () => {
  const entries = [
    { role: 'assistant' as const, content: '', toolCalls: [{ id: 'c1', name: 'Edit', arguments: { file_path: 'a.md', old_string: 'x', new_string: 'y' } }] },
    { role: 'tool' as const, toolCallId: 'c1', name: 'Edit', content: 'Successfully edited a.md' },
    { role: 'assistant' as const, content: 'Done.' },
  ];

  it('is saved with the reply and not passed on', () => {
    const stream = start();
    stream.onEvent({ type: 'textDelta', text: 'Done.' });
    stream.onEvent({ type: 'transcript', entries });
    stream.onEvent(doneEvent());

    expect(forwarded.some((e) => e.type === 'transcript')).toBe(false);
    const reply = db.getMessages(conversationId).at(-1)!;
    expect(reply.content).toBe('Done.');
    expect(db.getTranscripts(conversationId).get(reply.id)).toEqual(entries);
  });

  it('keeps the app\'s notes and says it was cut off when the reply errors', () => {
    const stream = start();
    stream.onEvent({ type: 'textDelta', text: 'Working.\n\n> **Novel Engine:** Verity changed source/story-bible.md, which a markup discussion must not touch. The earlier version has been put back.\n\n' });
    stream.onEvent({ type: 'transcript', entries });
    stream.onEvent({ type: 'error', message: 'connection dropped' });

    const reply = db.getMessages(conversationId).at(-1)!;
    expect(db.getTranscripts(conversationId).get(reply.id)?.at(-1)).toEqual({
      role: 'assistant',
      content: `> **Novel Engine:** Verity changed source/story-bible.md, which a markup discussion must not touch. The earlier version has been put back.\n\n${INTERRUPTED_MARKER}`,
    });
  });

  it('is not saved for a reply that had none', () => {
    const stream = start();
    stream.onEvent({ type: 'textDelta', text: 'Hello' });
    stream.onEvent(doneEvent());
    expect(db.getTranscripts(conversationId).size).toBe(0);
  });
});
