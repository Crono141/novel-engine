import * as path from 'path';
import { nanoid } from 'nanoid';

import type { IModelProvider, IDatabaseService } from '@domain/interfaces';
import type { MessageRole, StreamEvent, ProviderCapability, ProviderId } from '@domain/types';
import { CHARS_PER_TOKEN, MAX_CALL_CONTEXT_TOKENS, OLLAMA_CLI_PROVIDER_ID } from '@domain/constants';
import { StreamSessionTracker } from '../claude-cli/StreamSessionTracker';
import { ToolExecutor } from './ToolExecutor';
import type { ToolResult } from './ToolExecutor';
import { EditCheck } from './EditCheck';
import { stripLeakedToolCallMarkers } from '@domain/fileChangeClaims';
import { RepeatGuard, repeatedCallMessage } from './repeatGuard';
import { compactToolHistory } from './contextCompactor';
import { contextWindowFrom, kvBytesPerToken, memoryCeilingTokens, requestedContext } from './contextSizing';
import { systemMemory, type MemoryReaders } from './systemMemory';
import { OllamaCliRunner } from './OllamaCliRunner';
import { OLLAMA_TOOLS, WRITE_TOOLS, type OllamaToolDefinition } from './tools';
import type { OllamaToolCall } from './tools';
import { Agent as UndiciAgent } from 'undici';
import { separateTextAcrossTools } from './textAcrossTools';
import { formatChangeRecord, ownChangeListNote, writesOwnChangeList, type PastToolCall } from '@domain/changeRecord';
import type { ChatTaskHost } from '@domain/chatTasks';
import { transcriptFromServer, transcriptToServer, type ServerMessage, type TranscriptEntry } from '@domain/transcript';

/**
 * Custom undici dispatcher with no body timeout.
 *
 * It is passed to the runtime's built-in fetch, so the `undici` package must
 * stay on the major version that Node/Electron bundle (7.x for Electron 45):
 * undici 8 dispatchers fail there with "invalid onRequestStart method".
 * See undiciDispatcherCompat.test.ts.
 *
 * Node.js's built-in fetch (undici) has a 300-second body timeout by default.
 * Ollama inference on large models (36B+) with 100K+ token contexts can easily
 * exceed this — especially on the final turn when the model generates a long
 * report after reading the full manuscript. Disabling the body timeout lets
 * the model take as long as it needs.
 */
const ollamaDispatcher = new UndiciAgent({
  bodyTimeout: 0,         // no body timeout — model can take as long as needed
  headersTimeout: 0,      // no headers timeout — prompt processing time is unpredictable
                          // (depends on model size, context length, GPU load, and whether
                          // the model needs to be loaded from disk into VRAM first)
});

const OLLAMA_NOT_FOUND_MESSAGE =
  'Ollama not reachable. Check the endpoint in Settings → Providers.';

const OLLAMA_LOCAL_SERVICE_NOT_READY_MESSAGE =
  'Ollama CLI is installed, but the local Ollama service is not responding. Run `ollama serve` or check Settings → Providers.';

const OLLAMA_REQUEST_FAILED_MESSAGE =
  'Ollama request failed — the prompt may exceed the model\'s context window. ' +
  'Try a model with a larger context, or reduce the manuscript size.';

const OLLAMA_TIMEOUT_MESSAGE =
  'Ollama timed out while processing the prompt. The model may still be loading, ' +
  'or the context may be too large for the available hardware. Check that Ollama is ' +
  'running and the model is responsive.';

/** How long (ms) to wait with no stream data before warning the user. */
const INACTIVITY_WARNING_MS = 90_000; // 90 seconds

/** Default Ollama API base URL. Can be overridden via OLLAMA_HOST env var. */
const DEFAULT_OLLAMA_BASE_URL = 'http://127.0.0.1:11434';

/** Maximum tool-use turns before forcing completion. */
const DEFAULT_MAX_TURNS = 30;

/** Maximum consecutive "phantom" empty turns (0 content + 0 tool calls)
 *  before the agent loop gives up and exits with `isMaxTurns: true`.
 *
 *  Ollama can occasionally return a 0-token `done` chunk — the model OOM'd
 *  on thinking, the GPU ran out of VRAM, the server hiccuped. Retrying
 *  the same turn is cheap and usually recovers. Three strikes is enough
 *  to distinguish a transient failure from a stuck model; further retries
 *  just burn context budget. */
const MAX_CONSECUTIVE_EMPTY_TURNS = 3;

/**
 * Ollama provider — uses the Ollama HTTP API (`/api/chat`) with streaming,
 * thinking support, and function-calling tool use.
 *
 * Sends a POST to `/api/chat` with `stream: true`, `think: true`, and
 * `tools: [...]`, then parses the NDJSON response. When the model returns
 * tool calls instead of text, the provider executes them via ToolExecutor
 * and sends the results back in a multi-turn loop (up to maxTurns).
 *
 * This gives Ollama models the same agent-loop capability as Claude CLI —
 * they can read, write, edit, and list files within the book directory.
 *
 * Capabilities: text-completion + streaming + tool-use.
 */
export class OllamaCodeClient implements IModelProvider {
  readonly providerId: ProviderId = OLLAMA_CLI_PROVIDER_ID;

  readonly capabilities: ProviderCapability[] = [
    'text-completion',
    'streaming',
    'tool-use',
  ];

  /** Cached availability result — Ollama presence doesn't change during a session. */
  private _available: boolean | null = null;

  /** Active abort controllers keyed by conversationId for abort support. */
  private activeStreams: Map<string, AbortController> = new Map();

  /** Maps conversationId → bookSlug for scoped idle checks. */
  private streamBookMap: Map<string, string> = new Map();

