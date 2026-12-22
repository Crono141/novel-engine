import { readFile, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { IDatabaseService } from '@domain/interfaces';
import type { StreamEvent } from '@domain/types';
import { LlamaServerClient, isDroppedConnection, maxTokensWithThinking, reasoningEffortFor, thinkingRequestFields, thinkingStyleOf } from './LlamaServerClient';
import { rawStreamResponse, sseBody } from '../../test/fixtures/ollama-responses';
import { cleanupTempDirs, makeTempDir } from '../../test/tempDir';
import { CHANGE_RECORD_HEADING } from '@domain/changeRecord';

const BASE_URL = 'http://llama.test:8080';

type Json = Record<string, unknown>;

function contentDelta(content: string): Json {
  return { choices: [{ index: 0, delta: { content } }] };
}

function toolCallDelta(index: number, name: string | undefined, argsFragment: string): Json {
  return {
    choices: [
      { index: 0, delta: { tool_calls: [{ index, ...(name ? { function: { name, arguments: argsFragment } } : { function: { arguments: argsFragment } }) }] } },
    ],
  };
}

function finishChunk(usage?: { prompt: number; completion: number }): Json {
  return {
    choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
    ...(usage ? { usage: { prompt_tokens: usage.prompt, completion_tokens: usage.completion } } : {}),
  };
}

/** A response whose body sends `events` and then breaks like a dropped socket. */
function droppingResponse(events: Json[]): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      if (events.length > 0) controller.enqueue(encoder.encode(sseBody(events, false)));
      setTimeout(() => controller.error(new TypeError('terminated')), 0);
    },
  });
  return new Response(stream, { status: 200 });
}

/** Run `send()` while fast-forwarding the retry waits. */
async function sendWithTimers(): Promise<void> {
  vi.useFakeTimers();
  try {
    const done = send();
    for (let i = 0; i < 20; i++) await vi.advanceTimersByTimeAsync(1_000);
    await done;
  } finally {
    vi.useRealTimers();
  }
}

let booksDir: string;
let events: StreamEvent[];
let client: LlamaServerClient;
let fetchCalls: { url: string; init?: RequestInit }[];

function stubFetch(chatQueue: (() => Response | Promise<Response>)[], props?: Json): void {
  fetchCalls = [];
  vi.stubGlobal('fetch', (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    fetchCalls.push({ url, init });
    if (props && url.includes('/props')) {
      return new Response(JSON.stringify(props), { status: 200 });
    }
    if (url.endsWith('/v1/chat/completions')) {
      const next = chatQueue.shift();
      if (!next) throw new Error('no scripted chat response left');
      return next();
    }
    throw new Error(`unexpected URL ${url}`);
  }) as typeof fetch);
}

function send(overrides: Partial<Parameters<LlamaServerClient['sendMessage']>[0]> = {}): Promise<void> {
  return client.sendMessage({
    model: 'qwen2.5-32b',
    systemPrompt: 'You are Verity.',
    messages: [{ role: 'user', content: 'Write the scene.' }],
    maxTokens: 4096,
    conversationId: 'conv-1',
    bookSlug: 'my-book',
    onEvent: (e) => events.push(e),
    ...overrides,
  });
}

function chatBody(index = 0): Record<string, unknown> {
  const call = fetchCalls.filter((c) => c.url.endsWith('/v1/chat/completions'))[index];
  return JSON.parse(String(call.init?.body)) as Record<string, unknown>;
}

beforeEach(async () => {
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  booksDir = await makeTempDir();
  await mkdir(path.join(booksDir, 'my-book'), { recursive: true });
  client = new LlamaServerClient(booksDir, { persistStreamEventBatch: vi.fn() } as unknown as IDatabaseService, BASE_URL);
  events = [];
});

afterEach(async () => {
  vi.unstubAllGlobals();
  await cleanupTempDirs();
  vi.restoreAllMocks();
});

