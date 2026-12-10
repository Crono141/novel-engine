import { create } from 'zustand';
import { useCliActivityStore } from './cliActivityStore';
import { useOpenEditorStore } from './openEditorStore';

/**
 * Agent turns in progress per book, counted from the moment a message is
 * sent — before the agent call itself starts (context assembly can take a
 * while) — until the turn and its follow-up work have finished. Editors and
 * chapter restructuring stay locked for the whole turn, so an agent never
 * takes over a file mid-edit just because it hadn't written yet.
 */
type BookTurnState = {
  turns: Record<string, number>;
  begin: (bookSlug: string) => void;
  end: (bookSlug: string) => void;
};

export const useBookTurnStore = create<BookTurnState>((set) => ({
  turns: {},
  begin: (bookSlug) => set((s) => ({ turns: { ...s.turns, [bookSlug]: (s.turns[bookSlug] ?? 0) + 1 } })),
  end: (bookSlug) =>
    set((s) => {
      const left = (s.turns[bookSlug] ?? 0) - 1;
      const turns = { ...s.turns };
      if (left > 0) turns[bookSlug] = left;
      else delete turns[bookSlug];
      return { turns };
    }),
}));

/**
 * Run agent work on a book as one turn: open editors' unsaved work is saved
 * first (or kept for recovery if it can't be), then the book stays locked
 * until `work` settles. Books without a slug (helper, pitch room) aren't locked.
 */
export async function runBookTurn<T>(bookSlug: string | null | undefined, work: () => Promise<T>): Promise<T> {
  if (!bookSlug) return work();
  const editors = useOpenEditorStore.getState();
  if (editors.hasUnsaved(bookSlug)) await editors.saveAllBeforeAgent(bookSlug);
  useBookTurnStore.getState().begin(bookSlug);
  try {
    return await work();
  } finally {
    useBookTurnStore.getState().end(bookSlug);
  }
}

/** How long to wait for a started call to show up before giving up the lock. */
const CALL_APPEAR_TIMEOUT_MS = 30_000;

/** Resolves once the agent call `callId` has started and finished (or never appeared in time). */
export function waitForCallToEnd(callId: string): Promise<void> {
  return new Promise((resolve) => {
    let seen = false;
    let unsubscribe = (): void => undefined;
    const check = (): boolean => {
      const call = useCliActivityStore.getState().calls[callId];
      if (call) seen = true;
      if (seen && (!call || !call.isActive)) {
        unsubscribe();
        clearTimeout(timer);
        resolve();
        return true;
      }
      return false;
    };
    const timer = setTimeout(() => {
      if (!seen) {
        unsubscribe();
        resolve();
      }
    }, CALL_APPEAR_TIMEOUT_MS);
    if (check()) return;
    unsubscribe = useCliActivityStore.subscribe(() => {
      check();
    });
  });
}

/**
 * Like runBookTurn, for work that starts an agent call in the background and
 * returns its callId straight away (hot take, deep dive): the book stays
 * locked until that call has finished.
 */
export function runBookTurnUntilCallEnds<T extends { callId: string }>(
  bookSlug: string | null | undefined,
  start: () => Promise<T>,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    runBookTurn(bookSlug, async () => {
      const started = await start();
      resolve(started); // the caller carries on; the lock lasts until the call ends
      await waitForCallToEnd(started.callId);
    }).catch(reject);
  });
}
