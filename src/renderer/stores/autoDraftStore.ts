import { create } from 'zustand';
import {
  MAX_CONTINUATIONS,
  autoDraftPrompt,
  continuePrompt,
  isStoryChapter,
  outlineChapters,
  suggestedChapterLength,
  validChapterLength,
  type ChapterLength,
  type OutlineChapter,
} from '@domain/autoDraftPlan';
import { needsFix, styleCheckLabel } from '@domain/chapterCheck';
import { usePipelineStore } from './pipelineStore';
import { useViewStore } from './viewStore';
import { useBookStore } from './bookStore';
import { useChatStore } from './chatStore';
import { useFileChangeStore } from './fileChangeStore';
import { useOpenEditorStore } from './openEditorStore';

/** Safety valve: stop automatically after this many iterations regardless. */
const MAX_ITERATIONS = 150;

/** Motif/phrase audit cadence — run a full ledger audit every N chapters. */
const MOTIF_AUDIT_CADENCE = 3;


/** Milliseconds to pause between chapters to let state settle. */
const INTER_CHAPTER_DELAY_MS = 600;

/**
 * How long to wait after the IPC send resolves for async state to settle.
 *
 * The ChatService saves messages to DB as part of the stream flow, and
 * file-change notifications propagate asynchronously. 400 ms is enough
 * for both to complete before we inspect DB state.
 */
const POST_SEND_SETTLE_MS = 400;

/** Hard cap on total auto-draft run duration. Acts as a safety valve so an
 *  unattended run that keeps hitting the resumer's bounded caps cannot
 *  churn forever. Pauses on exceedance — the user can resume to continue.
 *  4h mirrors a long writing session; user-driven, not performance-tuned. */
const MAX_AUTO_DRAFT_DURATION_MS = 4 * 60 * 60 * 1000;

/** Consecutive iterations that return no new chapter (and aren't
 *  DRAFT_COMPLETE) before the loop pauses for a user decision. Catches
 *  "Verity did prep work but no actual chapter" loops that could otherwise
 *  run until MAX_ITERATIONS. */
const MAX_NO_PROGRESS_RETRIES = 3;

/** Max retry attempts for the audit/fix pass on transient failures
 *  (timeouts, aborts, network blips). The audit is critical — we retry
 *  instead of skipping — but we cap it so a persistently failing model
 *  doesn't stall the loop forever. After exhausting retries the chapter
 *  is recorded in skippedAudits and the loop continues. */
const MAX_AUDIT_FIX_RETRIES = 3;

// ── Per-Session State ────────────────────────────────────────────────────────

type AutoDraftSession = {
  /** Whether this session's loop is currently active (running OR paused on error). */
  isRunning: boolean;

  /** True when the loop hit a CLI error and is waiting for user decision. */
  isPaused: boolean;

  /** Error message that triggered the pause. Null when not paused. */
  pauseReason: string | null;

  /** Human-readable label for what the loop is doing right now. */
  stageLabel: string | null;

  /** Number of new chapters written during the current run. */
  chaptersWritten: number;

  /** Conversation ID used for the entire run — constant across iterations. */
  conversationId: string | null;

  /** Hard error that aborted the loop via an uncaught exception. */
  error: string | null;

  /** Chapter slugs where the audit/fix pass was skipped due to error. */
  skippedAudits: string[];

  /** Set to true when the user clicks Stop. */
  stopRequested: boolean;

  /** Internal: Promise resolver that unblocks a pause. */
  _resumeResolve: (() => void) | null;

  /** Timestamp (Date.now()) when the run started. Used for the time budget. */
  startedAt: number | null;

  /** Consecutive iterations that produced no new chapter. Reset on chapter written. */
  noProgressCount: number;

  /** Words per chapter for this run (the book's range, or one taken from its chapters). */
  length?: ChapterLength | null;

  /** Chapters this run writes before it stops by itself; null for all remaining. */
  chapterLimit?: number | null;

  /** Fix style-check findings automatically; otherwise they're posted for the author. */
  autoFix?: boolean;
};

function defaultSession(): AutoDraftSession {
  return {
    isRunning: false,
    isPaused: false,
    pauseReason: null,
    stageLabel: null,
    chaptersWritten: 0,
    conversationId: null,
    error: null,
    skippedAudits: [],
    stopRequested: false,
    _resumeResolve: null,
    startedAt: null,
    noProgressCount: 0,
    length: null,
  };
}

