import * as path from 'path';
import { nanoid } from 'nanoid';

import type { IModelProvider, IDatabaseService } from '@domain/interfaces';
import type { MessageRole, StreamEvent, ProviderCapability, ProviderId } from '@domain/types';
import { CHARS_PER_TOKEN, MAX_CALL_CONTEXT_TOKENS, LLAMA_SERVER_PROVIDER_ID } from '@domain/constants';
import { StreamSessionTracker } from '../claude-cli/StreamSessionTracker';
import { ToolExecutor } from '../ollama-cli/ToolExecutor';
import type { ToolResult } from '../ollama-cli/ToolExecutor';
import { EditCheck } from '../ollama-cli/EditCheck';
import { stripLeakedToolCallMarkers } from '@domain/fileChangeClaims';
import { leakedThinkingSplitter } from '@domain/leakedThinking';
import { RepeatGuard, STUCK_NOTE, isStuckRepeating, repeatedCallMessage } from '../ollama-cli/repeatGuard';
import { compactToolHistory } from '../ollama-cli/contextCompactor';
import { OLLAMA_TOOLS, WRITE_TOOLS, type OllamaToolDefinition } from '../ollama-cli/tools';
import type { OllamaToolCall } from '../ollama-cli/tools';
import { Agent as UndiciAgent } from 'undici';
import { separateTextAcrossTools } from '../ollama-cli/textAcrossTools';
import { formatChangeRecord, ownChangeListNote, writesOwnChangeList, type PastToolCall } from '@domain/changeRecord';
import type { ChatTaskHost } from '@domain/chatTasks';
import { transcriptFromServer, transcriptToServer, type TranscriptEntry } from '@domain/transcript';

/**
 * Custom undici dispatcher with no body timeout.
 *
 * It is passed to the runtime's built-in fetch, so the `undici` package must
 * stay on the major version that Node/Electron bundle (7.x for Electron 45):
 * undici 8 dispatchers fail there with "invalid onRequestStart method".
 * See undiciDispatcherCompat.test.ts.
 *
 * llama-server inference on large models with long contexts can easily
 * exceed Node.js's default 300-second body timeout. Disabling it lets
 * the model take as long as it needs.
 */
const llamaDispatcher = new UndiciAgent({
  bodyTimeout: 0,
  headersTimeout: 0,
});

const NOT_REACHABLE_MESSAGE =
  'llama-server not reachable. Check the endpoint in Settings \u2192 Providers.';

const REQUEST_FAILED_MESSAGE =
  'llama-server request failed \u2014 the prompt may exceed the model\u2019s context window. ' +
  'Try reducing the manuscript size or increasing n_ctx.';

const TIMEOUT_MESSAGE =
  'llama-server timed out while processing the prompt. The model may still be loading ' +
  'or the context may be too large. Check that llama-server is running and responsive.';

const DROPPED_MESSAGE =
  'llama-server closed the connection partway through the reply. The server may have restarted, ' +
  'crashed, or run out of GPU memory. Anything finished before this point is kept; ' +
  'use Try again on your message to continue.';

/** How many times to ask again after llama-server drops a connection. */
const DROP_RETRIES = 2;

/** Wait before the first retry (doubles for the second). */
const DROP_RETRY_DELAY_MS = 3_000;

/**
 * Whether an error means the connection to llama-server broke (as opposed to
 * a bad request or an abort). Node's fetch reports a socket closed mid-body as
 * `TypeError: terminated`.
 */
export function isDroppedConnection(err: unknown): boolean {
  if (!(err instanceof Error) || err.name === 'AbortError') return false;
  const message = err.message;
  const code = (err as { cause?: { code?: string } }).cause?.code;
  if (message === 'terminated') return true;
  if (code && ['UND_ERR_SOCKET', 'UND_ERR_CLOSED', 'ECONNRESET', 'EPIPE', 'ECONNREFUSED'].includes(code)) return true;
  if (/other side closed|socket hang up|ECONNRESET|EPIPE/.test(message)) return true;
  return /^llama-server API error (502|503|504)\b/.test(message);
}

/** Resolve after `ms`, or reject with an AbortError if `signal` aborts first. */
function abortableDelay(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const onAbort = (): void => {
      clearTimeout(timer);
      const e = new Error('Aborted');
      e.name = 'AbortError';
      reject(e);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort', onAbort, { once: true });
  });
}

/** Reasoning effort levels, least thinking first, as chat templates name them. */
const EFFORT_LEVELS = ['off', 'low', 'medium', 'high', 'xhigh'] as const;
export type ReasoningEffort = typeof EFFORT_LEVELS[number];

/**
 * How a model's chat template takes the thinking setting. `budget` is the
 * usual case (`enable_thinking` + `thinking_budget_tokens`, Qwen, Gemma).
 * `effort` is a template that reads only `reasoning_effort` (Muse Glimmer),
 * with the levels it accepts: it ignores a token budget and can't be switched
 * off, and an unknown level is a template error.
 */
export type ThinkingStyle = { kind: 'budget' } | { kind: 'effort'; efforts: readonly ReasoningEffort[] };

/** Read the thinking style from a chat template's source. */
export function thinkingStyleOf(chatTemplate: string | undefined): ThinkingStyle {
  if (!chatTemplate || !chatTemplate.includes('reasoning_effort') || chatTemplate.includes('enable_thinking')) {
    return { kind: 'budget' };
  }
  const efforts = EFFORT_LEVELS.filter((level) => new RegExp(`['"]${level}['"]`).test(chatTemplate));
  return efforts.length > 0 ? { kind: 'effort', efforts } : { kind: 'budget' };
}

/**
 * The effort level a budget stands for (0 = off). Measured on Glimmer 1.5:
 * medium thinks ~2k tokens, high 11–16k, xhigh 14–20k. With `accepted`, the
 * nearest accepted level at or below it (or the lowest one above it).
 */
export function reasoningEffortFor(thinkingBudget: number, accepted: readonly ReasoningEffort[] = EFFORT_LEVELS): ReasoningEffort {
  const wanted: ReasoningEffort = thinkingBudget <= 0 ? 'off'
    : thinkingBudget < 1500 ? 'low'
    : thinkingBudget < 8000 ? 'medium'
    : thinkingBudget < 20000 ? 'high'
    : 'xhigh';
  const at = EFFORT_LEVELS.indexOf(wanted);
  for (let i = at; i >= 0; i--) if (accepted.includes(EFFORT_LEVELS[i])) return EFFORT_LEVELS[i];
  for (let i = at + 1; i < EFFORT_LEVELS.length; i++) if (accepted.includes(EFFORT_LEVELS[i])) return EFFORT_LEVELS[i];
  return wanted;
}