describe('single-turn streaming', () => {
  it('parses SSE content deltas and reports server-provided usage', async () => {
    stubFetch([
      () => rawStreamResponse([sseBody([contentDelta('Hello '), contentDelta('world.'), finishChunk({ prompt: 150, completion: 42 })])]),
    ]);

    await send();

    expect(events.map((e) => e.type)).toEqual(['blockStart', 'textDelta', 'textDelta', 'blockEnd', 'transcript', 'done']);
    expect(events.at(-1)).toMatchObject({ inputTokens: 150, outputTokens: 42, filesTouched: {} });

    const body = chatBody();
    expect(body.model).toBe('qwen2.5-32b');
    expect(body.stream).toBe(true);
    expect(body.max_tokens).toBe(4096);
    expect((body.tools as unknown[]).length).toBe(6);
    expect((body.messages as Json[])[0]).toEqual({ role: 'system', content: 'You are Verity.' });
  });

  it('sends the thinking budget on top of the output cap', async () => {
    stubFetch([() => rawStreamResponse([sseBody([contentDelta('Done.'), finishChunk()])])]);

    await send({ thinkingBudget: 10000 });

    const body = chatBody();
    expect(body.max_tokens).toBe(14096);
    expect(body.thinking_budget_tokens).toBe(10000);
    expect(body).not.toHaveProperty('chat_template_kwargs');
  });

  it('reports an error the server sends partway through, instead of skipping it', async () => {
    stubFetch([
      () => rawStreamResponse([sseBody([contentDelta('{"chap'), { error: { code: 500, message: 'the request exceeds the available context size' } }])]),
    ]);
    await send({ noTools: true });
    const error = events.find((e) => e.type === 'error');
    expect(error).toMatchObject({ message: expect.stringContaining('exceeds the available context size') });
    expect(events.some((e) => e.type === 'done')).toBe(false);
  });

  it('offers no tools on a text-only call', async () => {
    stubFetch([() => rawStreamResponse([sseBody([contentDelta('{"ok":true}'), finishChunk()])])]);
    await send({ noTools: true });
    expect(chatBody()).not.toHaveProperty('tools');
  });

  it('sends the writer\'s thinking setting: off, a budget, or the server default', async () => {
    const reply = () => rawStreamResponse([sseBody([contentDelta('ok'), finishChunk()])]);
    stubFetch([reply, reply, reply]);

    await send({ thinkingBudget: 0 });
    await send({ thinkingBudget: 4000 });
    await send({});

    expect(chatBody(0).chat_template_kwargs).toEqual({ enable_thinking: false });
    expect(chatBody(0).thinking_budget_tokens).toBeUndefined();
    expect(chatBody(1).thinking_budget_tokens).toBe(4000);
    expect(chatBody(1).chat_template_kwargs).toBeUndefined();
    expect(chatBody(2)).not.toHaveProperty('thinking_budget_tokens');
    expect(chatBody(2)).not.toHaveProperty('chat_template_kwargs');
  });

  it('thinkingRequestFields maps budgets to llama-server fields', () => {
    expect(thinkingRequestFields(undefined)).toEqual({});
    expect(thinkingRequestFields(0)).toEqual({ chat_template_kwargs: { enable_thinking: false } });
    expect(thinkingRequestFields(-5)).toEqual({ chat_template_kwargs: { enable_thinking: false } });
    expect(thinkingRequestFields(1024.4)).toEqual({ thinking_budget_tokens: 1024 });
  });

  it('thinkingRequestFields sends only an accepted effort level to effort-style templates', () => {
    const glimmer = { kind: 'effort', efforts: ['low', 'medium', 'high', 'xhigh'] } as const;
    expect(thinkingRequestFields(undefined, glimmer)).toEqual({});
    expect(thinkingRequestFields(0, glimmer)).toEqual({ chat_template_kwargs: { reasoning_effort: 'low' } });
    expect(thinkingRequestFields(4000, glimmer)).toEqual({ chat_template_kwargs: { reasoning_effort: 'medium' } });
    expect(thinkingRequestFields(16000, glimmer)).toEqual({ chat_template_kwargs: { reasoning_effort: 'high' } });
    expect(thinkingRequestFields(24000, glimmer)).toEqual({ chat_template_kwargs: { reasoning_effort: 'xhigh' } });
  });

  it.each([[0, 'off'], [1, 'low'], [1499, 'low'], [1500, 'medium'], [7999, 'medium'], [8000, 'high'], [19999, 'high'], [20000, 'xhigh']] as const)(
    'reasoningEffortFor(%i) is %s', (budget, effort) => {
      expect(reasoningEffortFor(budget)).toBe(effort);
    },
  );

  it('reasoningEffortFor picks the nearest accepted level, lower first', () => {
    expect(reasoningEffortFor(4000, ['off', 'low', 'high', 'xhigh'])).toBe('low');
    expect(reasoningEffortFor(0, ['low', 'medium'])).toBe('low');
    expect(reasoningEffortFor(30000, ['low', 'medium'])).toBe('medium');
  });

  it('thinkingStyleOf tells effort-only templates from budget ones', () => {
    const glimmer = "{%- set reasoning_effort_map = {'low': 8, 'medium': 32, 'high': 256, 'xhigh': 512} -%}";
    const qwen = "{%- if enable_thinking is false and reasoning_effort != 'off' -%}{{ raise_exception('xhigh, high, low and off') }}{% if reasoning_effort in ['xhigh', 'high', 'low', 'off'] %}";
    expect(thinkingStyleOf(glimmer)).toEqual({ kind: 'effort', efforts: ['low', 'medium', 'high', 'xhigh'] });
    expect(thinkingStyleOf(qwen)).toEqual({ kind: 'budget' });
    expect(thinkingStyleOf('{{ messages }}')).toEqual({ kind: 'budget' });
    expect(thinkingStyleOf(undefined)).toEqual({ kind: 'budget' });
    expect(thinkingStyleOf('reasoning_effort without levels')).toEqual({ kind: 'budget' });
  });

  it('reads the template once per model and sends its effort level', async () => {
    const reply = () => rawStreamResponse([sseBody([contentDelta('ok'), finishChunk()])]);
    stubFetch([reply, reply], { chat_template: "{% set m = {'low': 8, 'medium': 32, 'high': 256, 'xhigh': 512} %}{{ m[reasoning_effort] }}" });

    await send({ thinkingBudget: 16000 });
    await send({ thinkingBudget: 0 });

    expect(chatBody(0).chat_template_kwargs).toEqual({ reasoning_effort: 'high' });
    expect(chatBody(0)).not.toHaveProperty('thinking_budget_tokens');
    expect(chatBody(1).chat_template_kwargs).toEqual({ reasoning_effort: 'low' });
    expect(fetchCalls.filter((c) => c.url.includes('/props?model=')).length).toBe(1);
  });

  it('maxTokensWithThinking adds the thinking budget to the output cap', () => {
    expect(maxTokensWithThinking(8192, undefined)).toBe(8192);
    expect(maxTokensWithThinking(8192, 0)).toBe(8192);
    expect(maxTokensWithThinking(8192, 10000)).toBe(18192);
  });

  it('estimates tokens when the server sends no usage', async () => {
    stubFetch([() => rawStreamResponse([sseBody([contentDelta('word '.repeat(80)), finishChunk()])])]);

    await send();

    const done = events.at(-1);
    expect(done?.type).toBe('done');
    if (done?.type === 'done') {
      expect(done.outputTokens).toBe(100); // 400 chars / 4
      expect(done.inputTokens).toBeGreaterThan(0);
    }
  });

  it('translates <think> tags into thinking blocks even when split across chunks', async () => {
    const full = sseBody([
      contentDelta('<thi'),
      contentDelta('nk>plan the scene</th'),
      contentDelta('ink>The scene begins.'),
      finishChunk(),
    ]);
    stubFetch([() => rawStreamResponse([full])]);

    await send();

    const types = events.map((e) => e.type);
    expect(types).toEqual([
      'blockStart', // thinking
      'progressStage',
      'thinkingDelta', // partial-tag buffering coalesces the fragments
      'blockEnd',
      'thinkingSummary',
      'blockStart', // text
      'textDelta',
      'blockEnd',
      'transcript', // the reply as it happened, saved with it
      'done',
    ]);
    const thinking = events.filter((e) => e.type === 'thinkingDelta').map((e) => e.text).join('');
    expect(thinking).toBe('plan the scene');
    expect(events.filter((e) => e.type === 'textDelta').map((e) => e.text).join('')).toBe('The scene begins.');
  });

  it('reassembles SSE lines split across network chunks', async () => {
    const line = `data: ${JSON.stringify(contentDelta('split payload'))}\n`;
    stubFetch([
      () => rawStreamResponse([line.slice(0, 18), line.slice(18), sseBody([finishChunk()])]),
    ]);

    await send();

    expect(events.filter((e) => e.type === 'textDelta').map((e) => e.text)).toEqual(['split payload']);
  });
});

