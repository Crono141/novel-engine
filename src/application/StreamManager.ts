import type { IDatabaseService, IUsageService } from '@domain/interfaces';
import type { ActiveStreamInfo, AgentName, FileTouchMap, ProgressStage, StreamEvent } from '@domain/types';
import { closeTranscript, type TranscriptEntry } from '@domain/transcript';
import { INTERRUPTED_BEFORE_REPLY, INTERRUPTED_MARKER, STOPPED_BEFORE_REPLY, STOPPED_MARKER } from '@domain/constants';

/**
 * Parameters needed to start a managed stream.
 */
export type StreamParams = {
  conversationId: string;
  agentName: AgentName;
  model: string;
  bookSlug: string;
  sessionId: string;
  callId: string;
  onEvent: (event: StreamEvent) => void;
};

/**
 * Options for customizing stream behavior. All optional.
 */
export type StreamOptions = {
  /** Track filesChanged events per-stream (default: true) */
  trackFilesChanged?: boolean;
  /** Callback invoked after the assistant message is saved on 'done'. */
  onDone?: (event: StreamEvent & { type: 'done' }) => void | Promise<void>;
  /**
   * Callback invoked when the stream errors. Receives the response buffer
   * accumulated so far, allowing callers to salvage partial output (e.g.
   * post-stream file extraction for pipeline conversations).
   */
  onError?: (responseBuffer: string) => void | Promise<void>;
};

/**
 * StreamManager — Owns the activeStreams map and the repetitive
 * stream lifecycle pattern (register → accumulate → save → cleanup).
 *
 * Every CLI stream call in the app should use this instead of manually
 * managing buffers, active stream entries, and done/error cleanup.
 */
export { STOPPED_BEFORE_REPLY } from '@domain/constants';

export class StreamManager {
  private activeStreams: Map<string, ActiveStreamInfo> = new Map();
  /** Conversations whose current turn the writer stopped (cleared when the next turn starts). */
  private stopped = new Set<string>();
  /** Ends a stopped turn whose provider never reported back. */
  private stopFinishers = new Map<string, () => void>();

  constructor(
    private db: IDatabaseService,
    private usage: IUsageService,
  ) {}