/**
 * The writer's thinking setting, in llama-server's terms. 0 turns thinking
 * off (`enable_thinking: false`, which reasoning models' chat templates read);
 * a positive budget caps it (`thinking_budget_tokens`); no value leaves the
 * server's own setting. A template that takes an effort level instead gets
 * `reasoning_effort` for the budget and nothing else. Servers and templates
 * that don't know a field ignore it.
 */
export function thinkingRequestFields(thinkingBudget: number | undefined, style: ThinkingStyle = { kind: 'budget' }): Record<string, unknown> {
  if (thinkingBudget === undefined) return {};
  if (style.kind === 'effort') {
    return { chat_template_kwargs: { reasoning_effort: reasoningEffortFor(thinkingBudget, style.efforts) } };
  }
  if (thinkingBudget <= 0) return { chat_template_kwargs: { enable_thinking: false } };
  return { thinking_budget_tokens: Math.round(thinkingBudget) };
}

/**
 * llama-server counts reasoning against `max_tokens`, so a call that may think
 * gets its thinking budget on top of the answer's output cap. Without this a
 * budget larger than the cap (Verity's 10,000 against 8,192) or a model that
 * overruns its budget ends the call before the answer is written.
 */
export function maxTokensWithThinking(maxTokens: number, thinkingBudget: number | undefined): number {
  return thinkingBudget !== undefined && thinkingBudget > 0 ? maxTokens + Math.round(thinkingBudget) : maxTokens;
}

/** How long (ms) to wait for /props when reading a model's chat template (a router may be loading it). */
const THINKING_STYLE_TIMEOUT_MS = 180_000;

/** How long (ms) to wait with no stream data before warning the user. */
const INACTIVITY_WARNING_MS = 90_000;

/** Default llama-server base URL. */
const DEFAULT_BASE_URL = 'http://127.0.0.1:8080';

/** Maximum tool-use turns before forcing completion. */
const DEFAULT_MAX_TURNS = 30;

/**
 * llama-server provider — uses the OpenAI-compatible HTTP API
 * (`/v1/chat/completions`) with SSE streaming and function-calling tool use.
 *
 * Sends a POST to `/v1/chat/completions` with `stream: true` and `tools: [...]`,
 * then parses the SSE response. When the model returns tool calls, the provider
 * executes them via ToolExecutor and sends the results back in a multi-turn loop.
 *
 * For reasoning models (QwQ, DeepSeek-R1, etc.) that emit `<think>...</think>`
 * tags in their content, the provider automatically parses these into proper
 * thinking block events.
 *
 * Capabilities: text-completion + streaming + tool-use.
 */
export class LlamaServerClient implements IModelProvider {
  readonly providerId: ProviderId = LLAMA_SERVER_PROVIDER_ID;

  readonly capabilities: ProviderCapability[] = [
    'text-completion',
    'streaming',
    'tool-use',
  ];

  private _available: boolean | null = null;
  private activeStreams: Map<string, AbortController> = new Map();
  private streamBookMap: Map<string, string> = new Map();
  private baseUrl: string;
  /**
   * Per-slot n_ctx reported by llama-server's /props, keyed by model id
   * ('' = the server default). Only real (positive) values are cached.
   */
  private serverContextWindows: Map<string, number> = new Map();
  /** Thinking style read from each model's chat template (/props), keyed by model id. */
  private thinkingStyles: Map<string, ThinkingStyle> = new Map();

  constructor(
    private booksDir: string,
    private db: IDatabaseService,
    configBaseUrl?: string,
  ) {
    if (configBaseUrl) {
      this.baseUrl = configBaseUrl.startsWith('http') ? configBaseUrl : `http://${configBaseUrl}`;
    } else {
      this.baseUrl = DEFAULT_BASE_URL;
    }
  }

  getBaseUrl(): string {
    return this.baseUrl;
  }

  setBaseUrl(url: string): void {
    this.baseUrl = url.startsWith('http') ? url : `http://${url}`;
    this._available = null;
    this.serverContextWindows.clear();
    this.thinkingStyles.clear();
  }

  async isAvailable(): Promise<boolean> {
    if (this._available !== null) return this._available;
    try {
      // llama-server health check — try /health first, fall back to /v1/models
      let ok = false;
      try {
        const resp = await fetch(`${this.baseUrl}/health`, {
          method: 'GET',
          signal: AbortSignal.timeout(5_000),
        });
        ok = resp.ok;
      } catch {
        const resp = await fetch(`${this.baseUrl}/v1/models`, {
          method: 'GET',
          signal: AbortSignal.timeout(5_000),
        });
        ok = resp.ok;
      }
      this._available = ok;
      return ok;
    } catch {
      this._available = false;
      return false;
    }
  }

  /**
   * Read the per-slot context size (n_ctx) from llama-server's /props endpoint.
   *
   * In router mode (several models behind one server) the bare /props reports
   * n_ctx 0, so pass the model id to get that model's own props
   * (`/props?model=<id>`). If that request fails or reports nothing, the bare
   * /props is tried instead. With `--parallel N`, the value is already per slot.
   *
   * Returns undefined when the server is unreachable or does not report it.
   * Only a reported value is cached (per model, until the base URL changes);
   * anything else is asked again on the next call.
   */
  async getServerContextWindow(model?: string, signal?: AbortSignal): Promise<number | undefined> {
    const key = model ?? '';
    const cached = this.serverContextWindows.get(key);
    if (cached !== undefined) return cached;
    const urls = model
      ? [`${this.baseUrl}/props?model=${encodeURIComponent(model)}`, `${this.baseUrl}/props`]
      : [`${this.baseUrl}/props`];
    const timeout = AbortSignal.timeout(5_000);
    let lastError: unknown;
    for (const url of urls) {
      try {
        const resp = await fetch(url, {
          method: 'GET',
          signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        });
        if (!resp.ok) continue;
        const data = await resp.json() as {
          n_ctx?: unknown;
          default_generation_settings?: { n_ctx?: unknown };
        };
        const n = data.default_generation_settings?.n_ctx ?? data.n_ctx;
        if (typeof n === 'number' && n > 0) {
          this.serverContextWindows.set(key, n);
          return n;
        }
      } catch (err) {
        lastError = err;
        if (signal?.aborted) break;
      }
    }
    if (lastError !== undefined) {
      console.warn(
        `[LlamaServerClient] Could not read n_ctx from ${this.baseUrl}/props${model ? ` for ${model}` : ''}:`,
        lastError instanceof Error ? lastError.message : lastError,
      );
    }
    return undefined;
  }

