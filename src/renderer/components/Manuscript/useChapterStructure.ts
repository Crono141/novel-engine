import { useCallback, useEffect, useRef, useState } from 'react';
import type { ChapterSection } from '@domain/chapterLayout';
import type { ChapterStructureResult } from '@domain/interfaces';
import { useFileChangeStore } from '../../stores/fileChangeStore';
import { useMotifLedgerStore } from '../../stores/motifLedgerStore';
import { normalizeBookPath } from '@domain/bookPaths';
import { STRUCTURE_LOCKED_HINT, useStructureLocked } from '../../hooks/useAgentBusy';
import { isTextEntryTarget } from '../common/ActionMenu';

export type StructureNotice = {
  text: string;
  tone: 'info' | 'error';
  /** Offer Undo (after a change) or Redo (after an undo). */
  action: 'undo' | 'redo' | null;
};

export type ChapterStructureApi = {
  locked: boolean;
  pending: boolean;
  notice: StructureNotice | null;
  dismissNotice: () => void;
  reorder: (section: ChapterSection, orderedFolders: string[]) => Promise<void>;
  rename: (folder: string, title: string) => Promise<void>;
  insert: (anchorFolder: string, position: 'before' | 'after', title: string) => Promise<void>;
  moveToSection: (folder: string, section: ChapterSection) => Promise<void>;
  archive: (folder: string) => Promise<void>;
  undo: () => Promise<void>;
  redo: () => Promise<void>;
  /** Finish an interrupted chapter change (put leftover folders back). */
  recover: () => Promise<void>;
};

/** Shown after inserts and reorders: the plan files still use the numbers they were written with. */
export const OUTLINE_NUMBERS_HINT = 'The outline may still use the old chapter numbers.';

const NOTICE_MS = 10000;

const IS_MAC = navigator.userAgent.includes('Macintosh');

/**
 * Structural undo/redo shortcut for the Manuscript view: Ctrl/Cmd+Z undoes,
 * Ctrl/Cmd+Shift+Z (and Ctrl+Y off macOS) redoes. Returns null for anything
 * else — including keys typed into a text field, textarea or the editor,
 * which keep their own (text) undo, and keys inside dialogs and menus.
 */
export function structuralUndoKey(e: KeyboardEvent): 'undo' | 'redo' | null {
  const mod = IS_MAC ? e.metaKey : e.ctrlKey;
  if (!mod || e.altKey) return null;
  if (isTextEntryTarget(e.target)) return null;
  if (e.target instanceof Element && e.target.closest('[role="dialog"], [role="menu"], [data-editor-pane]')) return null;
  const key = e.key.toLowerCase();
  if (key === 'z') return e.shiftKey ? 'redo' : 'undo';
  if (key === 'y' && !IS_MAC && !e.shiftKey) return 'redo';
  return null;
}

/** Rewrite `chapters/<old>/…` to `chapters/<new>/…` when that folder was renamed. */
export function remapChapterPath(path: string | null | undefined, renamed: Record<string, string>): string | null {
  if (!path) return null;
  const m = /^chapters\/([^/]+)(\/.*)?$/.exec(normalizeBookPath(path));
  if (!m || !renamed[m[1]]) return path;
  return `chapters/${renamed[m[1]]}${m[2] ?? ''}`;
}

/**
 * Chapter restructuring for the Manuscript view: calls the main-process
 * chapter service, keeps the rest of the UI pointing at the right folders
 * afterwards, and shows a small "Chapters reordered · Undo" notice.
 *
 * `onBeforeChange` runs first (e.g. save the open editor); `onChanged`
 * receives old→new folder names and the folder to focus.
 */
