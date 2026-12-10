import { create } from 'zustand';
import { normalizeBookPath } from '@domain/bookPaths';

/** A file or folder that moved (or was archived: `to` is null). */
export type MovedPath = { from: string; to: string | null; seq: number };

/**
 * Which book file the Manuscript editor has open, so other surfaces (the
 * Explorer) can save it before moving it and tell the editor where it went.
 * Without this, the still-mounted editor would later save to the old path
 * and recreate the file there.
 */
type OpenEditorState = {
  bookSlug: string | null;
  path: string | null;
  /** Saves unsaved editor work through the editor itself. */
  save: (() => Promise<void>) | null;
  /** The latest move/archive that touched the open file (the editor reacts to it). */
  moved: MovedPath | null;

  register: (bookSlug: string, path: string, save: () => Promise<void>) => void;
  unregister: (path: string) => void;
  /** Save the open file first if `path` is it or a folder containing it. */
  saveIfAffected: (bookSlug: string, path: string) => Promise<void>;
  /** Tell the editor `from` moved to `to` (null = archived). */
  notifyMoved: (bookSlug: string, from: string, to: string | null) => void;
};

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

export const useOpenEditorStore = create<OpenEditorState>((set, get) => ({
  bookSlug: null,
  path: null,
  save: null,
  moved: null,

  register: (bookSlug, path, save) => set({ bookSlug, path: normalizeBookPath(path), save }),
  unregister: (path) => {
    if (get().path === normalizeBookPath(path)) set({ bookSlug: null, path: null, save: null });
  },
  saveIfAffected: async (bookSlug, path) => {
    const { bookSlug: openBook, path: openPath, save } = get();
    if (openBook !== bookSlug || !openPath || !save || !isAtOrInside(openPath, path)) return;
    try {
      await save();
    } catch (err) {
      console.error('Saving the open file first failed:', err);
      throw new Error(
        `Your unsaved changes to ${openPath} couldn't be saved first, so nothing was moved. Save them (or copy them somewhere safe) and try again.`,
      );
    }
  },
  notifyMoved: (bookSlug, from, to) => {
    const { bookSlug: openBook, path: openPath, moved } = get();
    if (openBook !== bookSlug || !openPath || !isAtOrInside(openPath, from)) return;
    set({ moved: { from: normalizeBookPath(from), to: to === null ? null : normalizeBookPath(to), seq: (moved?.seq ?? 0) + 1 } });
  },
}));