  /** Ollama API base URL (derived from config, OLLAMA_HOST, or default). */
  private baseUrl: string;

  /** Cached model context window sizes (from /api/show). */
  private contextWindowCache: Map<string, number> = new Map();
  /**
   * Cached model capabilities from /api/show (e.g. ['completion', 'tools',
   * 'thinking']); absent when this Ollama doesn't report them.
   */
  private capabilitiesCache: Map<string, string[]> = new Map();
  /** Cached model sizes in bytes from /api/tags. */
  private modelSizeCache: Map<string, number> = new Map();
  /** Cached `/api/show` model_info per model (architecture numbers for KV sizing). */
  private modelInfoCache: Map<string, Record<string, unknown>> = new Map();
  /** User cap on context size, from the provider settings. */
  private maxContextTokens: number | undefined;
  /** Features Ollama refused for a model at runtime (fallback when capabilities are unknown). */
  private refusedFeatures: Map<string, Set<'thinking' | 'tools'>> = new Map();

  constructor(
    private booksDir: string,
    private db: IDatabaseService,
    configBaseUrl?: string,
    private cliRunner = new OllamaCliRunner(),
    private memory: MemoryReaders = systemMemory,
  ) {
    // Priority: explicit config > OLLAMA_HOST env var > default localhost
    const envHost = process.env.OLLAMA_HOST;
    if (configBaseUrl) {
      this.baseUrl = configBaseUrl.startsWith('http') ? configBaseUrl : `http://${configBaseUrl}`;
    } else if (envHost) {
      this.baseUrl = envHost.startsWith('http') ? envHost : `http://${envHost}`;
    } else {
      this.baseUrl = DEFAULT_OLLAMA_BASE_URL;
    }
  }

  /** User cap on context size (Settings → Providers → Ollama), or undefined for none. */
  setMaxContextTokens(tokens: number | undefined): void {
    this.maxContextTokens = tokens && tokens > 0 ? Math.floor(tokens) : undefined;
  }

  /** Get the current base URL. */
  getBaseUrl(): string {
    return this.baseUrl;
  }

  /** Update the base URL at runtime (e.g. when settings change). */
  setBaseUrl(url: string): void {
    this.baseUrl = url.startsWith('http') ? url : `http://${url}`;
    // Invalidate cached availability since we're pointing to a new host
    this._available = null;
  }

  async isAvailable(): Promise<boolean> {
    if (this._available !== null) return this._available;

    if (!this.isLocalBaseUrl()) {
      this._available = await this.isApiReachable();
      return this._available;
    }

    // Chat goes through the HTTP API, so a running server is enough — Ollama
    // in Docker, as a system service, or with its CLI off the app's PATH.
    if (await this.isApiReachable()) {
      this._available = true;
      return true;
    }

    // Not running: the CLI is only needed to start it.
    const cliAvailable = await this.cliRunner.detect();
    if (!cliAvailable) {
      this._available = false;
      return false;
    }

    this.cliRunner.startServe();
    if (await this.waitForApiReady()) {
      this._available = true;
      return true;
    }

    const models = await this.cliRunner.listModels();
    this._available = models.length > 0;
    if (this._available) {
      console.warn('[OllamaCodeClient] Local Ollama CLI is available, but /api/tags is not reachable. Chat will require the local service to start.');
    }
    return this._available;
  }

  private isLocalBaseUrl(): boolean {
    try {
      const host = new URL(this.baseUrl).hostname.toLowerCase();
      return host === '127.0.0.1' || host === 'localhost' || host === '::1';
    } catch {
      return this.baseUrl.includes('127.0.0.1') || this.baseUrl.includes('localhost');
    }
  }

  private async isApiReachable(timeoutMs = 5_000): Promise<boolean> {
    try {
      const resp = await fetch(`${this.baseUrl}/api/tags`, {
        method: 'GET',
        signal: AbortSignal.timeout(timeoutMs),
      });
      return resp.ok;
    } catch {
      return false;
    }
  }

  private async waitForApiReady(attempts = 10, intervalMs = 500): Promise<boolean> {
    for (let attempt = 0; attempt < attempts; attempt++) {
      if (await this.isApiReachable(1_000)) return true;
      await new Promise((resolve) => setTimeout(resolve, intervalMs));
    }
    return false;
  }

  private async ensureLocalApiReady(): Promise<void> {
    if (!this.isLocalBaseUrl()) return;
    if (await this.isApiReachable()) return;

    const cliAvailable = await this.cliRunner.detect();
    if (!cliAvailable) {
      throw new Error(OLLAMA_NOT_FOUND_MESSAGE);
    }

    this.cliRunner.startServe();
    if (await this.waitForApiReady()) {
      this._available = true;
      return;
    }

    this._available = null;
    throw new Error(OLLAMA_LOCAL_SERVICE_NOT_READY_MESSAGE);
  }

  /** Force re-check on next isAvailable() call (e.g. after user installs Ollama). */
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

  /**
   * Abort the streaming request for the given conversation.
   * No-op if no stream is active.
   */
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

    await this.ensureLocalApiReady();

    // Use caller-provided sessionId or generate one
    const sessionId = params.sessionId || nanoid();
    const conversationId = params.conversationId ?? '';

    // Create tracker for this stream session
    const tracker = new StreamSessionTracker(sessionId);

    // Track whether a 'done' event was emitted.
    let doneEmitted = false;

    // Wrap onEvent to persist emitted events in batches (same pattern as ClaudeCodeClient).
    let persistErrorLogged = false;

    const BATCH_FLUSH_INTERVAL_MS = 100;
    const BATCH_MAX_SIZE = 20;
    const CRITICAL_EVENT_TYPES = new Set(['done', 'error', 'callStart', 'filesChanged']);

