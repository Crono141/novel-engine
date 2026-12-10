import { useBookTurnStore } from '../stores/bookTurnStore';
import { useOpenEditorStore } from '../stores/openEditorStore';
import { useAutoDraftStore } from '../stores/autoDraftStore';
import { useCliActivityStore } from '../stores/cliActivityStore';
import { useRevisionQueueStore } from '../stores/revisionQueueStore';

/**
 * True while any agent CLI call is active for this book. Tracked chapter
 * drafts go read-only on this signal so user saves can't race agent writes.
 */
export function useAgentBusy(bookSlug: string): boolean {
  return useCliActivityStore((s) =>
    Object.values(s.calls).some((c) => c.isActive && c.callMeta.bookSlug === bookSlug),
  );
}

/**
 * True while files in this book must not be renamed, moved or archived:
 * an agent is writing (useAgentBusy), or an auto-draft loop or revision
 * queue is running for it (they pause between agent calls but still
 * expect chapters to stay where they are).
 */
export function useStructureLocked(bookSlug: string): boolean {
  const agentBusy = useAgentBusy(bookSlug);
  const turnInProgress = useBookTurnStore((s) => (s.turns[bookSlug] ?? 0) > 0);
  const autoDrafting = useAutoDraftStore((s) => s.sessions[bookSlug]?.isRunning ?? false);
  const queueRunning = useRevisionQueueStore((s) => s.isRunning && s.plan?.bookSlug === bookSlug);
  return agentBusy || turnInProgress || autoDrafting || queueRunning;
}

/**
 * True while the book's files must not be edited: the same conditions as
 * useStructureLocked (an agent turn from the moment it's sent, Auto Draft or
 * the revision queue running), plus a chapter restructure in progress.
 */
export function useEditingLocked(bookSlug: string): boolean {
  const structureLocked = useStructureLocked(bookSlug);
  const restructuring = useOpenEditorStore((s) => s.restructuring === bookSlug);
  return structureLocked || restructuring;
}

/** Plain-language reason shown on actions that are paused by useStructureLocked. */
export const STRUCTURE_LOCKED_HINT = 'Paused while an agent is working on this book';
