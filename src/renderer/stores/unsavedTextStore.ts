import { create } from 'zustand';

/** Editor text that couldn't be saved when its editor closed. */
export type UnsavedText = {
  id: number;
  bookSlug: string;
  /** Book-relative path the text belongs to. */
  path: string;
  text: string;
};

/**
 * Safety net for unsaved editor text. When an editor closes with unsaved
 * changes it normally saves them; if that save is impossible (an agent or a
 * chapter change has the book locked) or fails, the text is kept here and
 * the Manuscript shows it with Copy text / Save again, so it never vanishes.
 */
type UnsavedTextState = {
  items: UnsavedText[];
  keep: (bookSlug: string, path: string, text: string) => void;
  dismiss: (id: number) => void;
};

let nextId = 1;

export const useUnsavedTextStore = create<UnsavedTextState>((set) => ({
  items: [],
  keep: (bookSlug, path, text) =>
    set((s) => ({
      // One entry per file — the newest text wins.
      items: [...s.items.filter((i) => !(i.bookSlug === bookSlug && i.path === path)), { id: nextId++, bookSlug, path, text }],
    })),
  dismiss: (id) => set((s) => ({ items: s.items.filter((i) => i.id !== id) })),
}));