describe('tool-call loop', () => {
  it('accumulates streamed tool-call fragments, executes them, and threads OpenAI-format results', async () => {
    const args = JSON.stringify({ file_path: 'source/scene.md', content: 'Scene prose.' });
    stubFetch([
      () =>
        rawStreamResponse([
          sseBody([
            toolCallDelta(0, 'Write', args.slice(0, 20)),
            toolCallDelta(0, undefined, args.slice(20)),
            finishChunk(),
          ]),
        ]),
      () => rawStreamResponse([sseBody([contentDelta('Scene written.'), finishChunk({ prompt: 10, completion: 5 })])]),
    ]);

    await send();

    // Real file written through ToolExecutor
    expect(await readFile(path.join(booksDir, 'my-book', 'source/scene.md'), 'utf-8')).toBe('Scene prose.');

    expect(events.find((e) => e.type === 'filesChanged')).toMatchObject({ paths: ['source/scene.md'] });
    expect(events.at(-1)).toMatchObject({ type: 'done', filesTouched: { 'source/scene.md': 1 }, isMaxTurns: false });

    // Second request: assistant tool_calls entry with stringified args + tool result with matching id
    const second = chatBody(1);
    const messages = second.messages as { role: string; content: string | null; tool_calls?: { id: string; function: { name: string; arguments: string } }[]; tool_call_id?: string }[];
    const assistant = messages.find((m) => m.role === 'assistant' && m.tool_calls);
    expect(assistant?.tool_calls?.[0].function.name).toBe('Write');
    expect(JSON.parse(assistant?.tool_calls?.[0].function.arguments ?? '{}')).toMatchObject({ file_path: 'source/scene.md' });
    const toolMsg = messages.find((m) => m.role === 'tool');
    expect(toolMsg?.tool_call_id).toBe(assistant?.tool_calls?.[0].id);
    expect(toolMsg?.content).toContain('Successfully wrote');
  });

  it('ends with the reply\'s transcript: its tool calls, their results and its last words, the Read left out', async () => {
    await writeFile(path.join(booksDir, 'my-book', 'notes.md'), `Opening line here. ${'word '.repeat(300)}`, 'utf-8');
    stubFetch([
      () => rawStreamResponse([sseBody([contentDelta('Reading.'), toolCallDelta(0, 'Read', JSON.stringify({ file_path: 'notes.md' })), finishChunk()])]),
      () => rawStreamResponse([sseBody([toolCallDelta(0, 'Edit', JSON.stringify({ file_path: 'notes.md', old_string: 'Opening line here.', new_string: 'A better opening.' })), finishChunk()])]),
      () => rawStreamResponse([sseBody([contentDelta('Fixed the opening.'), finishChunk()])]),
    ]);

    await send();

    const types = events.map((e) => e.type);
    expect(types.indexOf('transcript')).toBe(types.length - 2);
    const transcript = events.find((e) => e.type === 'transcript');
    if (transcript?.type !== 'transcript') throw new Error('no transcript');
    const [read, readResult, edit, editResult, last] = transcript.entries;
    expect(read).toMatchObject({ role: 'assistant', content: 'Reading.', toolCalls: [{ name: 'Read', arguments: { file_path: 'notes.md' } }] });
    expect(readResult).toMatchObject({ role: 'tool', name: 'Read', content: expect.stringContaining('is left out here') });
    expect(edit).toMatchObject({ role: 'assistant', toolCalls: [{ name: 'Edit', arguments: { old_string: 'Opening line here.', new_string: 'A better opening.' } }] });
    expect(editResult).toMatchObject({ role: 'tool', name: 'Edit', content: expect.stringContaining('Successfully edited') });
    expect(last).toEqual({ role: 'assistant', content: 'Fixed the opening.' });
    expect(transcript.entries).toHaveLength(5);
  });

  it('a failed tool keeps the loop alive and surfaces status error', async () => {
    stubFetch([
      () =>
        rawStreamResponse([
          sseBody([toolCallDelta(0, 'Read', JSON.stringify({ file_path: 'missing.md' })), finishChunk()]),
        ]),
      () => rawStreamResponse([sseBody([contentDelta('Recovered.'), finishChunk()])]),
    ]);

    await send();

    const completions = events.filter((e) => e.type === 'toolUse' && e.tool.status !== 'started');
    expect(completions[0]).toMatchObject({ tool: { toolName: 'Read', status: 'error' } });
    expect(events.at(-1)?.type).toBe('done');
  });

  it('stops at maxTurns while tools keep coming', async () => {
    const toolTurn = () =>
      rawStreamResponse([sseBody([toolCallDelta(0, 'LS', JSON.stringify({ path: '.' })), finishChunk()])]);
    stubFetch([toolTurn, toolTurn, toolTurn]);

    await send({ maxTurns: 2 });

    expect(fetchCalls.filter((c) => c.url.endsWith('/v1/chat/completions')).length).toBe(2);
    expect(events.at(-1)).toMatchObject({ type: 'done', isMaxTurns: true });
  });

  it('budgets the loop against the server n_ctx from /props, not the global ceiling', async () => {
    const toolTurn = () =>
      rawStreamResponse([sseBody([toolCallDelta(0, 'LS', JSON.stringify({ path: '.' })), finishChunk()])]);
    // n_ctx 1,000 → ceiling 980 tokens. The prompt alone is ~2,000 tokens, so the
    // second turn must stop at the ceiling. Against the old 250K budget it would
    // have gone on to request turn 2.
    stubFetch([toolTurn, toolTurn], { default_generation_settings: { n_ctx: 1000 } });

    await send({ messages: [{ role: 'user', content: 'x'.repeat(8000) }], maxTurns: 5 });

    expect(fetchCalls.filter((c) => c.url.endsWith('/v1/chat/completions')).length).toBe(1);
    expect(events.find((e) => e.type === 'status' && e.message.startsWith('Context limit approaching'))).toBeDefined();
    expect(events.at(-1)?.type).toBe('done');
    // Asked for the request's own model (router mode), and only after the first turn.
    const propsCalls = fetchCalls.map((c) => c.url).filter((u) => u.includes('/props'));
    expect(propsCalls).toEqual([`${BASE_URL}/props?model=qwen2.5-32b`]);
    expect(fetchCalls.findIndex((c) => c.url.includes('/props')))
      .toBeGreaterThan(fetchCalls.findIndex((c) => c.url.endsWith('/v1/chat/completions')));
  });

  it('does not look up /props for a single-turn reply', async () => {
    stubFetch([() => rawStreamResponse([sseBody([contentDelta('Done.'), finishChunk()])])], { n_ctx: 1000 });

    await send();

    expect(fetchCalls.some((c) => c.url.includes('/props'))).toBe(false);
  });
});

