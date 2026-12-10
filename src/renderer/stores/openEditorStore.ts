import { create } from 'zustand';
import { normalizeBookPath } from '@domain/bookPaths';

/** A file or folder that moved (or was archived: `to` is null). */
export type MovedPath = { from: string; to: string | null; seq: number };

/** One open editor: the Manuscript screen's, or the Workspace Chapter tab's. */
export type OpenEditor = {
  /** Which surface owns it, e.g. 'manuscript' or 'workspace'. */
  owner: string;
  bookSlug: string;
  path: string;
  /** Saves unsaved work through the editor itself; throws if it couldn't. */
  save: () => Promise<void>;
  /** Whether the editor has unsaved work. */
  isDirty: () => boolean;
  /** Puts unsaved work in the unsaved-text recovery list (used when saving fails). */
  keepUnsaved: () => void;
  /**
   * Hand the file over to another surface: save unsaved work (or keep it for
   * recovery if it can't be saved), then close this editor (back to the reader).
   */
  release: () => Promise<void>;
};

/**
 * Which book files are open in an editor, so other surfaces can save them
 * first (the Explorer before a move; agents before a turn) and tell them where
 * a file went. Without this, a still-mounted editor would later save to the
 * old path and recreate the file there.
 *
 * A file is open in at most one editor at a time, so two editors can never
 * save over each other: opening it in a second surface takes it over — the
 * first saves and closes (back to its reader).
 */
type OpenEditorState = {
  editors: OpenEditor[];
  /**
   * Moves/archives that touched an open file, oldest first (editors follow
   * them by seq). One entry per operation: a chapter restructure renames
   * several folders at once, and they apply together, not one after another.
   */
  moves: MoveBatch[];
  /** Book whose chapters are being rearranged right now (editors pause). */
  restructuring: string | null;

  /** Open `path` in `owner`'s editor; false if another editor already has it open. */
  register: (editor: OpenEditor) => boolean;
  unregister: (owner: string) => void;
  /** Have the editor that holds this file elsewhere save and close it, so `owner` can open it. */
  takeOver: (owner: string, bookSlug: string, path: string) => Promise<void>;
  /** The editor that has this file open, if any. */
  editorFor: (bookSlug: string, path: string) => OpenEditor | undefined;
  /** Save open files at or inside `path` first; throws a plain-words error if one can't be saved. */
  saveIfAffected: (bookSlug: string, path: string) => Promise<void>;
  /**
   * Before an agent starts on a book: save every open editor's unsaved work.
   * Work that can't be saved goes to the unsaved-text recovery list instead.
   * Never throws — the agent may start either way.
   */
  saveAllBeforeAgent: (bookSlug: string) => Promise<void>;
  /** Whether an open editor of this book has unsaved work (so saveAllBeforeAgent has anything to do). */
  hasUnsaved: (bookSlug: string) => boolean;
  /** Tell editors `from` moved to `to` (null = archived). */
  notifyMoved: (bookSlug: string, from: string, to: string | null) => void;
  /** Tell editors about several moves made at once (a restructure); each path follows at most one. */
  notifyMovedBatch: (bookSlug: string, moves: Array<{ from: string; to: string | null }>) => void;
  setRestructuring: (bookSlug: string | null) => void;
};

/** Moves made by one operation, applied together. */
export type MoveBatch = { bookSlug: string; seq: number; moves: Array<{ from: string; to: string | null }> };

/** Where `path` ends up after a batch: the first move that contains it applies; null if archived. */
export function remapThroughBatch(path: string, moves: Array<{ from: string; to: string | null }>): string | null {
  const move = moves.find((m) => isAtOrInside(path, m.from));
  return move ? remapMovedPath(path, move) : path;
}

/** True when `path` is `prefix` itself or lies inside it. */
export function isAtOrInside(path: string, prefix: string): boolean {
  const p = normalizeBookPath(path);
  const pre = normalizeBookPath(prefix);
  return p === pre || p.startsWith(`${pre}/`);
}

/** Where `path` ends up after `from` moved to `to`; null if it was archived. */
export function remapMovedPath(path: string, moved: { from: string; to: string | null }): string | null {
  if (!isAtOrInside(path, moved.from)) return path;
  return moved.to === null ? null : normalizeBookPath(moved.to) + normalizeBookPath(path).slice(normalizeBookPath(moved.from).length);
}

/** Moves kept for editors to catch up on (a restructure renames several folders at once). */
const MAX_MOVES = 100;

export const useOpenEditorStore = create<OpenEditorState>((set, get) => ({
  editors: [],
  moves: [],
  restructuring: null,

  register: (editor) => {
    const path = normalizeBookPath(editor.path);
    const holder = get().editors.find((e) => e.owner !== editor.owner && e.bookSlug === editor.bookSlug && e.path === path);
    if (holder) return false;
    set((s) => ({ editors: [...s.editors.filter((e) => e.owner !== editor.owner), { ...editor, path }] }));
    return true;
  },
  unregister: (owner) => set((s) => ({ editors: s.editors.filter((e) => e.owner !== owner) })),
  takeOver: async (owner, bookSlug, path) => {
    const p = normalizeBookPath(path);
    const holder = get().editors.find((e) => e.owner !== owner && e.bookSlug === bookSlug && e.path === p);
    if (!holder) return;
    try {
      await holder.release();
    } catch (err) {
      console.error(`Couldn't hand ${p} over from the ${holder.owner} editor:`, err);
    }
  },
  editorFor: (bookSlug, path) => {
    const p = normalizeBookPath(path);
    return get().editors.find((e) => e.bookSlug === bookSlug && e.path === p);
  },
  saveIfAffected: async (bookSlug, path) => {
    for (const editor of get().editors.filter((e) => e.bookSlug === bookSlug && isAtOrInside(e.path, path))) {
      try {
        await editor.save();
      } catch (err) {
        console.error('Saving the open file first failed:', err);
        throw new Error(
          `Your unsaved changes to ${editor.path} couldn't be saved first, so nothing was moved. Save them (or copy them somewhere safe) and try again.`,
        );
      }
    }
  },
  saveAllBeforeAgent: async (bookSlug) => {
    for (const editor of get().editors.filter((e) => e.bookSlug === bookSlug)) {
      if (!editor.isDirty()) continue;
      try {
        await editor.save();
      } catch (err) {
        console.error(`Couldn't save ${editor.path} before the agent started — keeping it for recovery:`, err);
        editor.keepUnsaved();
      }
    }
  },
  hasUnsaved: (bookSlug) => get().editors.some((e) => e.bookSlug === bookSlug && e.isDirty()),
  notifyMoved: (bookSlug, from, to) => get().notifyMovedBatch(bookSlug, [{ from, to }]),
  notifyMovedBatch: (bookSlug, moves) => {
    const normalized = moves.map((m) => ({ from: normalizeBookPath(m.from), to: m.to === null ? null : normalizeBookPath(m.to) }));
    const affected = get().editors.some((e) => e.bookSlug === bookSlug && normalized.some((m) => isAtOrInside(e.path, m.from)));
    if (!affected) return;
    set((st) => {
      const seq = (st.moves.at(-1)?.seq ?? 0) + 1;
      return { moves: [...st.moves, { bookSlug, seq, moves: normalized }].slice(-MAX_MOVES) };
    });
  },
  setRestructuring: (bookSlug) => set({ restructuring: bookSlug }),
}));