// ── Store Shape ──────────────────────────────────────────────────────────────

export type AutoDraftOptions = {
  /** Words per chapter; when left out, the book's saved range or one from its chapters. */
  length?: ChapterLength;
  /** Start in a new chat instead of continuing the latest first-draft chat. */
  newChat?: boolean;
  /** Stop after this many chapters (each one finished, length-checked and audited); all remaining when left out. */
  chapters?: number;
  /**
   * Fix the style check's findings automatically (the fix-up pass). Off unless
   * asked: the findings are posted in the chat for the author to review instead.
   */
  autoFix?: boolean;
};

type AutoDraftState = {
  /**
   * Per-book auto-draft sessions, keyed by bookSlug.
   * Each book can run its own independent auto-draft loop concurrently.
   */
  sessions: Record<string, AutoDraftSession>;

  /** Get the session for a book, or null if none exists. */
  getSession: (bookSlug: string) => AutoDraftSession | null;

  /**
   * Start the auto-draft loop for the given book.
   *
   * Creates (or reuses) a Verity first-draft conversation, then repeatedly
   * sends the chapter-writing prompt until:
   * - No new chapter was written AND no error (Verity signalled DRAFT_COMPLETE)
   * - The user calls stop(bookSlug)
   * - MAX_ITERATIONS is reached (safety valve)
   * - An unrecoverable exception is thrown
   *
   * On CLI errors, the loop pauses and waits for resume() or stop().
   *
   * Multiple books can auto-draft concurrently — each runs its own loop,
   * each with its own callId, so there is zero cross-book stream bleed.
   */
  start: (bookSlug: string, options?: AutoDraftOptions) => Promise<void>;

  /** The book whose start panel is open (chapter range, what will be written), or null. */
  setupFor: string | null;
  /** Open the start panel for a book; Start in the panel calls start(). */
  openSetup: (bookSlug: string) => void;
  closeSetup: () => void;

  /** Resume the loop for a specific book after it has paused on a CLI error. */
  resume: (bookSlug: string) => void;

  /** Request a specific book's loop to stop. */
  stop: (bookSlug: string) => void;

  /** Reset a specific book's session to idle state — clears all state. */
  reset: (bookSlug: string) => void;

  /**
   * Reconnect the auto-draft's visual state when the user navigates back to
   * a book with a running loop. If the chatStore isn't already showing the
   * auto-draft conversation, switch to it so the user sees live output.
   */
  reconnect: (bookSlug: string) => void;
};

// ── Helpers ──────────────────────────────────────────────────────────────────

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForCliIdle(bookSlug: string, maxWaitMs = 30_000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < maxWaitMs) {
    const idle = await window.novelEngine.chat.isCliIdle(bookSlug);
    if (idle) return;
    await delay(250);
  }
  console.warn('[auto-draft] waitForCliIdle timed out after', maxWaitMs, 'ms for', bookSlug);
}

/**
 * Chapters that have prose. Counting written chapters (not folders) means a
 * draft Verity writes into an empty folder the author inserted counts as
 * progress too.
 */
async function getChapterSlugs(bookSlug: string): Promise<string[] | null> {
  try {
    const chapters = await window.novelEngine.books.wordCount(bookSlug);
    return chapters.filter((c) => c.wordCount > 0).map((c) => c.slug);
  } catch {
    return null; // sentinel: chapter list unreadable — caller should bail
  }
}

async function getChapterCount(bookSlug: string): Promise<number> {
  try {
    const chapters = await window.novelEngine.books.wordCount(bookSlug);
    return chapters.filter((c) => c.wordCount > 0).length;
  } catch {
    return -1; // sentinel: chapter count unreadable — caller should bail
  }
}

/** Words in a chapter's draft, or null when it can't be read. */
async function chapterWords(bookSlug: string, chapterSlug: string): Promise<number | null> {
  try {
    const chapters = await window.novelEngine.books.wordCount(bookSlug);
    return chapters.find((c) => c.slug === chapterSlug)?.wordCount ?? null;
  } catch {
    return null;
  }
}