    type EventRecord = { sessionId: string; conversationId: string; sequenceNumber: number; eventType: string; payload: string; timestamp: string };
    let eventBatch: EventRecord[] = [];
    let flushTimer: ReturnType<typeof setTimeout> | null = null;

    const flushBatch = () => {
      if (flushTimer) {
        clearTimeout(flushTimer);
        flushTimer = null;
      }
      if (eventBatch.length === 0) return;
      const toFlush = eventBatch;
      eventBatch = [];
      try {
        this.db.persistStreamEventBatch(toFlush);
      } catch (err) {
        if (!persistErrorLogged) {
          console.error(`[OllamaCodeClient] Stream event batch persistence failed (conversationId=${conversationId}):`, err);
          persistErrorLogged = true;
        }
      }
    };

    // Text resuming after a tool call starts a new paragraph instead of running on.
    const separateText = separateTextAcrossTools();
    const wrappedOnEvent = (event: StreamEvent) => {
      const streamEvent = separateText(event);
      if (streamEvent.type === 'done') {
        doneEmitted = true;
      }

      eventBatch.push({
        sessionId,
        conversationId,
        sequenceNumber: tracker.nextSequence(),
        eventType: streamEvent.type,
        payload: JSON.stringify(streamEvent),
        timestamp: new Date().toISOString(),
      });

      // Critical events flush immediately
      if (CRITICAL_EVENT_TYPES.has(streamEvent.type) || eventBatch.length >= BATCH_MAX_SIZE) {
        flushBatch();
      } else if (!flushTimer) {
        flushTimer = setTimeout(flushBatch, BATCH_FLUSH_INTERVAL_MS);
      }

      // Forward ALL events to the caller immediately
      params.onEvent(streamEvent);
    };

    // Build message array for the Ollama /api/chat endpoint
    const apiMessages = this.buildChatMessages(systemPrompt, messages);
    // Where this reply starts: what's added after it is the reply's transcript.
    const replyStart = apiMessages.length;

    // Look up model context window (and capabilities) before building the request
    const rawContextWindow = await this.getModelContextWindow(model);