  /**
   * Start tracking a new stream. Returns an `onEvent` callback that the
   * caller passes to `claude.sendMessage()`. The callback handles:
   *
   * - Accumulating text/thinking deltas into buffers
   * - Updating progressStage and filesTouched on the active stream
   * - Saving the assistant message on 'done'
   * - Recording token usage on 'done'
   * - Ending the stream session on 'done' or 'error'
   * - Deleting the active stream entry on 'done' or 'error'
   * - Forwarding all events to the caller's onEvent
   */
  startStream(
    params: StreamParams,
    options: StreamOptions = {},
  ): {
    onEvent: (event: StreamEvent) => void;
    getResponseBuffer: () => string;
    getThinkingBuffer: () => string;
    getChangedFiles: () => string[];
    awaitPendingHook: () => Promise<void>;
  } {
    const { conversationId, agentName, model, bookSlug, sessionId, callId, onEvent } = params;
    const trackFilesChanged = options.trackFilesChanged ?? true;
    this.stopped.delete(conversationId); // a new turn

    // Register the active stream
    this.activeStreams.set(conversationId, {
      conversationId,
      agentName,
      model,
      bookSlug,
      startedAt: new Date().toISOString(),
      sessionId,
      callId,
      progressStage: 'idle',
      filesTouched: {},
      thinkingBuffer: '',
      textBuffer: '',
    });

    // Emit callStart so the activity monitor knows what's happening
    onEvent({ type: 'callStart', agentName, model, bookSlug });

    // Local buffers — scoped to this stream, no shared mutable state
    let responseBuffer = '';
    let thinkingBuffer = '';
    let changedFiles: string[] = [];
    // A local model's reply as it happened, saved with it (see @domain/transcript).
    let transcript: TranscriptEntry[] | undefined;

    // Pending async hook — tracked so we can await it before forwarding
    // the terminal event (done/error) to the caller. This ensures
    // post-stream file extraction completes before the IPC layer returns.
    let pendingHook: Promise<void> | null = null;

    // ── Stopped by the writer ──────────────────────────────────────────
    // However the provider ends a stopped turn — a normal finish (Ollama,
    // llama-server), an exit that looks like an error (the CLIs, killed), or
    // nothing at all — it ends here, once: what arrived is saved, marked as
    // stopped, and the caller gets a plain 'done'. Post-turn processing of the
    // reply is skipped (it would act on half a reply).
    let finished = false;
    const finishStopped = (done: (StreamEvent & { type: 'done' }) | null): void => {
      if (finished) return;
      finished = true;
      this.stopFinishers.delete(conversationId);
      const stream = this.activeStreams.get(conversationId);
      const filesTouched = done?.filesTouched ?? stream?.filesTouched ?? {};
      this.db.saveMessage({
        conversationId,
        role: 'assistant',
        content: responseBuffer.trim() ? `${responseBuffer.trimEnd()}\n\n${STOPPED_MARKER}` : STOPPED_BEFORE_REPLY,
        thinking: thinkingBuffer,
        model,
        transcript: closeTranscript(transcript, responseBuffer, STOPPED_MARKER),
      });
      if (done && done.inputTokens + done.outputTokens > 0) {
        this.usage.recordUsage({
          conversationId,
          inputTokens: done.inputTokens,
          outputTokens: done.outputTokens,
          thinkingTokens: done.thinkingTokens,
          costUsd: done.costUsd,
          model,
        });
      }
      this.db.endStreamSession(sessionId, stream?.progressStage ?? 'idle', filesTouched);
      this.activeStreams.delete(conversationId);
      onEvent({
        type: 'done',
        inputTokens: done?.inputTokens ?? 0,
        outputTokens: done?.outputTokens ?? 0,
        thinkingTokens: done?.thinkingTokens ?? 0,
        filesTouched,
      });
    };
    this.stopFinishers.set(conversationId, () => finishStopped(null));

    // The event handler that the caller passes to claude.sendMessage()
    const streamOnEvent = (event: StreamEvent): void => {
      if (finished) return; // a stopped or failed turn has ended; ignore stragglers
      // Kept for saving with the reply; nothing to show.
      if (event.type === 'transcript') {
        transcript = event.entries;
        return;
      }
      if (this.stopped.has(conversationId) && (event.type === 'done' || event.type === 'error')) {
        finishStopped(event.type === 'done' ? event : null);
        return;
      }
      const stream = this.activeStreams.get(conversationId);

      // Update activeStream with live progress data
      if (stream) {
        if (event.type === 'progressStage') {
          stream.progressStage = event.stage;
        }
        if (event.type === 'toolDuration') {
          if (event.tool.filePath && (event.tool.toolName === 'Write' || event.tool.toolName === 'Edit')) {
            const current = stream.filesTouched[event.tool.filePath] ?? 0;
            stream.filesTouched[event.tool.filePath] = current + 1;
          }
        }
        if (event.type === 'done') {
          stream.filesTouched = event.filesTouched;
        }
      }

      // Accumulate response content
      if (event.type === 'textDelta') {
        responseBuffer += event.text;
        if (stream) stream.textBuffer = responseBuffer;
      } else if (event.type === 'thinkingDelta') {
        thinkingBuffer += event.text;
        if (stream) stream.thinkingBuffer = thinkingBuffer;
      } else if (event.type === 'filesChanged' && trackFilesChanged) {
        // Accumulate rather than replace — multiple filesChanged events may fire
        // (e.g. one per tool call in Ollama, or one final batch from Claude CLI)
        for (const p of event.paths) {
          if (!changedFiles.includes(p)) {
            changedFiles.push(p);
          }
        }
      } else if (event.type === 'done') {
        // Save the assistant message
        this.db.saveMessage({
          conversationId,
          role: 'assistant',
          content: responseBuffer,
          thinking: thinkingBuffer,
          model,
          transcript: closeTranscript(transcript, responseBuffer),
        });

        // Record token usage
        this.usage.recordUsage({
          conversationId,
          inputTokens: event.inputTokens,
          outputTokens: event.outputTokens,
          thinkingTokens: event.thinkingTokens,
          costUsd: event.costUsd,
          model,
        });

        // End session and clean up
        this.db.endStreamSession(sessionId, 'complete', event.filesTouched);
        this.activeStreams.delete(conversationId);
        this.stopFinishers.delete(conversationId);

        // Call optional onDone hook (for chapter validation, file extraction, etc.)
        // We track the promise so `awaitPendingHook()` can ensure it completes
        // before the caller considers the stream finished. The book counts as
        // busy until it does — the hook may still be moving chapter files.
        if (options.onDone) {
          const result = options.onDone(event as StreamEvent & { type: 'done' });
          if (result instanceof Promise) {
            pendingHook = this.trackPostProcessing(
              bookSlug,
              result.catch((err: unknown) => console.error('[StreamManager] onDone hook error:', err)),
            );
          }
        }
      } else if (event.type === 'error') {
        finished = true; // one ending per turn
        // Keep what already arrived — the reply so far and its thinking —
        // marked as cut off, instead of losing it to the error. There is no
        // resuming a dropped reply (the server keeps nothing), so this is
        // what the writer and, next turn, the agent can pick up from.
        if (responseBuffer.trim() || thinkingBuffer.trim()) {
          this.db.saveMessage({
            conversationId,
            role: 'assistant',
            content: responseBuffer.trim()
              ? `${responseBuffer.trimEnd()}\n\n${INTERRUPTED_MARKER}`
              : INTERRUPTED_BEFORE_REPLY,
            thinking: thinkingBuffer,
            model,
            transcript: closeTranscript(transcript, responseBuffer, INTERRUPTED_MARKER),
          });
        }
        this.db.endStreamSession(sessionId, 'idle', stream?.filesTouched ?? {});
        this.activeStreams.delete(conversationId);
        this.stopFinishers.delete(conversationId);

        // Call optional onError hook — lets callers salvage partial output
        // (e.g. post-stream file extraction when the stream errored but
        // the response buffer has content worth saving).
        if (options.onError) {
          const result = options.onError(responseBuffer);
          if (result instanceof Promise) {
            pendingHook = this.trackPostProcessing(
              bookSlug,
              result.catch((err: unknown) => console.error('[StreamManager] onError hook error:', err)),
            );
          }
        }
      }

      // Forward ALL events to the caller
      onEvent(event);
    };

    return {
      onEvent: streamOnEvent,
      getResponseBuffer: () => responseBuffer,
      getThinkingBuffer: () => thinkingBuffer,
      getChangedFiles: () => changedFiles,
      /** Await any pending onDone/onError async hook before returning. */
      awaitPendingHook: () => pendingHook ?? Promise.resolve(),
    };
  }

