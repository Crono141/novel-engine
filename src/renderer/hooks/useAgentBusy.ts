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
  const autoDrafting = useAutoDraftStore((s) => s.sessions[bookSlug]?.isRunning ?? false);
  const queueRunning = useRevisionQueueStore((s) => s.isRunning && s.plan?.bookSlug === bookSlug);
  return agentBusy || autoDrafting || queueRunning;
}

/** Plain-language reason shown on actions that are paused by useStructureLocked. */
export const STRUCTURE_LOCKED_HINT = 'Paused while an agent is working on this book';