describe('failures + lifecycle', () => {
  it('HTTP errors become error events and the call resolves', async () => {
    stubFetch([() => new Response('overloaded', { status: 500 })]);

    await send();

    expect(events.at(-1)).toEqual({
      type: 'error',
      message: 'llama-server API error 500: overloaded',
    });
  });

  it('maps ECONNREFUSED to the not-reachable message', async () => {
    stubFetch([
      () => {
        throw new Error('connect ECONNREFUSED 127.0.0.1:8080');
      },
    ]);

    await send();

    expect(events.at(-1)).toMatchObject({
      type: 'error',
      message: expect.stringContaining('llama-server not reachable'),
    });
  });

  it('shows reasoning_content as a thinking block before the reply', async () => {
    stubFetch([
      () => rawStreamResponse([sseBody([
        { choices: [{ index: 0, delta: { reasoning_content: 'Weighing ' } }] },
        { choices: [{ index: 0, delta: { reasoning_content: 'options.' } }] },
        contentDelta('Answer.'),
        finishChunk(),
      ])]),
    ]);

    await send();

    expect(events.map((e) => e.type).filter((t) => t !== 'progressStage' && t !== 'thinkingSummary')).toEqual([
      'blockStart', 'thinkingDelta', 'thinkingDelta', 'blockEnd', 'blockStart', 'textDelta', 'blockEnd', 'transcript', 'done',
    ]);
    expect(events[0]).toEqual({ type: 'blockStart', blockType: 'thinking' });
    expect(events.filter((e) => e.type === 'thinkingDelta').map((e) => (e as { text: string }).text).join('')).toBe('Weighing options.');
  });

  it('asks again when the connection drops before any reply text, closing the half-shown thinking', async () => {
    stubFetch([
      () => droppingResponse([{ choices: [{ index: 0, delta: { reasoning_content: 'Hmm' } }] }]),
      () => rawStreamResponse([sseBody([contentDelta('Done.'), finishChunk()])]),
    ]);

    await sendWithTimers();

    const types = events.map((e) => e.type).filter((t) => t !== 'progressStage' && t !== 'thinkingSummary');
    expect(types).toEqual([
      'blockStart', 'thinkingDelta', 'thinkingDelta', 'blockEnd', 'status', 'blockStart', 'textDelta', 'blockEnd', 'transcript', 'done',
    ]);
    expect(events.find((e) => e.type === 'status')).toMatchObject({ type: 'status', message: expect.stringContaining('dropped the connection') });
    expect(fetchCalls.filter((c) => c.url.endsWith('/v1/chat/completions'))).toHaveLength(2);
  });

  it('gives up after two retries with a plain-English message', async () => {
    stubFetch([() => droppingResponse([]), () => droppingResponse([]), () => droppingResponse([])]);

    await sendWithTimers();

    expect(events.filter((e) => e.type === 'status')).toHaveLength(2);
    expect(events.at(-1)).toMatchObject({ type: 'error', message: expect.stringContaining('closed the connection partway') });
  });

  it('does not retry once reply text has been shown (it would repeat)', async () => {
    stubFetch([() => droppingResponse([contentDelta('Half a sent')]), () => rawStreamResponse([sseBody([finishChunk()])])]);

    await sendWithTimers();

    expect(events.some((e) => e.type === 'status')).toBe(false);
    expect(events.at(-1)).toMatchObject({ type: 'error', message: expect.stringContaining('closed the connection partway') });
    expect(fetchCalls.filter((c) => c.url.endsWith('/v1/chat/completions'))).toHaveLength(1);
  });

  it('recognizes dropped connections but not aborts or bad requests', () => {
    expect(isDroppedConnection(new TypeError('terminated'))).toBe(true);
    expect(isDroppedConnection(Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNRESET' } }))).toBe(true);
    expect(isDroppedConnection(new Error('llama-server API error 503: Loading model'))).toBe(true);
    expect(isDroppedConnection(new Error('llama-server API error 400: bad'))).toBe(false);
    expect(isDroppedConnection(Object.assign(new Error('terminated'), { name: 'AbortError' }))).toBe(false);
  });

  it('abort resolves gracefully with done and clears tracking', async () => {
    stubFetch([
      () =>
        new Promise<Response>((_resolve, reject) => {
          setTimeout(() => {
            client.abortStream('conv-1');
            reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
          }, 20);
        }),
    ]);

    await send();

    expect(events.at(-1)).toMatchObject({ type: 'done', inputTokens: 0, outputTokens: 0 });
    expect(client.hasActiveProcesses()).toBe(false);
  });
});

describe('availability + base URL', () => {
  it('isAvailable prefers /health, falls back to /v1/models, and caches', async () => {
    const urls: string[] = [];
    vi.stubGlobal('fetch', (async (input: string | URL | Request) => {
      const url = String(input);
      urls.push(url);
      if (url.endsWith('/health')) throw new Error('no health endpoint');
      if (url.endsWith('/v1/models')) return new Response('{}', { status: 200 });
      throw new Error('unexpected');
    }) as typeof fetch);

    expect(await client.isAvailable()).toBe(true);
    expect(urls).toEqual([`${BASE_URL}/health`, `${BASE_URL}/v1/models`]);

    expect(await client.isAvailable()).toBe(true); // cached — no new calls
    expect(urls.length).toBe(2);

    client.invalidateAvailabilityCache();
    vi.stubGlobal('fetch', (async () => {
      throw new Error('down');
    }) as typeof fetch);
    expect(await client.isAvailable()).toBe(false);
  });

  it('reads per-slot n_ctx from /props, caches it, and re-reads after a base URL change', async () => {
    const urls: string[] = [];
    vi.stubGlobal('fetch', (async (input: string | URL | Request) => {
      const url = String(input);
      urls.push(url);
      if (url.endsWith('/props')) {
        return new Response(JSON.stringify({ default_generation_settings: { n_ctx: 131072 } }), { status: 200 });
      }
      throw new Error('unexpected');
    }) as typeof fetch);

    expect(await client.getServerContextWindow()).toBe(131072);
    expect(await client.getServerContextWindow()).toBe(131072); // cached
    expect(urls).toEqual([`${BASE_URL}/props`]);

    client.setBaseUrl('http://other:8080');
    expect(await client.getServerContextWindow()).toBe(131072);
    expect(urls).toEqual([`${BASE_URL}/props`, 'http://other:8080/props']);
  });

  it('in router mode, asks for the model\'s own props and caches per model', async () => {
    const urls: string[] = [];
    vi.stubGlobal('fetch', (async (input: string | URL | Request) => {
      const url = String(input);
      urls.push(url);
      // Router: bare /props reports n_ctx 0; per-model props report the slot size.
      if (url === `${BASE_URL}/props`) {
        return new Response(JSON.stringify({ default_generation_settings: { n_ctx: 0 } }), { status: 200 });
      }
      if (url === `${BASE_URL}/props?model=gemma4-12b`) {
        return new Response(JSON.stringify({ default_generation_settings: { n_ctx: 32768 } }), { status: 200 });
      }
      if (url === `${BASE_URL}/props?model=org%2Fbig%20model`) {
        return new Response(JSON.stringify({ default_generation_settings: { n_ctx: 262144 } }), { status: 200 });
      }
      throw new Error(`unexpected ${url}`);
    }) as typeof fetch);

    expect(await client.getServerContextWindow()).toBeUndefined(); // 0 = not reported
    expect(await client.getServerContextWindow('gemma4-12b')).toBe(32768);
    expect(await client.getServerContextWindow('org/big model')).toBe(262144);
    expect(await client.getServerContextWindow('gemma4-12b')).toBe(32768); // cached
    expect(urls.length).toBe(3);
  });

  it('falls back to the bare /props when the server rejects ?model=', async () => {
    const urls: string[] = [];
    vi.stubGlobal('fetch', (async (input: string | URL | Request) => {
      const url = String(input);
      urls.push(url);
      if (url.includes('?model=')) return new Response('bad request', { status: 400 });
      return new Response(JSON.stringify({ default_generation_settings: { n_ctx: 65536 } }), { status: 200 });
    }) as typeof fetch);

    expect(await client.getServerContextWindow('only-model')).toBe(65536);
    expect(urls).toEqual([`${BASE_URL}/props?model=only-model`, `${BASE_URL}/props`]);
  });

  it('does not cache "not reported", so a later answer is picked up', async () => {
    let calls = 0;
    vi.stubGlobal('fetch', (async () => { calls++; return new Response('not found', { status: 404 }); }) as typeof fetch);
    expect(await client.getServerContextWindow()).toBeUndefined();
    expect(await client.getServerContextWindow()).toBeUndefined();
    expect(calls).toBe(2);
  });

  it('in router mode, a transient error on ?model= is retried rather than cached as the bare 0', async () => {
    let modelCalls = 0;
    vi.stubGlobal('fetch', (async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes('?model=')) {
        modelCalls++;
        return modelCalls === 1
          ? new Response('busy', { status: 503 })
          : new Response(JSON.stringify({ default_generation_settings: { n_ctx: 32768 } }), { status: 200 });
      }
      return new Response(JSON.stringify({ default_generation_settings: { n_ctx: 0 } }), { status: 200 });
    }) as typeof fetch);

    expect(await client.getServerContextWindow('m')).toBeUndefined();
    expect(await client.getServerContextWindow('m')).toBe(32768);
  });

  it('falls back to the bare /props when ?model= answers with something that is not JSON', async () => {
    const urls: string[] = [];
    vi.stubGlobal('fetch', (async (input: string | URL | Request) => {
      const url = String(input);
      urls.push(url);
      if (url.includes('?model=')) return new Response('<html>proxy</html>', { status: 200 });
      return new Response(JSON.stringify({ default_generation_settings: { n_ctx: 65536 } }), { status: 200 });
    }) as typeof fetch);

    expect(await client.getServerContextWindow('m')).toBe(65536);
    expect(urls).toEqual([`${BASE_URL}/props?model=m`, `${BASE_URL}/props`]);
  });

  it('stops waiting on /props when the caller aborts', async () => {
    const urls: string[] = [];
    vi.stubGlobal('fetch', ((input: string | URL | Request, init?: RequestInit) => {
      urls.push(String(input));
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
      });
    }) as typeof fetch);
    const controller = new AbortController();

    const pending = client.getServerContextWindow('m', controller.signal);
    controller.abort();

    expect(await pending).toBeUndefined();
    expect(urls).toEqual([`${BASE_URL}/props?model=m`]); // did not go on to the bare /props
  });

  it('does not cache a network failure, so the next call retries', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.stubGlobal('fetch', (async () => { throw new Error('ECONNREFUSED'); }) as typeof fetch);
    expect(await client.getServerContextWindow()).toBeUndefined();
    expect(warn).toHaveBeenCalledOnce();

    vi.stubGlobal('fetch', (async () =>
      new Response(JSON.stringify({ n_ctx: 16384 }), { status: 200 })) as typeof fetch);
    expect(await client.getServerContextWindow()).toBe(16384); // top-level n_ctx fallback
    warn.mockRestore();
  });

  it('discovery: a single-model server\'s n_ctx applies to every listed model', async () => {
    const urls: string[] = [];
    vi.stubGlobal('fetch', (async (input: string | URL | Request) => {
      urls.push(String(input));
      return new Response(JSON.stringify({ default_generation_settings: { n_ctx: 131072 } }), { status: 200 });
    }) as typeof fetch);

    const windows = await client.getDiscoveryContextWindows([{ id: 'only-model' }]);

    expect([...windows]).toEqual([['only-model', 131072]]);
    expect(urls).toEqual([`${BASE_URL}/props`]);
  });

  it('discovery: in router mode only loaded models are asked about', async () => {
    const urls: string[] = [];
    vi.stubGlobal('fetch', (async (input: string | URL | Request) => {
      const url = String(input);
      urls.push(url);
      if (url === `${BASE_URL}/props?model=loaded-a`) {
        return new Response(JSON.stringify({ default_generation_settings: { n_ctx: 32768 } }), { status: 200 });
      }
      return new Response(JSON.stringify({ default_generation_settings: { n_ctx: 0 } }), { status: 200 });
    }) as typeof fetch);

    const windows = await client.getDiscoveryContextWindows([
      { id: 'loaded-a', status: 'loaded' },
      { id: 'cold-b', status: 'unloaded' },
      { id: 'no-status-c' },
    ]);

    expect([...windows]).toEqual([['loaded-a', 32768]]);
    expect(urls.some((u) => u.includes('cold-b') || u.includes('no-status-c'))).toBe(false);
  });

  it('normalizes base URLs', () => {
    expect(client.getBaseUrl()).toBe(BASE_URL);
    client.setBaseUrl('bare-host:8081');
    expect(client.getBaseUrl()).toBe('http://bare-host:8081');
  });
});