  /** The writer stopped this conversation's turn: however it ends, it ends as a stop (not an error). */
  markStopped(conversationId: string): void {
    this.stopped.add(conversationId);
  }

  /** Whether the conversation's current (or last) turn was stopped by the writer. */
  wasStopped(conversationId: string): boolean {
    return this.stopped.has(conversationId);
  }

  /** End a stopped turn now if its provider hasn't reported back (no-op if it has). */
  finishStopped(conversationId: string): void {
    this.stopFinishers.get(conversationId)?.();
  }

  /** Record token use of a call made outside a managed stream (e.g. compaction), so it counts like any other. */
  recordUsage(record: Parameters<IUsageService['recordUsage']>[0]): void {
    this.usage.recordUsage(record);
  }

  /**
   * Returns info about any active CLI stream, or null if idle.
   */
  getActiveStream(): ActiveStreamInfo | null {
    for (const stream of this.activeStreams.values()) {
      return stream;
    }
    return null;
  }

  /** Books whose finished streams are still running their onDone/onError hooks. */
  private postProcessing = new Map<string, number>();

  private trackPostProcessing(bookSlug: string, hook: Promise<void>): Promise<void> {
    this.postProcessing.set(bookSlug, (this.postProcessing.get(bookSlug) ?? 0) + 1);
    return hook.finally(() => {
      const left = (this.postProcessing.get(bookSlug) ?? 1) - 1;
      if (left > 0) this.postProcessing.set(bookSlug, left);
      else this.postProcessing.delete(bookSlug);
    });
  }

  /**
   * True while an agent is streaming into the book, or a finished stream's
   * follow-up work (chapter validation, file extraction) is still running.
   */
  isBookBusy(bookSlug: string): boolean {
    return this.getActiveStreamForBook(bookSlug) !== null || this.postProcessing.has(bookSlug);
  }

  /**
   * Returns the active CLI stream for a specific book, or null.
   */
  getActiveStreamForBook(bookSlug: string): ActiveStreamInfo | null {
    for (const stream of this.activeStreams.values()) {
      if (stream.bookSlug === bookSlug) return stream;
    }
    return null;
  }

  /**
   * End a stream session due to an external error (catch block).
   * Removes the active stream entry.
   */
  cleanupErroredStream(conversationId: string, sessionId: string): void {
    this.db.endStreamSession(sessionId, 'idle', {});
    this.activeStreams.delete(conversationId);
  }
}