    // Thinking is on by default unless thinkingBudget is explicitly 0 — but
    // only for models that can think: Ollama rejects `think: true` for the
    // rest (e.g. llama3.2), which failed every chat with those models.
    // Likewise tools are only sent to models that support them.
    const thinkingEnabled = params.thinkingBudget !== 0 && this.modelSupports(model, 'thinking');
    const toolsEnabled = !params.noTools && this.modelSupports(model, 'tools');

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
      const entries = transcriptFromOllama(apiMessages.slice(replyStart));
      if (entries.length > 0) params.onEvent({ type: 'transcript', entries });
    };
    const repeatGuard = new RepeatGuard();
    let stopForRepeats = false;
    // Text written in answer to an edit check is held until that request ends,
    // so the same confirmation is not shown to the author more than once.
    let lastCheckText = '';

    const _totalChars = apiMessages.reduce((s, m) => s + m.content.length, 0);
    console.log(
      `[OllamaCodeClient] Streaming: model=${model}, think=${thinkingEnabled}, ` +
      `tools=${toolsEnabled ? OLLAMA_TOOLS.length : 0}, maxTurns=${maxTurns}, msgs=${apiMessages.length}, ` +
      `~${Math.ceil(_totalChars / 3.5).toLocaleString()} est tokens (${_totalChars.toLocaleString()} chars), ` +
      `conversationId=${conversationId}`,
    );
    for (const _m of apiMessages) {
      console.log(`  [msg] ${_m.role}: ${_m.content.length.toLocaleString()} chars`);
    }

    // Create abort controller for this stream
    const controller = new AbortController();
    if (conversationId) {
      this.activeStreams.set(conversationId, controller);
      if (bookSlug) {
        this.streamBookMap.set(conversationId, bookSlug);
      }
    }

    // Cumulative token and text tracking across all turns
    let totalThinkingText = '';
    let totalText = '';
    let totalInputTokens = 0;
    let totalOutputTokens = 0;

    // The most context this model can have here (model maximum, free
    // memory, user cap) — see contextSizing.ts. Each turn then requests the
    // smallest step that holds the prompt plus room for the reply.
    const window = await this.getContextWindow(model, rawContextWindow);
    const contextWindow = window.tokens ?? MAX_CALL_CONTEXT_TOKENS;
    const responseReserve = Math.max(4_096, Math.min(params.maxTokens || 8_192, 16_384));
    console.log(`[OllamaCodeClient] Context window for ${model}: ${contextWindow.toLocaleString()} tokens (${window.detail})`);

    // Hard ceiling: never exceed 98% of the context window to avoid
    // silent truncation by the model.
    const contextCeiling = Math.floor(contextWindow * 0.98);

    let exitReason: 'natural' | 'context-ceiling' | 'max-turns' = 'max-turns';

    let consecutiveEmptyTurns = 0;

    try {
      // ── Multi-turn agent loop ──────────────────────────────────────
      // Each iteration sends the conversation to Ollama. If the response
      // includes tool_calls, we execute them and add the results to the
      // conversation, then loop. If the response is plain text (no tool
      // calls), we break out — the agent is done.

      for (let turn = 0; turn < maxTurns; turn++) {
        // ── Context size guard ──────────────────────────────────────
        // Estimate total token count of all messages queued for the next
        // turn. Compact old tool results if we're approaching the ceiling
        // (>= 80% used) so the model has room to finish its task. Only
        // break if compaction can't bring us below the hard ceiling.
        let estimatedTokens = this.estimateMessageTokens(apiMessages);
        const compactionThreshold = Math.floor(contextWindow * 0.80);
        if (turn > 0 && estimatedTokens >= compactionThreshold) {
          const compacted = compactToolHistory(apiMessages, contextCeiling);
          if (compacted) {
            estimatedTokens = this.estimateMessageTokens(apiMessages);
            console.log(
              `[OllamaCodeClient] Context compacted at turn ${turn + 1}: ` +
              `now ~${estimatedTokens.toLocaleString()} tokens ` +
              `(ceiling=${contextCeiling.toLocaleString()})`,
            );
          }

          if (estimatedTokens > contextCeiling) {
            exitReason = 'context-ceiling';
            console.warn(
              `[OllamaCodeClient] Context ceiling reached after compaction: ~${estimatedTokens.toLocaleString()} tokens ` +
              `(ceiling=${contextCeiling.toLocaleString()}) at turn ${turn + 1}. Breaking agent loop.`,
            );
            wrappedOnEvent({
              type: 'status',
              message: `Context limit approaching (~${Math.round(estimatedTokens / 1000)}K tokens). Finishing current work.`,
            });
            break;
          }
        }

        console.log(`[OllamaCodeClient] Turn ${turn + 1}/${maxTurns} starting (est. ~${estimatedTokens.toLocaleString()} tokens)...`);

        const numCtx = requestedContext(estimatedTokens + responseReserve, contextWindow);
        console.log(`[OllamaCodeClient] Requesting num_ctx=${numCtx.toLocaleString()} for ~${estimatedTokens.toLocaleString()} prompt tokens`);
        const heldText: string[] = [];
        const requestOnEvent = editCheck?.checking
          ? (event: StreamEvent): void => {
              if (event.type === 'textDelta') heldText.push(event.text);
              else wrappedOnEvent(event);
            }
          : wrappedOnEvent;
        const turnResult = await this.streamOneTurn({
          model,
          apiMessages,
          thinkingEnabled,
          toolsEnabled,
          tools: params.noTools ? [] : toolExecutor.toolDefinitions(),
          contextWindow: numCtx,
          controller,
          tracker,
          wrappedOnEvent: requestOnEvent,
          turn: turn + 1,
        });

        // Accumulate text and token counts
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

        console.log(
          `[OllamaCodeClient] Turn ${turn + 1} done: ` +
          `thinking=${turnResult.thinkingText.length} chars, ` +
          `content=${turnResult.contentText.length} chars, ` +
          `toolCalls=${turnResult.toolCalls.length}, ` +
          `tokens=${turnResult.inputTokens}in/${turnResult.outputTokens}out`,
        );

        // If no tool calls, the agent is done — but distinguish a real
        // completion from a phantom empty turn (0 content + 0 tool calls),
        // which is the Ollama server returning a 0-token chunk. Real
        // completion: the model wrote text. Phantom: only thinking was
        // produced (or nothing at all).
        if (turnResult.toolCalls.length === 0) {
          if (turnResult.contentText.length > 0) {
            // Before finishing, make sure what the reply meant to change was saved.
            const check = editCheck ? await editCheck.next() : null;
            if (check) {
              console.log(`[OllamaCodeClient] Edit check after turn ${turn + 1}: sending the agent back to confirm its changes`);
              wrappedOnEvent({ type: 'status', message: 'Checking the changes were saved…' });
                apiMessages.push({ role: 'assistant', content: turnResult.contentText });
              apiMessages.push({ role: 'user', content: check });
              continue;
            }
            // The reply's last words close its transcript.
            apiMessages.push({ role: 'assistant', content: turnResult.contentText });
            exitReason = 'natural';
            console.log(`[OllamaCodeClient] No tool calls — agent loop complete after ${turn + 1} turn(s)`);
            break;
          }

          // Phantom empty turn — the model produced no usable output.
          consecutiveEmptyTurns++;
          if (consecutiveEmptyTurns >= MAX_CONSECUTIVE_EMPTY_TURNS) {
            exitReason = 'max-turns';
            console.warn(
              `[OllamaCodeClient] ${MAX_CONSECUTIVE_EMPTY_TURNS} consecutive empty turns — ` +
              `exiting as max-turns at turn ${turn + 1}.`,
            );
            wrappedOnEvent({
              type: 'warning',
              message: `Model produced no output for ${MAX_CONSECUTIVE_EMPTY_TURNS} consecutive turns — stopping.`,
            });
            break;
          }

          console.warn(
            `[OllamaCodeClient] Phantom empty turn ${consecutiveEmptyTurns}/${MAX_CONSECUTIVE_EMPTY_TURNS} at turn ${turn + 1} — retrying.`,
          );
          wrappedOnEvent({
            type: 'warning',
            message: `Empty model response — retrying (attempt ${consecutiveEmptyTurns}/${MAX_CONSECUTIVE_EMPTY_TURNS}).`,
          });
          // Re-send the same prompt — do not advance turn counter. `turn--`
          // then the `for` loop's `turn++` lands on the same index.
          turn--;
          continue;
        }

        // We have real tool calls this turn — reset the phantom counter.
        consecutiveEmptyTurns = 0;

        // ── Execute tool calls ────────────────────────────────────
        // Add the assistant's tool-call message to the conversation
        apiMessages.push({
          role: 'assistant',
          content: turnResult.contentText,
          tool_calls: turnResult.toolCalls,
        });

        // Execute each tool call and add results
        for (const toolCall of turnResult.toolCalls) {
          const toolName = toolCall.function.name;
          const startTime = Date.now();

          // Emit tool use start event — extract filePath with resilience for
          // models that nest objects in arguments
          const toolId = nanoid(8);
          const rawFilePath = toolCall.function.arguments.file_path
            ?? toolCall.function.arguments.path
            ?? toolCall.function.arguments.file
            ?? toolCall.function.arguments.query
            ?? toolCall.function.arguments.q;
          const eventFilePath = typeof rawFilePath === 'string'
            ? rawFilePath
            : typeof rawFilePath === 'object' && rawFilePath !== null
              ? (Object.values(rawFilePath as Record<string, unknown>).find((v) => typeof v === 'string') as string | undefined)
              : undefined;

          wrappedOnEvent({
            type: 'toolUse',
            tool: {
              toolName,
              toolId,
              filePath: eventFilePath,
              status: 'started',
            },
          });

          // Infer progress stage from tool type
          if (WRITE_TOOLS.has(toolName)) {
            wrappedOnEvent({ type: 'progressStage', stage: 'drafting' });
          } else {
            wrappedOnEvent({ type: 'progressStage', stage: 'reading' });
          }

          const verdict = repeatGuard.check(toolName, toolCall.function.arguments);
          if (verdict === 'stop') stopForRepeats = true;
          if (verdict !== 'run') console.warn(`[%s] Same ${toolName} call repeated — ${verdict === 'stop' ? 'ending the reply' : 'not run'}`, 'OllamaCodeClient');
          const result: ToolResult = verdict === 'run'
            ? await toolExecutor.execute(toolCall)
            : { toolName, filePath: eventFilePath, isWrite: false, content: repeatedCallMessage(toolName), isError: true };

          // Track file touches for write operations
          if (result.isWrite && result.filePath) {
            tracker.touchFile(result.filePath);
          }

          // Emit tool completion events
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

          // Emit filesChanged for write operations
          if (result.isWrite && result.filePath) {
            wrappedOnEvent({
              type: 'filesChanged',
              paths: [result.filePath],
            });
          }

          // Add tool result to the conversation for the next turn
          apiMessages.push({
            role: 'tool',
            content: result.content,
          });
        }

        // The model kept making the same call: end the reply rather than let it spin.
        if (stopForRepeats) {
          exitReason = 'natural';
          break;
        }
      }

      // ── Stream complete ──────────────────────────────────────────
      flushBatch();

      console.log(
        `[OllamaCodeClient] Stream complete: ` +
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
      console.error(`[OllamaCodeClient] Stream error:`, err);
      // Flush any buffered events before error handling
      flushBatch();

      if (err instanceof Error && err.name === 'AbortError') {
        emitChangeRecord();
        emitTranscript();
        // User-initiated abort — close gracefully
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
        // Check for timeout errors (undici HeadersTimeoutError / BodyTimeoutError)
        const causeCode = (err as { cause?: { code?: string } })?.cause?.code;
        const isTimeout = causeCode === 'UND_ERR_HEADERS_TIMEOUT'
          || causeCode === 'UND_ERR_BODY_TIMEOUT'
          || message.includes('TimeoutError')
          || message.includes('timed out');

        if (message.includes('ECONNREFUSED')) {
          wrappedOnEvent({ type: 'error', message: OLLAMA_NOT_FOUND_MESSAGE });
        } else if (isTimeout) {
          console.error(`[OllamaCodeClient] Request timed out (cause: ${causeCode}):`, message);
          wrappedOnEvent({ type: 'error', message: OLLAMA_TIMEOUT_MESSAGE });
        } else if (message.includes('fetch failed')) {
          // "fetch failed" can mean connection refused OR payload too large.
          // Distinguish by checking if Ollama was reachable before.
          if (this._available === false) {
            wrappedOnEvent({ type: 'error', message: OLLAMA_NOT_FOUND_MESSAGE });
          } else {
            console.error(`[OllamaCodeClient] fetch failed (likely context overflow):`, message);
            wrappedOnEvent({ type: 'error', message: OLLAMA_REQUEST_FAILED_MESSAGE });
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
   * Stream a single turn of the agent loop.
   *
   * Sends the conversation to `/api/chat` with tools and streaming,
   * processes the NDJSON response, and returns the accumulated result
   * including any tool calls the model wants to make.
   */
  private async streamOneTurn(params: {
    model: string;
    apiMessages: OllamaMessage[];
    thinkingEnabled: boolean;
    toolsEnabled: boolean;
    tools: OllamaToolDefinition[];
    contextWindow?: number;
    controller: AbortController;
    tracker: StreamSessionTracker;
    wrappedOnEvent: (event: StreamEvent) => void;
    turn: number;
  }): Promise<TurnResult> {
    const { model, apiMessages, contextWindow, controller, tracker, wrappedOnEvent, turn } = params;

    // When this Ollama doesn't report capabilities, a feature the model lacks
    // is only discovered when the request is refused ("does not support
    // thinking" / "tools"): remember it and retry without it.
    let response: Response;
    for (;;) {
      const think = params.thinkingEnabled && this.modelSupports(model, 'thinking');
      const tools = params.toolsEnabled && this.modelSupports(model, 'tools');
      response = await fetch(`${this.baseUrl}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model,
          messages: apiMessages,
          stream: true,
          think,
          ...(tools ? { tools: params.tools } : {}),
          ...(contextWindow ? { options: { num_ctx: contextWindow } } : {}),
        }),
        signal: controller.signal,
        // @ts-expect-error -- undici dispatcher is valid for Node.js fetch but not in DOM types
        dispatcher: ollamaDispatcher,
      });
      if (response.ok) break;

      const errorText = await response.text().catch(() => 'Unknown error');
      const refused = response.status === 400
        ? (think && /does not support thinking/i.test(errorText) ? 'thinking'
          : tools && /does not support tools/i.test(errorText) ? 'tools'
          : null)
        : null;
      if (!refused) {
        throw new Error(`Ollama API error ${response.status}: ${errorText}`);
      }
      console.warn(`[OllamaCodeClient] ${model} does not support ${refused} — retrying without it`);
      const set = this.refusedFeatures.get(model) ?? new Set<'thinking' | 'tools'>();
      set.add(refused);
      this.refusedFeatures.set(model, set);
    }

    if (!response.body) {
      throw new Error('No response body — streaming not supported');
    }

    // State tracking for this turn
    let inThinkingBlock = false;
    let inTextBlock = false;
    let thinkingText = '';
    let contentText = '';
    let inputTokens = 0;
    let outputTokens = 0;
    const toolCalls: OllamaToolCall[] = [];

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    // ── Inactivity watchdog ──────────────────────────────────
    // When Ollama stalls (e.g. model OOMs, GPU runs out of VRAM,
    // or prompt processing takes too long), the stream goes silent
    // with no error. The watchdog warns the user after 90s of no
    // data so they know something is wrong and can abort.
    let inactivityWarned = false;
    let lastDataTime = Date.now();
    const inactivityTimer = setInterval(() => {
      const elapsed = Date.now() - lastDataTime;
      if (elapsed >= INACTIVITY_WARNING_MS && !inactivityWarned) {
        inactivityWarned = true;
        const elapsedSec = Math.round(elapsed / 1000);
        console.warn(
          `[OllamaCodeClient] No data received for ${elapsedSec}s on turn ${turn}. ` +
          `Model may be stalled or processing a very large context.`,
        );
        wrappedOnEvent({
          type: 'warning',
          message: `No response from model for ${elapsedSec}s — it may be processing a large context or stalled. You can wait or abort and try a smaller context.`,
        });
      }
    }, 15_000); // Check every 15s

    try {

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      lastDataTime = Date.now();
      inactivityWarned = false; // Reset if data resumes
      buffer += decoder.decode(value, { stream: true });

      // Ollama streams NDJSON — one JSON object per line
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? ''; // Keep incomplete last line in buffer

      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) continue;

        let chunk: OllamaChatChunk;
        try {
          chunk = JSON.parse(trimmed) as OllamaChatChunk;
        } catch {
          // Skip unparseable lines
          continue;
        }

        const thinking = chunk.message?.thinking ?? '';
        const content = chunk.message?.content ?? '';

        // ── Tool calls ────────────────────────────────────────
        // Ollama returns tool calls in the message when the model
        // decides to use a tool instead of generating text.
        // Arguments may arrive as an object or a JSON string —
        // normalize to always be Record<string, unknown>.
        let hasToolCalls = false;
        if (chunk.message?.tool_calls?.length) {
          hasToolCalls = true;
          for (const tc of chunk.message.tool_calls) {
            const normalized = { ...tc };
            if (typeof normalized.function.arguments === 'string') {
              try {
                normalized.function.arguments = JSON.parse(normalized.function.arguments as unknown as string);
              } catch {
                normalized.function.arguments = { value: normalized.function.arguments };
              }
            }
            toolCalls.push(normalized);
          }
        }

        // ── Thinking tokens ──────────────────────────────────
        if (thinking) {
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

          thinkingText += thinking;
          tracker.appendThinkingBuffer(thinking);
          wrappedOnEvent({ type: 'thinkingDelta', text: thinking });
        }

        // ── Content tokens ───────────────────────────────────
        // When tool calls are present, some models also emit the tool call
        // description as content text. Suppress this to avoid showing raw
        // tool call JSON in the chat.
        if (content && !hasToolCalls) {
          if (inThinkingBlock) {
            wrappedOnEvent({ type: 'blockEnd', blockType: 'thinking' });
            tracker.setCurrentBlockType(null);
            inThinkingBlock = false;

            const summary = tracker.extractThinkingSummary();
            if (summary) {
              wrappedOnEvent({ type: 'thinkingSummary', summary });
            }
          }

          if (!inTextBlock) {
            inTextBlock = true;
            tracker.setCurrentBlockType('text');
            tracker.markTextEmitted();
            wrappedOnEvent({ type: 'blockStart', blockType: 'text' });
          }

          contentText += content;
          wrappedOnEvent({ type: 'textDelta', text: stripLeakedToolCallMarkers(content) });
        }

        // ── Stream completion ────────────────────────────────
        if (chunk.done) {
          // Close any open blocks
          if (inThinkingBlock) {
            wrappedOnEvent({ type: 'blockEnd', blockType: 'thinking' });
            tracker.setCurrentBlockType(null);
            inThinkingBlock = false;

            const summary = tracker.extractThinkingSummary();
            if (summary) {
              wrappedOnEvent({ type: 'thinkingSummary', summary });
            }
          }
          if (inTextBlock) {
            wrappedOnEvent({ type: 'blockEnd', blockType: 'text' });
            tracker.setCurrentBlockType(null);
            inTextBlock = false;
          }

          // Capture token counts from the final chunk
          inputTokens = chunk.prompt_eval_count ?? 0;
          outputTokens = chunk.eval_count ?? 0;
        }
      }
    }

    } finally {
      clearInterval(inactivityTimer);
    }

    // Safety: close any open blocks if stream ended without done:true
    if (inThinkingBlock) {
      wrappedOnEvent({ type: 'blockEnd', blockType: 'thinking' });
      const summary = tracker.extractThinkingSummary();
      if (summary) {
        wrappedOnEvent({ type: 'thinkingSummary', summary });
      }
    }
    if (inTextBlock) {
      wrappedOnEvent({ type: 'blockEnd', blockType: 'text' });
    }

    return {
      thinkingText,
      contentText,
      inputTokens,
      outputTokens,
      toolCalls,
    };
  }

  /**
   * The most context `model` can have here: the smallest of its advertised
   * maximum, what fits in free memory next to it (local Ollama only), the
   * user's cap, and the global ceiling. `detail` explains the figure for logs.
   * Free memory includes what Ollama holds for loaded models, which it frees
   * to load another.
   */
  async getContextWindow(model: string, modelMax?: number): Promise<{ tokens: number | undefined; detail: string }> {
    // Also loads the model's /api/show details (needed for memory sizing),
    // even when the caller already knows the maximum from the CLI.
    const shown = this.modelInfoCache.has(model) ? undefined : await this.getModelContextWindow(model);
    const advertised = modelMax ?? shown ?? this.contextWindowCache.get(model);
    const parts: string[] = [`model max ${advertised?.toLocaleString() ?? 'unknown'}`];
    let memoryCeiling: number | undefined;

    if (this.isLocalBaseUrl()) {
      const info = this.modelInfoCache.get(model);
      const bytesPerToken = info ? kvBytesPerToken(info) : null;
      const modelBytes = await this.getModelSizeBytes(model);
      if (bytesPerToken && modelBytes) {
        const loaded = await this.getLoadedModels();
        // Memory this model already holds is freed when it reloads at a new
        // size, so it counts as available (other loaded models may stay).
        // Capped at total RAM: an oversized load may be partly swapped out.
        const self = loaded.filter((m) => m.name === model);
        const heldVram = self.reduce((sum, m) => sum + m.sizeVram, 0);
        const heldRam = self.reduce((sum, m) => sum + Math.max(0, m.size - m.sizeVram), 0);
        const ramAvailable = Math.min(this.memory.freeRamBytes() + heldRam, this.memory.totalRamBytes());
        // Count the GPU only once Ollama is seen using it: on unsupported
        // GPUs (e.g. AMD Polaris without ROCm) it runs on the CPU from RAM.
        const usesGpu = loaded.some((m) => m.sizeVram > 0);
        const gpuFree = usesGpu ? await this.memory.freeGpuBytes() : null;
        const available = gpuFree !== null ? Math.max(gpuFree + heldVram, ramAvailable) : ramAvailable;
        memoryCeiling = memoryCeilingTokens({ availableBytes: available, modelBytes, bytesPerToken });
        const gib = (b: number) => `${(b / 1024 ** 3).toFixed(1)} GB`;
        parts.push(
          `fits ${memoryCeiling.toLocaleString()} in ${gib(available)} free ${gpuFree !== null ? 'GPU/RAM' : 'RAM'} ` +
          `(model ${gib(modelBytes)}, ${Math.round(bytesPerToken / 1024)} KB/token)`,
        );
      } else {
        parts.push('memory fit unknown');
      }
    } else {
      parts.push('remote host');
    }
    if (this.maxContextTokens) parts.push(`user max ${this.maxContextTokens.toLocaleString()}`);

    const tokens = contextWindowFrom([advertised, memoryCeiling, this.maxContextTokens, MAX_CALL_CONTEXT_TOKENS]);
    return { tokens, detail: parts.join(', ') };
  }

  /** On-disk size of a model from /api/tags (≈ its memory once loaded), cached. */
  private async getModelSizeBytes(model: string): Promise<number | undefined> {
    const cached = this.modelSizeCache.get(model);
    if (cached) return cached;
    try {
      const resp = await fetch(`${this.baseUrl}/api/tags`, { method: 'GET', signal: AbortSignal.timeout(5_000) });
      if (!resp.ok) return undefined;
      const data = await resp.json() as { models?: Array<{ name?: string; model?: string; size?: number }> };
      for (const m of data.models ?? []) {
        if (typeof m.size === 'number') this.modelSizeCache.set(m.name ?? m.model ?? '', m.size);
      }
      return this.modelSizeCache.get(model);
    } catch {
      return undefined;
    }
  }

  /** Models Ollama has loaded right now, with their total and GPU memory (/api/ps). */
  private async getLoadedModels(): Promise<Array<{ name: string; size: number; sizeVram: number }>> {
    try {
      const resp = await fetch(`${this.baseUrl}/api/ps`, { method: 'GET', signal: AbortSignal.timeout(5_000) });
      if (!resp.ok) return [];
      const data = await resp.json() as { models?: Array<{ name?: string; size?: number; size_vram?: number }> };
      return (data.models ?? []).map((m) => ({
        name: m.name ?? '',
        size: typeof m.size === 'number' ? m.size : 0,
        sizeVram: typeof m.size_vram === 'number' ? m.size_vram : 0,
      }));
    } catch {
      return [];
    }
  }

  /**
   * Whether the model supports a feature: per its /api/show capabilities when
   * Ollama reported them, otherwise unless Ollama has refused it for this model.
   */
  private modelSupports(model: string, feature: 'thinking' | 'tools'): boolean {
    if (this.refusedFeatures.get(model)?.has(feature)) return false;
    const capabilities = this.capabilitiesCache.get(model);
    return capabilities ? capabilities.includes(feature) : true;
  }

  /**
   * Look up a model's context window size via /api/show (caching its
   * capabilities from the same reply), then local CLI fallback.
   * Cached per model for the session lifetime.
   */
  private async getModelContextWindow(model: string): Promise<number | undefined> {
    const cached = this.contextWindowCache.get(model);
    if (cached) return cached;
    try {
      const resp = await fetch(`${this.baseUrl}/api/show`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model, name: model }),
        signal: AbortSignal.timeout(5_000),
      });
      if (resp.ok) {
        const data = await resp.json() as Record<string, unknown>;
        const modelInfo = data.model_info;
        if (typeof modelInfo === 'object' && modelInfo !== null && !Array.isArray(modelInfo)) {
          this.modelInfoCache.set(model, modelInfo as Record<string, unknown>);
        }
        if (Array.isArray(data.capabilities)) {
          this.capabilitiesCache.set(model, data.capabilities.filter((c): c is string => typeof c === 'string'));
        }
        const info = data.model_info as Record<string, unknown> | undefined;
        if (info) {
          for (const [key, value] of Object.entries(info)) {
            if (key.endsWith('.context_length') && typeof value === 'number') {
              this.contextWindowCache.set(model, value);
              console.log(`[OllamaCodeClient] Model ${model} context window: ${value.toLocaleString()} tokens`);
              return value;
            }
          }
        }
      }
    } catch { /* non-critical */ }

    if (this.isLocalBaseUrl()) {
      const cliContext = await this.cliRunner.showModelContext(model);
      if (cliContext !== undefined) {
        this.contextWindowCache.set(model, cliContext);
        console.log(`[OllamaCodeClient] Model ${model} CLI context window: ${cliContext.toLocaleString()} tokens`);
        return cliContext;
      }
    }

    return undefined;
  }

  /**
   * Estimate total token count for an array of Ollama messages.
   * Uses the simple chars/token heuristic — good enough for a guard rail.
   */
  private estimateMessageTokens(messages: OllamaMessage[]): number {
    let totalChars = 0;
    for (const msg of messages) {
      totalChars += (msg.content ?? '').length;
      // Tool call arguments add context too
      if (msg.tool_calls) {
        for (const tc of msg.tool_calls) {
          totalChars += JSON.stringify(tc.function.arguments).length;
        }
      }
    }
    return Math.ceil(totalChars / CHARS_PER_TOKEN);
  }

  /**
   * Build the messages array for the Ollama /api/chat endpoint.
   *
   * Maps our internal message format to Ollama's expected format:
   *   { role: 'system' | 'user' | 'assistant', content: string }
   */
  private buildChatMessages(
    systemPrompt: string,
    messages: { role: MessageRole; content: string; toolCalls?: PastToolCall[]; transcript?: TranscriptEntry[] }[],
  ): OllamaMessage[] {
    const apiMessages: OllamaMessage[] = [];

    if (systemPrompt) {
      apiMessages.push({ role: 'system', content: systemPrompt });
    }

    for (const msg of messages) {
      // An earlier reply as it happened: its messages, tool calls and results.
      if (msg.role === 'assistant' && msg.transcript?.length) {
        apiMessages.push(...transcriptToOllama(msg.transcript));
        continue;
      }
      // An earlier reply's edits, as the tool calls they were (rebuilt from its
      // change record), so the model sees that work is done through tools.
      if (msg.role === 'assistant' && msg.toolCalls?.length) {
        apiMessages.push({
          role: 'assistant',
          content: '',
          tool_calls: msg.toolCalls.map((call) => ({ function: { name: call.name, arguments: call.arguments } })),
        });
        for (const call of msg.toolCalls) apiMessages.push({ role: 'tool', content: call.result });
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

/** Message format for the Ollama /api/chat endpoint. */
type OllamaMessage = {
  role: string;
  content: string;
  tool_calls?: OllamaToolCall[];
};

/**
 * A reply's transcript from Ollama's messages. Ollama's tool calls carry no
 * ids (results follow their calls in order), so ids are given here.
 */
export function transcriptFromOllama(messages: OllamaMessage[]): TranscriptEntry[] {
  let n = 0;
  const waiting: string[] = [];
  const server: ServerMessage[] = messages.map((m) => {
    if (m.role === 'assistant' && m.tool_calls?.length) {
      const calls = m.tool_calls.map((c) => {
        const id = `call_${++n}`;
        waiting.push(id);
        return { id, type: 'function' as const, function: { name: c.function.name, arguments: JSON.stringify(c.function.arguments ?? {}) } };
      });
      return { role: 'assistant', content: m.content, tool_calls: calls };
    }
    if (m.role === 'tool') return { role: 'tool', content: m.content, tool_call_id: waiting.shift() ?? `call_${++n}` };
    return { role: m.role, content: m.content };
  });
  return transcriptFromServer(server);
}

/** A transcript as Ollama messages (tool results follow their calls in order). */
export function transcriptToOllama(entries: TranscriptEntry[]): OllamaMessage[] {
  return transcriptToServer(entries).map((m) => {
    if (m.tool_calls?.length) {
      return {
        role: 'assistant',
        content: m.content ?? '',
        tool_calls: m.tool_calls.map((c) => ({ function: { name: c.function.name, arguments: JSON.parse(c.function.arguments) as Record<string, unknown> } })),
      };
    }
    return { role: m.role, content: m.content ?? '' };
  });
}

/** Result of streaming a single agent-loop turn. */
type TurnResult = {
  thinkingText: string;
  contentText: string;
  inputTokens: number;
  outputTokens: number;
  toolCalls: OllamaToolCall[];
};

/** Shape of a single NDJSON line from Ollama's /api/chat streaming response. */
interface OllamaChatChunk {
  model?: string;
  message?: {
    role?: string;
    content?: string;
    thinking?: string;
    tool_calls?: OllamaToolCall[];
  };
  done: boolean;
  done_reason?: string;
  /** Total tokens evaluated in the prompt (available in the final chunk). */
  prompt_eval_count?: number;
  /** Total tokens generated in the response (available in the final chunk). */
  eval_count?: number;
  /** Total duration in nanoseconds. */
  total_duration?: number;
}