export function useChapterStructure(
  activeSlug: string,
  {
    onBeforeChange,
    onChanged,
    hasUnsavedChanges,
  }: {
    onBeforeChange?: () => Promise<void>;
    onChanged?: (renamed: Record<string, string>, focus: string | null) => void;
    /** Checked once the editor is read-only: anything typed during the pre-change save aborts the change. */
    hasUnsavedChanges?: () => boolean;
  } = {},
): ChapterStructureApi {
  const locked = useStructureLocked(activeSlug);
  const notifyChange = useFileChangeStore((s) => s.notifyChange);
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState<StructureNotice | null>(null);
  const busyRef = useRef(false);
  const lockedRef = useRef(locked);
  lockedRef.current = locked;
  const callbacks = useRef({ onBeforeChange, onChanged, hasUnsavedChanges });
  callbacks.current = { onBeforeChange, onChanged, hasUnsavedChanges };

  useEffect(() => {
    setNotice(null);
    if (!activeSlug) return;
    // Tell the writer if startup had to repair an interrupted chapter change in this book.
    let cancelled = false;
    window.novelEngine.chapters
      .takeStartupNotes(activeSlug)
      .then((notes) => {
        if (!cancelled && notes.length > 0) setNotice({ text: notes.join(' '), tone: 'info', action: null });
      })
      .catch((err: unknown) => console.error('Could not read chapter recovery notes:', err));
    return () => {
      cancelled = true;
    };
  }, [activeSlug]);

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), NOTICE_MS);
    return () => clearTimeout(timer);
  }, [notice]);

  const apply = useCallback(
    (result: ChapterStructureResult) => {
      const { renamed } = result;
      // The view follows renamed folders itself. The deep-link payload is left
      // alone: rewriting it would re-fire the deep link and pull the view (and
      // the editor) onto whichever chapter the old link now points to.
      callbacks.current.onChanged?.(renamed, result.focus);
      // A loaded motif ledger is an in-memory copy — reload so a later save can't undo the rename.
      if (Object.keys(renamed).length > 0 && useMotifLedgerStore.getState().ledger) {
        useMotifLedgerStore
          .getState()
          .load(activeSlug)
          .catch((err: unknown) => console.error('Failed to reload the motif ledger:', err));
      }
      notifyChange();
    },
    [activeSlug, notifyChange],
  );

  const run = useCallback(
    async (
      action: () => Promise<ChapterStructureResult | null>,
      kind: 'change' | 'undo' | 'redo',
    ): Promise<void> => {
      if (!activeSlug || busyRef.current) return;
      if (lockedRef.current) {
        // Same lock as the grip and menu items — also covers Ctrl+Z and the notice buttons.
        setNotice({ text: `${STRUCTURE_LOCKED_HINT}.`, tone: 'error', action: null });
        return;
      }
      busyRef.current = true;
      try {
        // Save the open editor first — before `pending` makes it read-only.
        try {
          await callbacks.current.onBeforeChange?.();
        } catch (err) {
          console.error('Saving before a chapter change failed:', err);
          throw new Error("Your unsaved changes couldn't be saved first, so the chapters weren't changed. Your text is still in the editor.");
        }
        setPending(true);
        // Let the editor go read-only, then make sure nothing was typed while it saved.
        await new Promise((resolve) => setTimeout(resolve, 0));
        if (callbacks.current.hasUnsavedChanges?.()) {
          throw new Error('You typed while your changes were being saved, so the chapters weren’t changed. Try again.');
        }
        const result = await action();
        if (!result) {
          setNotice({ text: kind === 'redo' ? 'Nothing to redo.' : 'Nothing to undo.', tone: 'info', action: null });
          return;
        }
        apply(result);
        const extras = [
          ...(kind === 'change' && /reordered|inserted/i.test(result.label) ? [OUTLINE_NUMBERS_HINT] : []),
          ...result.warnings,
        ];
        setNotice({
          text: extras.length > 0 ? `${result.label}. ${extras.join(' ')}` : result.label,
          tone: 'info',
          action: kind === 'undo' ? (result.canRedo ? 'redo' : null) : result.canUndo ? 'undo' : null,
        });
      } catch (err) {
        console.error('Chapter change failed:', err);
        const message = err instanceof Error ? err.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : 'That didn’t work.';
        setNotice({ text: message, tone: 'error', action: null });
      } finally {
        busyRef.current = false;
        setPending(false);
      }
    },
    [activeSlug, apply],
  );

  const api = window.novelEngine.chapters;
  return {
    locked,
    pending,
    notice,
    dismissNotice: () => setNotice(null),
    reorder: (section, orderedFolders) => run(() => api.reorder(activeSlug, section, orderedFolders), 'change'),
    rename: (folder, title) => run(() => api.rename(activeSlug, folder, title), 'change'),
    insert: (anchor, position, title) => run(() => api.insert(activeSlug, anchor, position, title), 'change'),
    moveToSection: (folder, section) => run(() => api.moveToSection(activeSlug, folder, section), 'change'),
    archive: (folder) => run(() => api.archive(activeSlug, folder), 'change'),
    undo: () => run(() => api.undo(activeSlug), 'undo'),
    redo: () => run(() => api.redo(activeSlug), 'redo'),
    recover: async () => {
      if (!activeSlug) return;
      try {
        const notes = await api.recover(activeSlug);
        setNotice({ text: notes.length > 0 ? notes.join(' ') : 'Nothing needed fixing.', tone: 'info', action: null });
        notifyChange();
      } catch (err) {
        console.error('Chapter recovery failed:', err);
        const message = err instanceof Error ? err.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : 'That didn’t work.';
        setNotice({ text: message, tone: 'error', action: null });
      }
    },
  };
}