describe('end-of-reply edit check (verifyEdits)', () => {
  const CHAPTER = 'chapters/01-start/draft.md';

  beforeEach(async () => {
    await mkdir(path.join(booksDir, 'my-book', 'chapters/01-start'), { recursive: true });

    await writeFile(path.join(booksDir, 'my-book', CHAPTER), '"Not yet," I said.\n', 'utf-8');
  });

  const text = (t: string) => () => rawStreamResponse([sseBody([contentDelta(t), finishChunk({ prompt: 10, completion: 5 })])]);
  const editCall = () => {
    const args = JSON.stringify({ file_path: CHAPTER, old_string: '"Not yet," I said.', new_string: '"Not yet," I whispered.' });
    return rawStreamResponse([sseBody([toolCallDelta(0, 'Edit', args), finishChunk()])]);
  };

  const failingEdit = (oldString: string) => () => {
    const args = JSON.stringify({ file_path: CHAPTER, old_string: oldString, new_string: 'New.' });
    return rawStreamResponse([sseBody([toolCallDelta(0, 'Edit', args), finishChunk()])]);
  };
  const shownText = () => events.filter((e) => e.type === 'textDelta').map((e) => (e as { text: string }).text).join('');

  it('sends the agent back when a tool call came out as text, and the edit lands; the reply ends with its change record', async () => {
    stubFetch([
      text('Applying now...<tool_call|>The section is now fully integrated.'),
      editCall,
      text('The missing edit is in now.'),
    ]);

    await send({ verifyEdits: true });

    expect(await readFile(path.join(booksDir, 'my-book', CHAPTER), 'utf-8')).toBe('"Not yet," I whispered.\n');
    // The check went to the model as the latest message, not to the author.
    const second = chatBody(1).messages as Json[];
    expect(String(second.at(-1)?.content)).toContain('tool call written out as text');
    const shown = shownText();
    expect(shown).not.toContain('<tool_call|>');
    expect(shown).toContain(`${CHANGE_RECORD_HEADING} (recorded by Novel Engine)`);
    expect(shown).toContain('- `chapters/01-start/draft.md`: ""Not yet," I said." → ""Not yet," I whispered."');
    expect(events.at(-1)).toMatchObject({ type: 'done', filesTouched: { [CHAPTER]: 1 } });
  });

  it('never turns words into edits: "applying the overhaul now" with no edit is just a reply', async () => {
    stubFetch([text("Here is the plan for Chapter 2. Applying the structural overhaul now…")]);
    await send({ verifyEdits: true });
    expect(fetchCalls.filter((c) => c.url.endsWith('/v1/chat/completions'))).toHaveLength(1);
    expect(shownText()).not.toContain(CHANGE_RECORD_HEADING);
  });

  it('retries a failed edit, then records what still did not land; the same confirmation shows once', async () => {
    const confirm = 'All the changes are in the chapter now.';
    stubFetch([failingEdit('Missing A.'), text('Trying.'), failingEdit('Missing B.'), text(confirm), text(confirm)]);
    await send({ verifyEdits: true });
    const firstCheck = (chatBody(2).messages as Json[]).at(-1);
    expect(String(firstCheck?.content)).toContain('replacing "Missing A."');
    const shown = shownText();
    expect(shown.split(confirm)).toHaveLength(2);
    expect(shown).toContain('- No file was changed.');
    expect(shown).toContain('**Not made** — `chapters/01-start/draft.md`: replacing "Missing A."');
    expect(shown).toContain('**Not made** — `chapters/01-start/draft.md`: replacing "Missing B."');
  });

  it('stops a model that keeps making the same failing call instead of letting it spin', async () => {
    const stuck = () => {
      const args = JSON.stringify({ file_path: CHAPTER, old_string: 'Text that is not there.', new_string: 'New.' });
      return rawStreamResponse([sseBody([toolCallDelta(0, 'Edit', args), finishChunk()])]);
    };
    stubFetch(Array.from({ length: 10 }, () => stuck));
    await send({ verifyEdits: true });
    // Two real attempts, two refused, and the fifth ends the reply.
    expect(fetchCalls.filter((c) => c.url.endsWith('/v1/chat/completions'))).toHaveLength(5);
    const refused = (chatBody(3).messages as Json[]).at(-1);
    expect(String(refused?.content)).toContain('Not run: this exact Edit call');
    expect(events.at(-1)).toMatchObject({ type: 'done', isMaxTurns: false });
  });

  it('adds no request when the reply is only discussion', async () => {
    stubFetch([text('Here are two ideas. Which do you prefer?')]);
    await send({ verifyEdits: true });
    expect(fetchCalls.filter((c) => c.url.endsWith('/v1/chat/completions'))).toHaveLength(1);
  });

  it('moves thinking that spilled into the reply text back to the thinking section', async () => {
    stubFetch([() => rawStreamResponse([sseBody([contentDelta("Let's polish.<|chan"), contentDelta('nel>thought\nPlanning it.<channel|>Done.'), finishChunk({ prompt: 5, completion: 5 })])])]);
    await send();
    expect(shownText()).toBe("Let's polish.Done.");
    const thinking = events.filter((e) => e.type === 'thinkingDelta').map((e) => (e as { text: string }).text).join('');
    expect(thinking).toContain('Planning it.');
  });

  it('sends the agent back once when the reply would end with a task it started still in progress', async () => {
    const tasks = [{ id: 't1', conversationId: 'c', position: 1, text: 'Trim the ending', status: 'open' as 'open' | 'in-progress', createdBy: 'agent' as const, note: null, evidence: [], archived: false, createdAt: '', updatedAt: '' }];
    const host = { list: () => tasks, add: () => [], update: (_n: number, edit: { status?: 'open' | 'in-progress' }) => { if (edit.status) tasks[0].status = edit.status; return null; }, startNewList: () => undefined };
    stubFetch([
      () => rawStreamResponse([sseBody([toolCallDelta(0, 'TaskUpdate', JSON.stringify({ task: 1, status: 'in-progress' })), finishChunk()])]),
      text('The polish is complete.'),
      text('The list is up to date.'),
    ]);
    await send({ verifyEdits: true, taskHost: host as never });
    expect(String((chatBody(2).messages as Json[]).at(-1)?.content)).toContain('entry 1 ("Trim the ending") is still marked in progress');
    expect(fetchCalls.filter((c) => c.url.endsWith('/v1/chat/completions'))).toHaveLength(3);
  });

  it('leaves an entry an earlier reply left in progress alone (the author may have asked for something else)', async () => {
    const tasks = [{ id: 't1', conversationId: 'c', position: 1, text: 'Trim the ending', status: 'in-progress' as const, createdBy: 'agent' as const, note: null, evidence: [], archived: false, createdAt: '', updatedAt: '' }];
    stubFetch([text('Here is what I think of the title.')]);
    await send({ verifyEdits: true, taskHost: { list: () => tasks, add: () => [], update: () => null, startNewList: () => undefined } });
    expect(fetchCalls.filter((c) => c.url.endsWith('/v1/chat/completions'))).toHaveLength(1);
  });

  it('asks once for an answer when a reply comes back empty', async () => {
    stubFetch([text(''), text('Here is the plan.')]);
    await send({ verifyEdits: true });
    expect(String((chatBody(1).messages as Json[]).at(-1)?.content)).toContain('your reply came through empty');
    expect(shownText()).toContain('Here is the plan.');
  });

  it('cuts off a request that falls into a loop, runs none of it, and ends the reply saying so', async () => {
    const looping = JSON.stringify({ file_path: CHAPTER, old_string: 'Okay, Hana.', new_string: 'Okay, Hana. La' }).slice(0, -2)
      + ' la la la...'.repeat(400);
    const chunks = Array.from({ length: 20 }, (_, i) => toolCallDelta(0, i === 0 ? 'Edit' : undefined, looping.slice(i * 250, (i + 1) * 250)));
    stubFetch([() => rawStreamResponse([sseBody([...chunks, finishChunk()])]), text('never asked')]);
    await send({ verifyEdits: true });
    expect(fetchCalls.filter((c) => c.url.endsWith('/v1/chat/completions'))).toHaveLength(1);
    expect(shownText()).toContain('The model got stuck repeating itself, so the app stopped this reply.');
    expect(events.some((e) => e.type === 'toolUse')).toBe(false);
    expect(await readFile(path.join(booksDir, 'my-book', CHAPTER), 'utf-8')).toBe('"Not yet," I said.\n');
    expect(events.at(-1)?.type).toBe('done');
  });

  it('after work, asks it to go on from where it is, not to start over', async () => {
    stubFetch([
      () => rawStreamResponse([sseBody([toolCallDelta(0, 'Read', JSON.stringify({ file_path: CHAPTER })), finishChunk()])]),
      text(''),
      text('I tightened the ending.'),
    ]);
    await send({ verifyEdits: true });
    const nudge = String((chatBody(2).messages as Json[]).at(-1)?.content);
    expect(nudge).toContain('Go on from where you are');
    expect(nudge).toContain("don't redo it or start over");
    expect(nudge).not.toContain('put the steps on the task list and start');
  });

  it('says so when the agent writes its own change list', async () => {
    stubFetch([text('All done!\n\n**Changes made in this reply** (recorded by Novel Engine)\n- ch1: polished')]);
    await send({ verifyEdits: true });
    expect(shownText()).toContain('written by the agent itself, not recorded by the app. No file was changed in this reply.');
  });

  it("sends earlier replies' edits as tool calls, and offers the task tools only with a task list", async () => {
    stubFetch([text('Chapter 2 next.'), text('ok')]);
    await send({
      messages: [
        { role: 'user', content: 'Polish chapter 1.' },
        { role: 'assistant', content: 'Tightened.', toolCalls: [{ name: 'Edit', arguments: { file_path: CHAPTER, old_string: 'a', new_string: 'b' }, result: 'Successfully edited' }] },
        { role: 'user', content: 'Now chapter 2.' },
      ],
      taskHost: { list: () => [], add: () => [], update: () => null, startNewList: () => undefined },
    });
    const messages = chatBody(0).messages as Json[];
    expect(messages.map((m) => m.role)).toEqual(['system', 'user', 'assistant', 'tool', 'assistant', 'user']);
    const call = (messages[2].tool_calls as Json[])[0] as { function: { name: string; arguments: string }; id: string };
    expect(call.function.name).toBe('Edit');
    expect(JSON.parse(call.function.arguments)).toEqual({ file_path: CHAPTER, old_string: 'a', new_string: 'b' });
    expect(messages[3]).toMatchObject({ role: 'tool', tool_call_id: call.id, content: 'Successfully edited' });
    expect(messages[4]).toMatchObject({ role: 'assistant', content: 'Tightened.' });
    const offered = (chatBody(0).tools as { function: { name: string } }[]).map((t) => t.function.name);
    expect(offered).toContain('TaskUpdate');

    await send();
    const plain = (chatBody(1).tools as { function: { name: string } }[]).map((t) => t.function.name);
    expect(plain).not.toContain('TaskUpdate');
  });

  it("sends an earlier reply with a transcript as it happened, instead of rebuilding it from the record", async () => {
    stubFetch([text('ok')]);
    await send({
      messages: [
        { role: 'user', content: 'Polish chapter 1.' },
        {
          role: 'assistant',
          content: 'Tightened.\n\n---\n\n**Changes made in this reply** (recorded by Novel Engine)\n- `x`: "a" → "b" (1 → 1 words)',
          transcript: [
            { role: 'assistant', content: 'Tightening.', toolCalls: [{ id: 'call_7', name: 'Edit', arguments: { file_path: CHAPTER, old_string: 'a', new_string: 'b' } }] },
            { role: 'tool', toolCallId: 'call_7', name: 'Edit', content: `Successfully edited ${CHAPTER}` },
            { role: 'assistant', content: 'Tightened.' },
          ],
        },
        { role: 'user', content: 'Now chapter 2.' },
      ],
    });
    const messages = chatBody(0).messages as Json[];
    expect(messages.slice(1)).toEqual([
      { role: 'user', content: 'Polish chapter 1.' },
      { role: 'assistant', content: 'Tightening.', tool_calls: [{ id: 'call_7', type: 'function', function: { name: 'Edit', arguments: JSON.stringify({ file_path: CHAPTER, old_string: 'a', new_string: 'b' }) } }] },
      { role: 'tool', tool_call_id: 'call_7', content: `Successfully edited ${CHAPTER}` },
      { role: 'assistant', content: 'Tightened.' },
      { role: 'user', content: 'Now chapter 2.' },
    ]);
  });

  it('is off unless asked for (pipeline steps, summaries, titles), and so is the record', async () => {
    stubFetch([failingEdit('Missing A.'), text('Applying now...<tool_call|>')]);
    await send();
    expect(fetchCalls.filter((c) => c.url.endsWith('/v1/chat/completions'))).toHaveLength(2);
    expect(shownText()).not.toContain(CHANGE_RECORD_HEADING);
  });
});
