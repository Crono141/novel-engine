import { create } from 'zustand';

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
  return path === prefix || path.startsWith(`${prefix}/`);
}

/** Where `path` ends up after `from` moved to `to`; null if it was archived. */
export function remapMovedPath(path: string, moved: { from: string; to: string | null }): string | null {
  if (!isAtOrInside(path, moved.from)) return path;
  return moved.to === null ? null : moved.to + path.slice(moved.from.length);
}

export const useOpenEditorStore = create<OpenEditorState>((set, get) => ({
  bookSlug: null,
  path: null,
  save: null,
  moved: null,

  register: (bookSlug, path, save) => set({ bookSlug, path, save }),
  unregister: (path) => {
    if (get().path === path) set({ bookSlug: null, path: null, save: null });
  },
  saveIfAffected: async (bookSlug, path) => {
    const { bookSlug: openBook, path: openPath, save } = get();
    if (openBook === bookSlug && openPath && save && isAtOrInside(openPath, path)) await save();
  },
  notifyMoved: (bookSlug, from, to) => {
    const { bookSlug: openBook, path: openPath, moved } = get();
    if (openBook !== bookSlug || !openPath || !isAtOrInside(openPath, from)) return;
    set({ moved: { from, to, seq: (moved?.seq ?? 0) + 1 } });
  },
}));