/** The chapter Auto Draft should write next, by the outline: the first one past the drafted story chapters. */
async function nextOutlineChapter(bookSlug: string, writtenSlugs: string[]): Promise<OutlineChapter | undefined> {
  const outline = await window.novelEngine.files.read(bookSlug, 'source/scene-outline.md').catch(() => '');
  return outlineChapters(typeof outline === 'string' ? outline : '')[writtenSlugs.filter(isStoryChapter).length];
}

/** The run's words per chapter when none was given: the book's saved range, else one from its chapters. */
async function bookChapterLength(bookSlug: string): Promise<ChapterLength> {
  try {
    const [meta, chapters] = await Promise.all([
      window.novelEngine.books.getMeta(bookSlug),
      window.novelEngine.books.wordCount(bookSlug),
    ]);
    return validChapterLength(meta.chapterLength)
      ?? suggestedChapterLength(chapters.filter((c) => isStoryChapter(c.slug)).map((c) => c.wordCount));
  } catch {
    return suggestedChapterLength([]);
  }
}

function isViewingBook(bookSlug: string): boolean {
  return useBookStore.getState().activeSlug === bookSlug;
}

/**
 * Immutably update a session within the sessions record.
 * If the session doesn't exist, does nothing.
 */
function patchSession(
  sessions: Record<string, AutoDraftSession>,
  bookSlug: string,
  patch: Partial<AutoDraftSession>,
): Record<string, AutoDraftSession> {
  const current = sessions[bookSlug];
  if (!current) return sessions;
  return { ...sessions, [bookSlug]: { ...current, ...patch } };
}

// ── Store ────────────────────────────────────────────────────────────────────