  /**
   * How the model's chat template takes the thinking setting, from its
   * /props (`/props?model=<id>` in router mode, then the bare /props).
   * Asked before a call's first request, so in router mode it may wait for the
   * model to load (which the request would do anyway). Anything unreadable
   * counts as the usual budget style and is asked again next time; a read
   * template is cached per model until the base URL changes.
   */
  async getThinkingStyle(model: string, signal?: AbortSignal): Promise<ThinkingStyle> {
    const cached = this.thinkingStyles.get(model);
    if (cached) return cached;
    const timeout = AbortSignal.timeout(THINKING_STYLE_TIMEOUT_MS);
    for (const url of [`${this.baseUrl}/props?model=${encodeURIComponent(model)}`, `${this.baseUrl}/props`]) {
      try {
        const resp = await fetch(url, { method: 'GET', signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
        if (!resp.ok) continue;
        const data = await resp.json() as { chat_template?: unknown };
        if (typeof data.chat_template === 'string' && data.chat_template.length > 0) {
          const style = thinkingStyleOf(data.chat_template);
          this.thinkingStyles.set(model, style);
          return style;
        }
      } catch {
        if (signal?.aborted) break;
      }
    }
    return { kind: 'budget' };
  }

  /**
   * Context windows for the models listed by `/v1/models`, for model discovery.
   *
   * A single-model server reports its n_ctx on the bare /props, which then
   * applies to every listed model. A router reports 0 there; only models whose
   * status is "loaded" are then asked individually, because asking about an
   * unloaded model can make the router load it.
   */
  async getDiscoveryContextWindows(
    entries: ReadonlyArray<{ id: string; status?: string }>,
  ): Promise<Map<string, number>> {
    const windows = new Map<string, number>();
    const serverDefault = await this.getServerContextWindow();
    if (serverDefault !== undefined) {
      for (const entry of entries) windows.set(entry.id, serverDefault);
      return windows;
    }
    await Promise.all(entries
      .filter((entry) => entry.status === 'loaded')
      .map(async (entry) => {
        const n = await this.getServerContextWindow(entry.id);
        if (n !== undefined) windows.set(entry.id, n);
      }));
    return windows;
  }

  invalidateAvailabilityCache(): void {
    this._available = null;
  }

  hasActiveProcesses(): boolean {
    return this.activeStreams.size > 0;
  }

  hasActiveProcessesForBook(bookSlug: string): boolean {
    for (const slug of this.streamBookMap.values()) {
      if (slug === bookSlug) return true;
    }
    return false;
  }

  abortStream(conversationId: string): void {
    const controller = this.activeStreams.get(conversationId);
    if (!controller) return;
    controller.abort();
    this.activeStreams.delete(conversationId);
    this.streamBookMap.delete(conversationId);
  }

  async sendMessage(params: {
    model: string;
    systemPrompt: string;
    messages: { role: MessageRole; content: string; toolCalls?: PastToolCall[]; transcript?: TranscriptEntry[] }[];
    maxTokens: number;
    thinkingBudget?: number;
    maxTurns?: number;
    bookSlug?: string;
    workingDir?: string;
    sessionId?: string;
    conversationId?: string;
    /** Check at the end that the edits the reply meant to make were saved (main chat turns). */
    verifyEdits?: boolean;
    /** The chat's task list for the agent's task tools (the author's own turns, local-model providers). */
    taskHost?: ChatTaskHost;
    /** The author asked for a full rewrite: an existing chapter may be written back whole. */
    allowChapterRewrite?: boolean;
    /** A text-only call (no file tools offered): the model has everything it needs in the message. Local-model providers. */
    noTools?: boolean;
    /** Chapters change by Edit only — no whole-chapter Write (the fix-up pass). Local-model providers. */
    editOnly?: boolean;
    onEvent: (event: StreamEvent) => void;
  }): Promise<void> {
    const { model, systemPrompt, messages, bookSlug } = params;
    const maxTurns = params.maxTurns ?? DEFAULT_MAX_TURNS;
    const sessionId = params.sessionId || nanoid();
    const conversationId = params.conversationId ?? '';

    const tracker = new StreamSessionTracker(sessionId);
    let doneEmitted = false;
    let persistErrorLogged = false;

    // Batched event persistence (same pattern as OllamaCodeClient)
    const BATCH_FLUSH_INTERVAL_MS = 100;
    const BATCH_MAX_SIZE = 20;
    const CRITICAL_EVENT_TYPES = new Set(['done', 'error', 'callStart', 'filesChanged']);

    type EventRecord = {
      sessionId: string;
      conversationId: string;
      sequenceNumber: number;
      eventType: string;
      payload: string;
      timestamp: string;
    };
    let eventBatch: EventRecord[] = [];
    let flushTimer: ReturnType<typeof setTimeout> | null = null;

    const flushBatch = () => {
      if (flushTimer) { clearTimeout(flushTimer); flushTimer = null; }
      if (eventBatch.length === 0) return;
      const toFlush = eventBatch;
      eventBatch = [];
      try {
        this.db.persistStreamEventBatch(toFlush);
      } catch (err) {
        if (!persistErrorLogged) {
          console.error(
            `[LlamaServerClient] Stream event batch persistence failed (conversationId=${conversationId}):`,
            err,
          );
          persistErrorLogged = true;
        }
      }
    };

    // Text resuming after a tool call starts a new paragraph instead of running on.
    const separateText = separateTextAcrossTools();
    const wrappedOnEvent = (event: StreamEvent) => {
      const streamEvent = separateText(event);
      if (streamEvent.type === 'done') doneEmitted = true;

      eventBatch.push({
        sessionId,
        conversationId,
        sequenceNumber: tracker.nextSequence(),
        eventType: streamEvent.type,
        payload: JSON.stringify(streamEvent),
        timestamp: new Date().toISOString(),
      });

      if (CRITICAL_EVENT_TYPES.has(streamEvent.type) || eventBatch.length >= BATCH_MAX_SIZE) {
        flushBatch();
      } else if (!flushTimer) {
        flushTimer = setTimeout(flushBatch, BATCH_FLUSH_INTERVAL_MS);
      }

      params.onEvent(streamEvent);
    };

    // Build OpenAI-format messages
    const apiMessages: OpenAIMessage[] = this.buildChatMessages(systemPrompt, messages);
    // Where this reply starts: what's added after it is the reply's transcript.
    const replyStart = apiMessages.length;

    // Resolve working directory for tool execution
    const bookDir = bookSlug
      ? path.join(this.booksDir, bookSlug)
      : (params.workingDir ?? this.booksDir);
    const toolExecutor = new ToolExecutor(bookDir, [this.booksDir], params.taskHost, { allowChapterRewrite: params.allowChapterRewrite, editOnly: params.editOnly });
    const editCheck = params.verifyEdits ? new EditCheck(() => toolExecutor.record(), () => toolExecutor.openEntries()) : null;
    // The author's turns end with the reply's change record: what it changed in
    // the book and what didn't land. It is saved with the reply, so later turns
    // (and the author) can see what was already done.
    let recordEmitted = false;
    let emptyNudged = false;
    const emitChangeRecord = (): void => {
      if (!editCheck || recordEmitted) return;
      recordEmitted = true;
      toolExecutor.recordProgress();
      const record = formatChangeRecord(toolExecutor.record());
      if (writesOwnChangeList(totalText)) wrappedOnEvent({ type: 'textDelta', text: `\n\n${ownChangeListNote(record !== null)}` });
      if (record) wrappedOnEvent({ type: 'textDelta', text: `\n\n---\n\n${record}` });
    };
    // The reply as it happened (its messages, tool calls and results), saved
    // with it so later turns see the work as it was (see @domain/transcript).
    let transcriptEmitted = false;
    const emitTranscript = (): void => {
      if (transcriptEmitted || !conversationId) return;
      transcriptEmitted = true;
      const entries = transcriptFromServer(apiMessages.slice(replyStart));
      if (entries.length > 0) params.onEvent({ type: 'transcript', entries });
    };
    const repeatGuard = new RepeatGuard();
    let stopForRepeats = false;
    // Text written in answer to an edit check is held until that request ends,
    // so the same confirmation is not shown to the author more than once.
    let lastCheckText = '';

    const _totalChars = apiMessages.reduce((s, m) => {
      if (typeof m.content === 'string') return s + m.content.length;
      return s;
    }, 0);
    console.log(
      `[LlamaServerClient] Streaming: model=${model}, ` +
      `tools=${OLLAMA_TOOLS.length}, maxTurns=${maxTurns}, msgs=${apiMessages.length}, ` +
      `~${Math.ceil(_totalChars / 3.5).toLocaleString()} est tokens ` +
      `(${_totalChars.toLocaleString()} chars), conversationId=${conversationId}`,
    );

    const controller = new AbortController();
    if (conversationId) {
      this.activeStreams.set(conversationId, controller);
      if (bookSlug) this.streamBookMap.set(conversationId, bookSlug);
    }

    let totalThinkingText = '';
    let totalText = '';
    let totalInputTokens = 0;
    let totalOutputTokens = 0;

    // The server's real per-slot context window (from /props), capped at the
    // global ceiling; MAX_CALL_CONTEXT_TOKENS when the server does not report
    // it, which preserves the previous behavior. Looked up at the first context
    // check (turn 2) rather than up front: by then the first request has loaded
    // the model, which matters in router mode, where /props?model= for an
    // unloaded model would wait for the load.
    let contextWindow: number | undefined;

    let exitReason: 'natural' | 'context-ceiling' | 'max-turns' = 'max-turns';

    try {
      for (let turn = 0; turn < maxTurns; turn++) {
        // ── Context size guard ──────────────────────────────────────
        // Compact old tool results if we're approaching the ceiling (>= 80%)
        // before checking the hard limit. Only break if compaction fails.
        let estimatedTokens = this.estimateMessageTokens(apiMessages);
        if (turn > 0 && contextWindow === undefined) {
          const serverWindow = await this.getServerContextWindow(model, controller.signal);
          contextWindow = Math.min(serverWindow ?? MAX_CALL_CONTEXT_TOKENS, MAX_CALL_CONTEXT_TOKENS);
        }
        const budget = contextWindow ?? MAX_CALL_CONTEXT_TOKENS;
        // Hard ceiling: never exceed 98% of the context window to avoid
        // silent truncation by the model.
        const contextCeiling = Math.floor(budget * 0.98);
        const compactionThreshold = Math.floor(budget * 0.80);
        if (turn > 0 && estimatedTokens >= compactionThreshold) {
          const compacted = compactToolHistory(apiMessages, contextCeiling);
          if (compacted) {
            estimatedTokens = this.estimateMessageTokens(apiMessages);
            console.log(
              `[LlamaServerClient] Context compacted at turn ${turn + 1}: ` +
              `now ~${estimatedTokens.toLocaleString()} tokens ` +
              `(ceiling=${contextCeiling.toLocaleString()})`,
            );
          }

          if (estimatedTokens > contextCeiling) {
            exitReason = 'context-ceiling';
            console.warn(
              `[LlamaServerClient] Context ceiling reached after compaction: ~${estimatedTokens.toLocaleString()} tokens ` +
              `(ceiling=${contextCeiling.toLocaleString()}) at turn ${turn + 1}. Breaking agent loop.`,
            );
            wrappedOnEvent({
              type: 'status',
              message: `Context limit approaching (~${Math.round(estimatedTokens / 1000)}K tokens). Finishing current work.`,
            });
            break;
          }
        }

        console.log(`[LlamaServerClient] Turn ${turn + 1}/${maxTurns} starting (est. ~${estimatedTokens.toLocaleString()} tokens)...`);

        const heldText: string[] = [];
        const requestOnEvent = editCheck?.checking
          ? (event: StreamEvent): void => {
              if (event.type === 'textDelta') heldText.push(event.text);
              else wrappedOnEvent(event);
            }
          : wrappedOnEvent;
        const turnResult = await this.streamTurnWithRetry({
          tools: params.noTools ? [] : toolExecutor.toolDefinitions(),
          model,
          apiMessages,
          maxTokens: params.maxTokens,
          thinkingBudget: params.thinkingBudget,
          controller,
          tracker,
          wrappedOnEvent: requestOnEvent,
          turn: turn + 1,
        });

        totalThinkingText += turnResult.thinkingText;
        totalText += turnResult.contentText;
        editCheck?.noteText(turnResult.contentText);
        const answer = heldText.join('').trim();
        if (answer && answer !== lastCheckText) {
          wrappedOnEvent({ type: 'textDelta', text: `\n\n${answer}` });
          lastCheckText = answer;
        }
        totalInputTokens += turnResult.inputTokens;
        totalOutputTokens += turnResult.outputTokens;

        // Looping: what it was writing is no use, and asking again in the same
        // context tends to loop again. End the reply and say so.
        if (turnResult.stuck) {
          wrappedOnEvent({ type: 'textDelta', text: `\n\n${STUCK_NOTE}\n` });
          totalText += `\n\n${STUCK_NOTE}\n`;
          exitReason = 'natural';
          break;
        }

        console.log(
          `[LlamaServerClient] Turn ${turn + 1} done: ` +
          `thinking=${turnResult.thinkingText.length} chars, ` +
          `content=${turnResult.contentText.length} chars, ` +
          `toolCalls=${turnResult.toolCalls.length}, ` +
          `tokens=${turnResult.inputTokens}in/${turnResult.outputTokens}out`,
        );

        if (turnResult.toolCalls.length === 0) {
          // The model stopped without a word (it happens after a big read): ask once for the answer.
          if (editCheck && !emptyNudged && !turnResult.contentText.trim() && !totalText.trim()) {
            emptyNudged = true;
            console.warn(`[LlamaServerClient] Empty reply after turn ${turn + 1} — asking the model to answer`);
            wrappedOnEvent({ type: 'status', message: 'No answer came through — asking again…' });
            // Mid-work (tools already ran in this reply), "answer the author's message" reads
            // as "start over": say carry on instead.
            const worked = apiMessages.slice(replyStart).some((m) => m.role === 'tool');
            apiMessages.push({ role: 'user', content: worked ? EMPTY_AFTER_WORK_NUDGE : EMPTY_REPLY_NUDGE });
            continue;
          }
          // Before finishing, make sure what the reply meant to change was saved.
          const check = editCheck ? await editCheck.next() : null;
          if (check) {
            console.log(`[LlamaServerClient] Edit check after turn ${turn + 1}: sending the agent back to confirm its changes`);
            wrappedOnEvent({ type: 'status', message: 'Checking the changes were saved…' });
            apiMessages.push({ role: 'assistant', content: turnResult.contentText || '' });
            apiMessages.push({ role: 'user', content: check });
            continue;
          }
          // The reply's last words close its transcript.
          if (turnResult.contentText.trim()) apiMessages.push({ role: 'assistant', content: turnResult.contentText });
          exitReason = 'natural';
          console.log(
            `[LlamaServerClient] No tool calls \u2014 agent loop complete after ${turn + 1} turn(s)`,
          );
          break;
        }

        // Add the assistant's tool-call message to the conversation
        const assistantMsg: OpenAIMessage = {
          role: 'assistant',
          content: turnResult.contentText || null,
          tool_calls: turnResult.toolCalls.map(() => ({
            id: `call_${nanoid(8)}`,
            type: 'function' as const,
            function: {
              name: '',
              arguments: '',
            },
          })),
        };

        // Fill in the tool call details
        for (let i = 0; i < turnResult.toolCalls.length; i++) {
          const tc = turnResult.toolCalls[i];
          assistantMsg.tool_calls![i].function.name = tc.function.name;
          assistantMsg.tool_calls![i].function.arguments = JSON.stringify(tc.function.arguments);
        }

        apiMessages.push(assistantMsg);

        // Execute each tool call and add results
        for (let i = 0; i < turnResult.toolCalls.length; i++) {
          const toolCall = turnResult.toolCalls[i];
          const toolCallId = assistantMsg.tool_calls![i].id;
          const toolName = toolCall.function.name;
          const startTime = Date.now();

          const toolId = nanoid(8);
          const rawFilePath = toolCall.function.arguments.file_path
            ?? toolCall.function.arguments.path
            ?? toolCall.function.arguments.file
            ?? toolCall.function.arguments.query
            ?? toolCall.function.arguments.q;
          const eventFilePath = typeof rawFilePath === 'string'
            ? rawFilePath
            : typeof rawFilePath === 'object' && rawFilePath !== null
              ? (Object.values(rawFilePath as Record<string, unknown>).find(
                  (v) => typeof v === 'string',
                ) as string | undefined)
              : undefined;

          wrappedOnEvent({
            type: 'toolUse',
            tool: { toolName, toolId, filePath: eventFilePath, status: 'started' },
          });

          if (WRITE_TOOLS.has(toolName)) {
            wrappedOnEvent({ type: 'progressStage', stage: 'drafting' });
          } else {
            wrappedOnEvent({ type: 'progressStage', stage: 'reading' });
          }

          const verdict = repeatGuard.check(toolName, toolCall.function.arguments);
          if (verdict === 'stop') stopForRepeats = true;
          if (verdict !== 'run') console.warn(`[%s] Same ${toolName} call repeated — ${verdict === 'stop' ? 'ending the reply' : 'not run'}`, 'LlamaServerClient');
          const result: ToolResult = verdict === 'run'
            ? await toolExecutor.execute(toolCall)
            : { toolName, filePath: eventFilePath, isWrite: false, content: repeatedCallMessage(toolName), isError: true };

          if (result.isWrite && result.filePath) {
            tracker.touchFile(result.filePath);
          }

          const endTime = Date.now();
          wrappedOnEvent({
            type: 'toolUse',
            tool: {
              toolName,
              toolId,
              filePath: result.filePath,
              status: result.isError ? 'error' : 'complete',
            },
          });
          wrappedOnEvent({
            type: 'toolDuration',
            tool: {
              toolName,
              toolId,
              filePath: result.filePath,
              status: 'complete',
              startedAt: startTime,
              endedAt: endTime,
              durationMs: endTime - startTime,
            },
          });

          if (result.isWrite && result.filePath) {
            wrappedOnEvent({ type: 'filesChanged', paths: [result.filePath] });
          }

          // Add tool result in OpenAI format
          apiMessages.push({
            role: 'tool',
            tool_call_id: toolCallId,
            content: result.content,
          });
        }

        // The model kept making the same call: end the reply rather than let it spin.
        if (stopForRepeats) {
          exitReason = 'natural';
          break;
        }
      }

      // Stream complete
      flushBatch();
      console.log(
        `[LlamaServerClient] Stream complete: ` +
        `totalThinking=${totalThinkingText.length} chars, ` +
        `totalText=${totalText.length} chars, ` +
        `filesTouched=${JSON.stringify(tracker.getFileTouches())}`,
      );

      emitChangeRecord();
      emitTranscript();
      if (!doneEmitted) {
        const thinkingTokens = Math.ceil(totalThinkingText.length / CHARS_PER_TOKEN);
        wrappedOnEvent({
          type: 'done',
          inputTokens: totalInputTokens,
          outputTokens: totalOutputTokens,
          thinkingTokens,
          filesTouched: tracker.getFileTouches(),
          isMaxTurns: exitReason === 'max-turns',
        });
      }
    } catch (err) {
      console.error(`[LlamaServerClient] Stream error:`, err);
      flushBatch();

      if (err instanceof Error && err.name === 'AbortError') {
        emitChangeRecord();
        emitTranscript();
        wrappedOnEvent({ type: 'blockEnd', blockType: 'text' });
        if (!doneEmitted) {
          wrappedOnEvent({
            type: 'done',
            inputTokens: 0,
            outputTokens: 0,
            thinkingTokens: 0,
            filesTouched: tracker.getFileTouches(),
          });
        }
      } else {
        emitChangeRecord();
        emitTranscript();
        const message = err instanceof Error ? err.message : String(err);
        const causeCode = (err as { cause?: { code?: string } })?.cause?.code;
        const isTimeout = causeCode === 'UND_ERR_HEADERS_TIMEOUT'
          || causeCode === 'UND_ERR_BODY_TIMEOUT'
          || message.includes('TimeoutError')
          || message.includes('timed out');

        if (message.includes('ECONNREFUSED')) {
          wrappedOnEvent({ type: 'error', message: NOT_REACHABLE_MESSAGE });
        } else if (isTimeout) {
          wrappedOnEvent({ type: 'error', message: TIMEOUT_MESSAGE });
        } else if (isDroppedConnection(err)) {
          wrappedOnEvent({ type: 'error', message: DROPPED_MESSAGE });
        } else if (message.includes('fetch failed')) {
          if (this._available === false) {
            wrappedOnEvent({ type: 'error', message: NOT_REACHABLE_MESSAGE });
          } else {
            wrappedOnEvent({ type: 'error', message: REQUEST_FAILED_MESSAGE });
          }
        } else {
          wrappedOnEvent({ type: 'error', message });
        }
      }
    } finally {
      if (conversationId) {
        this.activeStreams.delete(conversationId);
        this.streamBookMap.delete(conversationId);
      }
    }
  }

  /**
   * Stream one request, retrying when llama-server drops the connection before
   * any reply text arrived (a server restart, a crashed model process, a
   * router reloading the model). Nothing from the failed attempt was acted on
   * — tool calls only run after a request completes — so asking again is safe.
   * Once reply text has been shown, a retry would repeat it, so the error is
   * passed on instead.
   */
  private async streamTurnWithRetry(
    params: Parameters<LlamaServerClient['streamOneTurn']>[0],
  ): Promise<TurnResult> {
    const { controller, tracker, wrappedOnEvent, turn } = params;
    for (let attempt = 0; ; attempt++) {
      let replied = false;
      let thinkingOpen = false;
      const onEvent = (event: StreamEvent): void => {
        if (event.type === 'textDelta') replied = true;
        if (event.type === 'blockStart' && event.blockType === 'thinking') thinkingOpen = true;
        if (event.type === 'blockEnd' && event.blockType === 'thinking') thinkingOpen = false;
        wrappedOnEvent(event);
      };
      try {
        return await this.streamOneTurn({ ...params, wrappedOnEvent: onEvent });
      } catch (err) {
        if (controller.signal.aborted || replied || attempt >= DROP_RETRIES || !isDroppedConnection(err)) {
          throw err;
        }
        if (thinkingOpen) {
          // Keep the cut-off thinking apart from the retry's in the saved reply.
          wrappedOnEvent({ type: 'thinkingDelta', text: '\n\n*(Connection dropped — asked again.)*\n\n' });
          wrappedOnEvent({ type: 'blockEnd', blockType: 'thinking' });
          tracker.setCurrentBlockType(null);
        }
        console.warn(
          `[LlamaServerClient] Connection dropped on turn ${turn} (attempt ${attempt + 1}); retrying:`,
          err,
        );
        wrappedOnEvent({
          type: 'status',
          message: `llama-server dropped the connection \u2014 asking again (${attempt + 1} of ${DROP_RETRIES})\u2026`,
        });
        await abortableDelay(DROP_RETRY_DELAY_MS * (attempt + 1), controller.signal);
      }
    }
  }

  /**
   * Stream a single turn using OpenAI-compatible SSE format.
   *
   * Parses `<think>...</think>` tags from content for reasoning models,
   * and handles OpenAI-style tool_calls in the delta.
   */
  private async streamOneTurn(params: {
    model: string;
    apiMessages: OpenAIMessage[];
    maxTokens: number;
    thinkingBudget?: number;
    controller: AbortController;
    tracker: StreamSessionTracker;
    wrappedOnEvent: (event: StreamEvent) => void;
    turn: number;
    tools: OllamaToolDefinition[];
  }): Promise<TurnResult> {
    const { model, apiMessages, maxTokens, thinkingBudget, controller, tracker, wrappedOnEvent, turn } = params;
    // Only needed when there is a thinking setting to send; cached per model after the first read.
    const thinkingStyle = thinkingBudget === undefined ? undefined : await this.getThinkingStyle(model, controller.signal);

    // Convert tool definitions to OpenAI format
    const tools = params.tools.map((t) => ({
      type: 'function' as const,
      function: {
        name: t.function.name,
        description: t.function.description,
        parameters: t.function.parameters,
      },
    }));

    const response = await fetch(`${this.baseUrl}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model,
        messages: apiMessages,
        max_tokens: maxTokensWithThinking(maxTokens, thinkingBudget),
        stream: true,
        ...(tools.length > 0 ? { tools } : {}),
        ...thinkingRequestFields(thinkingBudget, thinkingStyle),
      }),
      signal: controller.signal,
      // @ts-expect-error -- undici dispatcher is valid for Node.js fetch but not in DOM types
      dispatcher: llamaDispatcher,
    });

    if (!response.ok) {
      const errorText = await response.text().catch(() => 'Unknown error');
      throw new Error(`llama-server API error ${response.status}: ${errorText}`);
    }

    if (!response.body) {
      throw new Error('No response body \u2014 streaming not supported');
    }

    // State tracking
    let inThinkingBlock = false;
    let inTextBlock = false;
    let thinkingText = '';
    let contentText = '';
    let inputTokens = 0;
    let outputTokens = 0;
    const toolCalls: OllamaToolCall[] = [];

    // Tool call accumulation (OpenAI streams tool calls across multiple deltas)
    const toolCallAccumulator: Map<number, { name: string; arguments: string }> = new Map();

    // <think> tag parser state
    let thinkTagBuffer = '';
    let insideThinkTag = false;

    // Thinking that spilled into the reply text (a garbled tool call) goes back to the thinking section.
    const spilled = leakedThinkingSplitter();
    const emitFragment = (frag: { type: 'thinking' | 'text'; text: string }): void => {
      if (frag.type === 'text') for (const piece of spilled.split(frag.text)) emitPiece(piece);
      else emitPiece(frag);
    };
    const flushSpilled = (): void => {
      for (const piece of spilled.flush()) emitPiece(piece);
    };
    const emitPiece = (frag: { type: 'thinking' | 'text'; text: string }): void => {
      if (frag.type === 'thinking') {
        if (!inThinkingBlock) {
          if (inTextBlock) {
            wrappedOnEvent({ type: 'blockEnd', blockType: 'text' });
            tracker.setCurrentBlockType(null);
            inTextBlock = false;
          }
          inThinkingBlock = true;
          tracker.setCurrentBlockType('thinking');
          wrappedOnEvent({ type: 'blockStart', blockType: 'thinking' });
          const stageChange = tracker.inferStage('blockStart');
          if (stageChange) {
            wrappedOnEvent({ type: 'progressStage', stage: stageChange });
          }
        }
        thinkingText += frag.text;
        tracker.appendThinkingBuffer(frag.text);
        wrappedOnEvent({ type: 'thinkingDelta', text: frag.text });
      } else {
        if (inThinkingBlock) {
          wrappedOnEvent({ type: 'blockEnd', blockType: 'thinking' });
          tracker.setCurrentBlockType(null);
          inThinkingBlock = false;
          const summary = tracker.extractThinkingSummary();
          if (summary) wrappedOnEvent({ type: 'thinkingSummary', summary });
        }

        if (!inTextBlock) {
          inTextBlock = true;
          tracker.setCurrentBlockType('text');
          tracker.markTextEmitted();
          wrappedOnEvent({ type: 'blockStart', blockType: 'text' });
        }

        contentText += frag.text;
        wrappedOnEvent({ type: 'textDelta', text: stripLeakedToolCallMarkers(frag.text) });
      }
    };

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    // A model that falls into a loop ("la la la…") keeps going until its token
    // limit; check now and then, and cut it off.
    let stuck = false;
    let generated = 0;
    let nextLoopCheck = LOOP_CHECK_EVERY;
    const loopedNow = (added: number): boolean => {
      generated += added;
      if (generated < nextLoopCheck) return false;
      nextLoopCheck = generated + LOOP_CHECK_EVERY;
      return isStuckRepeating(thinkingText) || isStuckRepeating(contentText)
        || [...toolCallAccumulator.values()].some((acc) => isStuckRepeating(acc.arguments));
    };

    // Inactivity watchdog
    let inactivityWarned = false;
    let lastDataTime = Date.now();
    const inactivityTimer = setInterval(() => {
      const elapsed = Date.now() - lastDataTime;
      if (elapsed >= INACTIVITY_WARNING_MS && !inactivityWarned) {
        inactivityWarned = true;
        const elapsedSec = Math.round(elapsed / 1000);
        console.warn(
          `[LlamaServerClient] No data received for ${elapsedSec}s on turn ${turn}.`,
        );
        wrappedOnEvent({
          type: 'warning',
          message: `No response from model for ${elapsedSec}s \u2014 it may be processing a large context or stalled. You can wait or abort.`,
        });
      }
    }, 15_000);

    try {
      read: while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        lastDataTime = Date.now();
        inactivityWarned = false;
        buffer += decoder.decode(value, { stream: true });

        // SSE format: lines starting with "data: "
        const lines = buffer.split('\n');
        buffer = lines.pop() ?? '';

        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed || !trimmed.startsWith('data: ')) continue;
          const data = trimmed.slice(6);
          if (data === '[DONE]') {
            // Stream complete — finalize any accumulated tool calls
            this.finalizeToolCalls(toolCallAccumulator, toolCalls);
            continue;
          }

          let parsed: OpenAIChatChunk;
          try {
            parsed = JSON.parse(data) as OpenAIChatChunk;
          } catch {
            continue;
          }

          // llama-server reports a failure partway through as an error chunk; don't skip it.
          if (parsed.error) {
            const detail = typeof parsed.error === 'string' ? parsed.error : parsed.error.message ?? JSON.stringify(parsed.error);
            throw new Error(`llama-server reported an error: ${detail}`);
          }

          const choice = parsed.choices?.[0];
          if (!choice) continue;

          const delta = choice.delta;

          // ── Tool calls ──────────────────────────────────────
          if (delta?.tool_calls) {
            for (const tc of delta.tool_calls) {
              const idx = tc.index ?? 0;
              let acc = toolCallAccumulator.get(idx);
              if (!acc) {
                acc = { name: '', arguments: '' };
                toolCallAccumulator.set(idx, acc);
              }
              if (tc.function?.name) acc.name += tc.function.name;
              if (tc.function?.arguments) acc.arguments += tc.function.arguments;
            }
          }

          // ── Content ─────────────────────────────────────────
          // llama-server (with --jinja) returns a reasoning model's thinking
          // in `reasoning_content`; older setups inline it as <think> tags.
          const reasoning = delta?.reasoning_content ?? '';
          if (reasoning) emitFragment({ type: 'thinking', text: reasoning });
          const content = delta?.content ?? '';
          if (content) {
            const fragments = this.parseThinkTags(content, insideThinkTag, thinkTagBuffer);
            thinkTagBuffer = fragments.buffer;
            insideThinkTag = fragments.insideThinkTag;
            for (const frag of fragments.output) emitFragment(frag);
          }

          // ── Finish reason ─────────────────────────────────
          if (choice.finish_reason) {
            flushSpilled();
            if (inThinkingBlock) {
              wrappedOnEvent({ type: 'blockEnd', blockType: 'thinking' });
              tracker.setCurrentBlockType(null);
              inThinkingBlock = false;
              const summary = tracker.extractThinkingSummary();
              if (summary) wrappedOnEvent({ type: 'thinkingSummary', summary });
            }
            if (inTextBlock) {
              wrappedOnEvent({ type: 'blockEnd', blockType: 'text' });
              tracker.setCurrentBlockType(null);
              inTextBlock = false;
            }
          }

          // ── Usage info ────────────────────────────────────
          if (parsed.usage) {
            inputTokens = parsed.usage.prompt_tokens ?? 0;
            outputTokens = parsed.usage.completion_tokens ?? 0;
          }

          const added = (delta?.tool_calls ?? []).reduce((n, tc) => n + (tc.function?.arguments?.length ?? 0), 0)
            + (delta?.reasoning_content?.length ?? 0) + (delta?.content?.length ?? 0);
          if (added > 0 && loopedNow(added)) {
            stuck = true;
            break read;
          }
        }
      }
    } finally {
      clearInterval(inactivityTimer);
    }

    if (stuck) {
      console.warn(`[LlamaServerClient] The model fell into a loop on turn ${turn}; cutting the request off`);
      // Closing the stream closes the connection, which stops llama-server generating.
      await reader.cancel().catch(() => undefined);
      toolCallAccumulator.clear();
    }

    // Safety: close any open blocks
    flushSpilled();
    if (inThinkingBlock) {
      wrappedOnEvent({ type: 'blockEnd', blockType: 'thinking' });
      const summary = tracker.extractThinkingSummary();
      if (summary) wrappedOnEvent({ type: 'thinkingSummary', summary });
    }
    if (inTextBlock) {
      wrappedOnEvent({ type: 'blockEnd', blockType: 'text' });
    }

    // Finalize tool calls if [DONE] wasn't received
    if (toolCalls.length === 0 && toolCallAccumulator.size > 0) {
      this.finalizeToolCalls(toolCallAccumulator, toolCalls);
    }

    // Estimate tokens if server didn't provide usage
    if (inputTokens === 0 && outputTokens === 0) {
      const totalChars = apiMessages.reduce((s, m) => {
        if (typeof m.content === 'string') return s + m.content.length;
        return s;
      }, 0);
      inputTokens = Math.ceil(totalChars / CHARS_PER_TOKEN);
      outputTokens = Math.ceil((contentText.length + thinkingText.length) / CHARS_PER_TOKEN);
    }

    return { thinkingText, contentText, inputTokens, outputTokens, toolCalls, ...(stuck ? { stuck } : {}) };
  }

  /**
   * Move accumulated tool call fragments into the final toolCalls array.
   */
  private finalizeToolCalls(
    accumulator: Map<number, { name: string; arguments: string }>,
    toolCalls: OllamaToolCall[],
  ): void {
    for (const [, acc] of accumulator) {
      let parsedArgs: Record<string, unknown>;
      try {
        parsedArgs = JSON.parse(acc.arguments);
      } catch {
        parsedArgs = { value: acc.arguments };
      }
      toolCalls.push({
        function: { name: acc.name, arguments: parsedArgs },
      });
    }
    accumulator.clear();
  }

  /**
   * Parse `<think>...</think>` tags from streaming content.
   *
   * Since tags can span multiple SSE chunks, this uses a stateful parser
   * that tracks whether we're inside a think block and buffers partial tags.
   */
  private parseThinkTags(
    chunk: string,
    insideThinkTag: boolean,
    buffer: string,
  ): {
    output: Array<{ type: 'thinking' | 'text'; text: string }>;
    insideThinkTag: boolean;
    buffer: string;
  } {
    const output: Array<{ type: 'thinking' | 'text'; text: string }> = [];
    let text = buffer + chunk;
    buffer = '';

    while (text.length > 0) {
      if (insideThinkTag) {
        const closeIdx = text.indexOf('</think>');
        if (closeIdx === -1) {
          const partialMatch = this.findPartialTag(text, '</think>');
          if (partialMatch > 0) {
            if (text.length - partialMatch > 0) {
              output.push({ type: 'thinking', text: text.slice(0, text.length - partialMatch) });
            }
            buffer = text.slice(text.length - partialMatch);
            text = '';
          } else {
            output.push({ type: 'thinking', text });
            text = '';
          }
        } else {
          if (closeIdx > 0) {
            output.push({ type: 'thinking', text: text.slice(0, closeIdx) });
          }
          insideThinkTag = false;
          text = text.slice(closeIdx + '</think>'.length);
        }
      } else {
        const openIdx = text.indexOf('<think>');
        if (openIdx === -1) {
          const partialMatch = this.findPartialTag(text, '<think>');
          if (partialMatch > 0) {
            if (text.length - partialMatch > 0) {
              output.push({ type: 'text', text: text.slice(0, text.length - partialMatch) });
            }
            buffer = text.slice(text.length - partialMatch);
            text = '';
          } else {
            output.push({ type: 'text', text });
            text = '';
          }
        } else {
          if (openIdx > 0) {
            output.push({ type: 'text', text: text.slice(0, openIdx) });
          }
          insideThinkTag = true;
          text = text.slice(openIdx + '<think>'.length);
        }
      }
    }

    return { output, insideThinkTag, buffer };
  }

  /**
   * Check if the end of `text` is a partial match for `tag`.
   * Returns the length of the partial match (0 if none).
   */
  private findPartialTag(text: string, tag: string): number {
    for (let len = Math.min(tag.length - 1, text.length); len > 0; len--) {
      if (text.endsWith(tag.slice(0, len))) {
        return len;
      }
    }
    return 0;
  }

  /**
   * Estimate total token count for an array of OpenAI-format messages.
   * Uses the simple chars/token heuristic — good enough for a guard rail.
   */
  private estimateMessageTokens(messages: OpenAIMessage[]): number {
    let totalChars = 0;
    for (const msg of messages) {
      totalChars += (msg.content ?? '').length;
      if (msg.tool_calls) {
        for (const tc of msg.tool_calls) {
          totalChars += tc.function.arguments.length;
        }
      }
    }
    return Math.ceil(totalChars / CHARS_PER_TOKEN);
  }

  /**
   * Build OpenAI-format messages array.
   */
  private buildChatMessages(
    systemPrompt: string,
    messages: { role: MessageRole; content: string; toolCalls?: PastToolCall[]; transcript?: TranscriptEntry[] }[],
  ): OpenAIMessage[] {
    const apiMessages: OpenAIMessage[] = [];

    if (systemPrompt) {
      apiMessages.push({ role: 'system', content: systemPrompt });
    }

    for (const msg of messages) {
      // An earlier reply as it happened: its messages, tool calls and results.
      if (msg.role === 'assistant' && msg.transcript?.length) {
        apiMessages.push(...transcriptToServer(msg.transcript));
        continue;
      }
      // An earlier reply's edits, as the tool calls they were (rebuilt from its
      // change record), so the model sees that work is done through tools.
      if (msg.role === 'assistant' && msg.toolCalls?.length) {
        const calls = msg.toolCalls.map((call) => ({
          id: `call_${nanoid(8)}`,
          type: 'function' as const,
          function: { name: call.name, arguments: JSON.stringify(call.arguments) },
        }));
        apiMessages.push({ role: 'assistant', content: null, tool_calls: calls });
        msg.toolCalls.forEach((call, i) => apiMessages.push({ role: 'tool', tool_call_id: calls[i].id, content: call.result }));
      }
      apiMessages.push({
        role: msg.role === 'user' ? 'user' : 'assistant',
        content: msg.content,
      });
    }

    return apiMessages;
  }
}

// ── Types ────────────────────────────────────────────────────────

/** Message format for the OpenAI /v1/chat/completions endpoint. */
type OpenAIMessage = {
  role: string;
  content: string | null;
  tool_calls?: Array<{
    id: string;
    type: 'function';
    function: { name: string; arguments: string };
  }>;
  tool_call_id?: string;
};

/** Result of streaming a single agent-loop turn. */
type TurnResult = {
  thinkingText: string;
  contentText: string;
  inputTokens: number;
  outputTokens: number;
  toolCalls: OllamaToolCall[];
  /** The model fell into a loop and the request was cut off (its half-written calls are dropped). */
  stuck?: boolean;
};

/** How often (in generated characters) a stream is checked for a loop. */
const LOOP_CHECK_EVERY = 1000;

/** Shape of an SSE chunk from OpenAI-compatible /v1/chat/completions. */
interface OpenAIChatChunk {
  id?: string;
  error?: string | { message?: string; code?: number; type?: string };
  choices?: Array<{
    index: number;
    delta?: {
      role?: string;
      content?: string;
      reasoning_content?: string;
      tool_calls?: Array<{
        index?: number;
        id?: string;
        type?: string;
        function?: {
          name?: string;
          arguments?: string;
        };
      }>;
    };
    finish_reason?: string | null;
  }>;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    total_tokens?: number;
  };
}

/** Sent once when a reply ends with no text and no tool call (the author would see nothing). */
const EMPTY_REPLY_NUDGE =
  '(Note from Novel Engine, not the author: your reply came through empty — the author sees nothing. Answer the author\'s last message now, '
  + 'following your instructions; if it asks you to make changes, put the steps on the task list and start.)';

/** The same, when the reply has already used its tools: go on from here, don't start over. */
const EMPTY_AFTER_WORK_NUDGE =
  '(Note from Novel Engine, not the author: you stopped without a word to the author. Go on from where you are: '
  + 'if part of what the author asked for is still to do, do it now — what has already landed is done, so don\'t redo it or start over. '
  + 'Then tell the author in a few sentences what you did.)';