export const useAutoDraftStore = create<AutoDraftState>((set, get) => ({
  sessions: {},

  getSession: (bookSlug: string) => get().sessions[bookSlug] ?? null,

  setupFor: null,
  openSetup: (bookSlug: string) => set({ setupFor: bookSlug }),
  closeSetup: () => set({ setupFor: null }),

  start: async (bookSlug: string, options: AutoDraftOptions = {}) => {
    // Guard: don't start a second loop for the SAME book.
    // Different books are allowed to run concurrently.
    const existing = get().sessions[bookSlug];
    if (existing?.isRunning) return;

    // Save open editors first; the run then keeps the book locked throughout.
    if (useOpenEditorStore.getState().hasUnsaved(bookSlug)) await useOpenEditorStore.getState().saveAllBeforeAgent(bookSlug);
    if (get().sessions[bookSlug]?.isRunning) return;

    // Initialize this book's session
    set((state) => ({
      sessions: {
        ...state.sessions,
        [bookSlug]: {
          ...defaultSession(),
          isRunning: true,
          startedAt: Date.now(),
        },
      },
    }));

    // Helper to read this session's current state
    const session = () => get().sessions[bookSlug];

    // Helper to patch this session immutably
    const patch = (update: Partial<AutoDraftSession>) => {
      set((state) => ({
        sessions: patchSession(state.sessions, bookSlug, update),
      }));
    };

    // One Verity call in this run's chat. Each call gets a unique callId — the
    // primary isolation mechanism: no two auto-draft loops ever share one. If the
    // user is watching this chat, the stream is shown live; otherwise chatStore's
    // callId guard drops its events.
    const sendToVerity = async (message: string): Promise<void> => {
      const conversationId = session()?.conversationId;
      if (!conversationId) return;
      const callId = crypto.randomUUID();
      if (useChatStore.getState().activeConversation?.id === conversationId) {
        useChatStore.getState().attachToExternalStream(callId, conversationId, message);
      }
      try {
        await window.novelEngine.chat.send({ agentName: 'Verity', message, conversationId, bookSlug, callId, autoDraft: true });
      } catch {
        // send() rejected — caught by the error detection that follows
      }
    };

    try {
      // ── Step 1: Find or create a Verity first-draft conversation ──────
      //
      // Use the IPC bridge directly — NOT chatStore — so we don't hijack
      // the user's current view when they start auto-draft on a book
      // they're not currently viewing.

      const length = options.length ?? await bookChapterLength(bookSlug);
      const chapterLimit = options.chapters && options.chapters > 0 ? Math.floor(options.chapters) : null;
      const autoFix = options.autoFix === true;
      patch({ length, chapterLimit, autoFix });

      const conversations = options.newChat ? [] : await window.novelEngine.chat.getConversations(bookSlug);
      const existingConvo = conversations.find(
        (c) =>
          c.agentName === 'Verity' &&
          c.pipelinePhase === 'first-draft' &&
          c.purpose === 'pipeline',
      );

      let conversationId: string;

      if (existingConvo) {
        conversationId = existingConvo.id;
      } else {
        const created = await window.novelEngine.chat.createConversation({
          bookSlug,
          agentName: 'Verity',
          pipelinePhase: 'first-draft',
          purpose: 'pipeline',
        });
        conversationId = created.id;
      }

      patch({ conversationId });

      // Refresh chatStore's conversation list if the user is viewing this book
      // so the new conversation appears in the sidebar.
      if (isViewingBook(bookSlug)) {
        await useChatStore.getState().loadConversations(bookSlug);

        // Navigate to the first-draft workbench and activate the auto-draft
        // conversation only for the initial start — the user explicitly clicked this.
        const chatState = useChatStore.getState();
        if (!chatState.activeConversation || chatState.activeConversation.id !== conversationId) {
          await chatState.setActiveConversation(conversationId);
        }
        useViewStore.getState().navigate('workspace', { phaseId: 'first-draft' });
      }

      // Brief pause — let the view settle before the first message fires
      await delay(300);

      // ── Step 2: The chapter loop ──────────────────────────────────────
      //
      // Each iteration uses window.novelEngine.chat.send() directly with
      // a unique callId. The chatStore's callId guard ensures events from
      // THIS loop's CLI calls never bleed into other conversations or
      // other books' auto-draft loops.

      let iteration = 0;

      while (!session()?.stopRequested && iteration < MAX_ITERATIONS) {
        // ── Time budget check ───────────────────────────────────
        const startedAt = session()?.startedAt;
        if (startedAt !== null && startedAt !== undefined && Date.now() - startedAt > MAX_AUTO_DRAFT_DURATION_MS) {
          const elapsedH = Math.floor((Date.now() - startedAt) / (60 * 60 * 1000));
          await new Promise<void>((resolve) => {
            patch({
              isPaused: true,
              pauseReason: `Time budget reached (${elapsedH}h) — resume to continue or stop`,
              _resumeResolve: resolve,
            });
          });
          patch({ isPaused: false, pauseReason: null, _resumeResolve: null });
          if (session()?.stopRequested) break;
          // After resume, reset startedAt so the budget restarts
          patch({ startedAt: Date.now() });
        }

        iteration++;

        // Capture chapter slugs before this call (for detecting new chapters)
        const chapterSlugsBefore = await getChapterSlugs(bookSlug);
        const slugsBefore = new Set(chapterSlugsBefore ?? []);

        // Count chapters before this call
        const countBefore = chapterSlugsBefore?.length ?? -1;
        if (countBefore === -1) break;

        // Count assistant messages before so we can detect errors
        const msgsBefore = await window.novelEngine.chat.getMessages(conversationId);
        const assistantCountBefore = msgsBefore.filter((m) => m.role === 'assistant').length;

        const limitNow = session()?.chapterLimit;
        patch({ stageLabel: `Drafting chapter ${(session()?.chaptersWritten ?? 0) + 1}${limitNow ? ` of ${limitNow}` : ''}…` });

        const next = await nextOutlineChapter(bookSlug, chapterSlugsBefore ?? []);
        const runLength = session()?.length ?? length;
        await sendToVerity(autoDraftPrompt(runLength, next));

        // Wait for async state to settle (DB writes, file-change events)
        await delay(POST_SEND_SETTLE_MS);

        // Bail check after the send completes
        if (session()?.stopRequested) break;

        // ── Determine what happened ──────────────────────────────────────

        const msgsAfter = await window.novelEngine.chat.getMessages(conversationId);
        const assistantCountAfter = msgsAfter.filter((m) => m.role === 'assistant').length;
        const gotResponse = assistantCountAfter > assistantCountBefore;

        const countAfter = await getChapterCount(bookSlug);
        if (countAfter === -1) break;

        const lastAssistant = msgsAfter.filter((m) => m.role === 'assistant').pop();
        const responseText = lastAssistant?.content ?? '';
        const isDraftComplete = responseText.includes('DRAFT_COMPLETE');

        if (countAfter > countBefore) {
          // ✓ New chapter written — update progress
          const newChapters = countAfter - countBefore;
          patch({
            chaptersWritten: (session()?.chaptersWritten ?? 0) + newChapters,
            noProgressCount: 0,
          });

          // ── Pass 2: Audit ──────────────────────────────────────────
          // Detect which chapter was just written by comparing slug lists
          const chaptersAfter = await window.novelEngine.books.wordCount(bookSlug).catch(() => null);
          const newChapter = chaptersAfter?.find((c) => c.wordCount > 0 && !slugsBefore.has(c.slug));
          const newChapterSlug = newChapter?.slug;

          // ── Pass 1b: Too short? Send it back to be continued ──────────
          if (newChapterSlug && !session()?.stopRequested) {
            const target = next?.target ?? runLength;
            let words: number | null = newChapter?.wordCount ?? null;
            for (let round = 1; round <= MAX_CONTINUATIONS && !session()?.stopRequested; round++) {
              if (words === null || words >= target.min) break;
              patch({ stageLabel: `Continuing ${newChapterSlug}: ${words.toLocaleString('en-US')} of ${target.min.toLocaleString('en-US')}+ words…` });
              await waitForCliIdle(bookSlug);
              await sendToVerity(continuePrompt(newChapterSlug, words, target));
              await delay(POST_SEND_SETTLE_MS);
              const after = await chapterWords(bookSlug, newChapterSlug);
              if (after === null || after <= words) break; // nothing added: don't keep asking
              words = after;
            }
          }

          if (newChapterSlug && !session()?.stopRequested) {
            let auditFixAttempt = 0;
            let auditFixResolved = false;

            while (!auditFixResolved && !session()?.stopRequested && auditFixAttempt < MAX_AUDIT_FIX_RETRIES) {
              auditFixAttempt++;
              try {
                await waitForCliIdle(bookSlug);

                patch({ stageLabel: `Auditing ${newChapterSlug}${auditFixAttempt > 1 ? ` (retry ${auditFixAttempt}/${MAX_AUDIT_FIX_RETRIES})` : ''}…` });
                console.log(`[auto-draft] Starting audit for ${newChapterSlug}${auditFixAttempt > 1 ? ` (retry ${auditFixAttempt})` : ''}`);

                const auditCallId = crypto.randomUUID();
                const userIsWatchingAudit = useChatStore.getState().activeConversation?.id === conversationId;
                if (userIsWatchingAudit) {
                  useChatStore.getState().attachToExternalStream(
                    auditCallId,
                    conversationId,
                    autoFix ? `[Auto-audit${auditFixAttempt > 1 ? ` retry ${auditFixAttempt}` : ''}: ${newChapterSlug}]` : styleCheckLabel(newChapterSlug),
                  );
                }

                // Without autoFix the findings are posted in the chat for the author
                // to review, and nothing is changed.
                const auditResult = await window.novelEngine.verity.auditChapter(
                  bookSlug,
                  newChapterSlug,
                  { callId: auditCallId, conversationId, report: !autoFix },
                );
                console.log(`[auto-draft] Audit returned for ${newChapterSlug}:`, auditResult ? `${auditResult.summary.severity} (${auditResult.summary.total} violations)` : 'null');

                if (userIsWatchingAudit && useChatStore.getState().activeConversation?.id === conversationId) {
                  await useChatStore.getState().setActiveConversation(conversationId);
                }

                if (autoFix && auditResult && needsFix(auditResult.summary.severity)) {
                  if (!session()?.stopRequested) {
                    await waitForCliIdle(bookSlug);

                    patch({ stageLabel: `Fixing ${auditResult.summary.total} violations in ${newChapterSlug}${auditFixAttempt > 1 ? ` (retry ${auditFixAttempt}/${MAX_AUDIT_FIX_RETRIES})` : ''}…` });
                    console.log(`[auto-draft] Starting fix for ${newChapterSlug}`);

                    const fixCallId = crypto.randomUUID();
                    const userIsWatchingFix = useChatStore.getState().activeConversation?.id === conversationId;
                    if (userIsWatchingFix) {
                      useChatStore.getState().attachToExternalStream(fixCallId, conversationId, `[Auto-fix${auditFixAttempt > 1 ? ` retry ${auditFixAttempt}` : ''}: ${auditResult.summary.total} violations in ${newChapterSlug}]`);
                    }

                    await window.novelEngine.verity.fixChapter(
                      bookSlug,
                      newChapterSlug,
                      conversationId,
                      auditResult,
                      fixCallId,
                    );
                    console.log(`[auto-draft] Fix completed for ${newChapterSlug}`);
                  }
                }
                auditFixResolved = true;
              } catch (err) {
                const errMsg = err instanceof Error ? err.message : String(err);
                console.warn(`[auto-draft] Audit/fix pass failed (attempt ${auditFixAttempt}/${MAX_AUDIT_FIX_RETRIES}) for ${newChapterSlug}:`, errMsg);

                const isTransient =
                  errMsg.includes('timed out') ||
                  errMsg.includes('aborted') ||
                  errMsg.includes('network') ||
                  errMsg.includes('fetch');

                if (!isTransient) {
                  // Genuine logic error — record and pause for human decision
                  if (newChapterSlug) {
                    patch({
                      skippedAudits: [...(session()?.skippedAudits ?? []), newChapterSlug],
                    });
                  }
                  await new Promise<void>((resolve) => {
                    patch({
                      isPaused: true,
                      pauseReason: `Audit/fix failed for ${newChapterSlug ?? 'chapter'}: ${errMsg}. Resume to skip audit, or stop the loop.`,
                      _resumeResolve: resolve,
                    });
                  });
                  patch({ isPaused: false, pauseReason: null, _resumeResolve: null });
                  if (session()?.stopRequested) break;
                  auditFixResolved = true; // don't retry after user resume — they chose to skip
                } else if (auditFixAttempt >= MAX_AUDIT_FIX_RETRIES) {
                  // Exhausted retries — record the skip and continue
                  console.warn(`[auto-draft] Audit/fix for ${newChapterSlug} failed after ${MAX_AUDIT_FIX_RETRIES} transient retries — skipping.`);
                  if (newChapterSlug) {
                    patch({
                      skippedAudits: [...(session()?.skippedAudits ?? []), newChapterSlug],
                    });
                  }
                  auditFixResolved = true;
                } else {
                  // Transient failure with retries remaining — brief pause then retry
                  console.log(`[auto-draft] Transient failure, will retry audit/fix for ${newChapterSlug} (attempt ${auditFixAttempt + 1}/${MAX_AUDIT_FIX_RETRIES})`);
                  await delay(INTER_CHAPTER_DELAY_MS);
                }
              }
            }
          }

          // Clear stageLabel after audit/fix so it doesn't remain stale
          // during the post-chapter housekeeping steps below.
          patch({ stageLabel: `Preparing next chapter…` });

          // ── Periodic motif/phrase audit ──────────────────────────────
          const totalChapters = session()?.chaptersWritten ?? 0;
          if (totalChapters > 0 && totalChapters % MOTIF_AUDIT_CADENCE === 0) {
            if (!session()?.stopRequested) {
              try {
                await waitForCliIdle(bookSlug);
                patch({ stageLabel: 'Running motif audit…' });
                const auditCallId = crypto.randomUUID();
                const userIsWatchingAudit = useChatStore.getState().activeConversation?.id === conversationId;
                if (userIsWatchingAudit) {
                  useChatStore.getState().attachToExternalStream(auditCallId, conversationId, '[Running motif audit…]');
                }
                await window.novelEngine.verity.runMotifAudit(bookSlug, auditCallId);
              } catch {
                console.warn('[auto-draft] Periodic motif audit failed');
              }
            }
          }

          // Refresh pipeline tracker (works even for background books)
          usePipelineStore.getState().loadPipeline(bookSlug);

          if (isViewingBook(bookSlug)) {
            useFileChangeStore.getState().notifyChange();
            useBookStore.getState().refreshWordCount();
          }

          // If user is watching, refresh messages so the chat view updates
          if (useChatStore.getState().activeConversation?.id === conversationId) {
            await useChatStore.getState().setActiveConversation(conversationId);
          }

          await waitForCliIdle(bookSlug);

          // Asked for a set number of chapters: stop once they're written.
          const limit = session()?.chapterLimit;
          if (limit && (session()?.chaptersWritten ?? 0) >= limit) break;

          await delay(INTER_CHAPTER_DELAY_MS);
        } else if (!gotResponse) {
          // ✗ No assistant message saved → CLI error
          await new Promise<void>((resolve) => {
            patch({
              isPaused: true,
              pauseReason: 'CLI error — no response received',
              _resumeResolve: resolve,
            });
          });

          // Pause resolved — clean up
          patch({ isPaused: false, pauseReason: null, _resumeResolve: null });

          if (session()?.stopRequested) break;
          // Otherwise: resume — retry the same chapter
        } else if (isDraftComplete) {
          // ✓ All chapters written
          break;
        } else {
          // Got a response but no new chapter — Verity did prep work. Retry,
          // but cap how many times we'll keep retrying without progress so
          // the user gets a chance to intervene if the model is stuck.
          const newCount = (session()?.noProgressCount ?? 0) + 1;
          patch({ noProgressCount: newCount });

          if (newCount >= MAX_NO_PROGRESS_RETRIES) {
            await new Promise<void>((resolve) => {
              patch({
                isPaused: true,
                pauseReason: `Verity produced no new chapter after ${newCount} attempts — the model may be stuck. Resume to retry or stop.`,
                _resumeResolve: resolve,
              });
            });
            patch({ isPaused: false, pauseReason: null, _resumeResolve: null, noProgressCount: 0 });
            if (session()?.stopRequested) break;
          } else {
            await delay(INTER_CHAPTER_DELAY_MS);
          }
        }
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      patch({ error: message, isPaused: false, pauseReason: null, _resumeResolve: null });
    } finally {
      const skipped = session()?.skippedAudits ?? [];
      if (skipped.length > 0) {
        console.warn(`[auto-draft] Session completed with ${skipped.length} skipped audits:`, skipped);
      }

      patch({ isRunning: false, stopRequested: false, stageLabel: null });

      // Final pipeline + word count refresh
      usePipelineStore.getState().loadPipeline(bookSlug);
      if (isViewingBook(bookSlug)) {
        useFileChangeStore.getState().notifyChange();
        useBookStore.getState().refreshWordCount();
      }
    }
  },

  resume: (bookSlug: string) => {
    const session = get().sessions[bookSlug];
    if (session?.isPaused && session._resumeResolve) {
      session._resumeResolve();
    }
  },

  stop: (bookSlug: string) => {
    const session = get().sessions[bookSlug];
    if (!session) return;

    set((state) => ({
      sessions: patchSession(state.sessions, bookSlug, { stopRequested: true }),
    }));

    // Kill the in-flight CLI call immediately so the user doesn't have to
    // wait for the current chapter to finish.
    if (session.conversationId) {
      window.novelEngine.chat.abort(session.conversationId).catch(() => {});
    }

    // If paused, unblock so the loop can check stopRequested and exit
    if (session.isPaused && session._resumeResolve) {
      session._resumeResolve();
    }
  },

  reset: (bookSlug: string) => {
    set((state) => {
      const { [bookSlug]: _, ...rest } = state.sessions;
      return { sessions: rest };
    });
  },

  reconnect: (bookSlug: string) => {
    const session = get().sessions[bookSlug];
    if (!session?.isRunning || !session.conversationId) return;

    const chatState = useChatStore.getState();

    // Only reconnect if chatStore is showing this conversation but NOT already streaming
    // (if already streaming, switchBook's recovery handled it via getActiveStreamForBook)
    if (
      chatState.activeConversation?.id === session.conversationId &&
      !chatState.isStreaming
    ) {
      // The auto-draft loop will attach on its next iteration.
      // No forced attachToExternalStream here — the loop handles that.
      return;
    }

    // If chatStore hasn't selected the auto-draft conversation yet,
    // and the user is now viewing this book, switch to it
    if (chatState.activeConversation?.id !== session.conversationId) {
      const conversation = chatState.conversations.find(
        (c) => c.id === session.conversationId
      );
      if (conversation) {
        useChatStore.getState().setActiveConversation(session.conversationId);
      }
    }
  },
}));

// Main can't see the loop between agent calls — tell it when a book's run
// starts and stops so chapter restructuring stays blocked for the whole run.
useAutoDraftStore.subscribe((state, prev) => {
  const slugs = new Set([...Object.keys(state.sessions), ...Object.keys(prev.sessions)]);
  for (const slug of slugs) {
    const running = state.sessions[slug]?.isRunning ?? false;
    if (running === (prev.sessions[slug]?.isRunning ?? false)) continue;
    window.novelEngine.books
      .setAutoDraftActive(slug, running)
      .catch((err: unknown) => console.error('[auto-draft] Could not report run state:', err));
  }
});
