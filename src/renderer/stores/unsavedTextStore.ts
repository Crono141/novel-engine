import { create } from 'zustand';
import type { KeptText } from '@domain/types';

/** Kept text as the banner shows it. `recoveryFile` is '' if even writing the recovery file failed. */
export type UnsavedText = KeptText;

/**
 * Safety net for unsaved editor text. When an editor closes with unsaved
 * changes it normally saves them; if that's impossible (the book is locked)
 * or fails, the text is written at once to a recovery file in the app's data
 * folder (main process) and listed here — so it survives restarts and the
 * Manuscript can offer Copy text / Save again / Save as a copy.
 */
type UnsavedTextState = {
  items: UnsavedText[];
  loaded: boolean;
  /** Load kept text from disk (once per session). */
  load: () => Promise<void>;
  /**
   * Keep `text` for `path` in `bookSlug`. `baseContent` is the file content
   * the editor had loaded or last saved — Save again only overwrites the file
   * if it still matches.
   */
  keep: (bookSlug: string, path: string, text: string, baseContent: string) => Promise<void>;
  /** Discard for good (deletes the recovery file). */
  dismiss: (id: string) => Promise<void>;
  /** Forget an item that was saved back (its recovery file is already gone). */
  forget: (id: string) => void;
};

let memoryId = 0;

export const useUnsavedTextStore = create<UnsavedTextState>((set, get) => ({
  items: [],
  loaded: false,

  load: async () => {
    if (get().loaded) return;
    try {
      const onDisk = await window.novelEngine.unsaved.list();
      set((s) => ({ loaded: true, items: [...onDisk, ...s.items.filter((i) => !onDisk.some((d) => d.id === i.id))] }));
    } catch (err) {
      console.error('Could not load kept text:', err);
    }
  },

  keep: async (bookSlug, path, text, baseContent) => {
    // Already kept (e.g. saved for recovery before an agent turn, then again when the editor closed).
    if (get().items.some((i) => i.bookSlug === bookSlug && i.path === path && i.text === text)) return;
    try {
      const kept = await window.novelEngine.unsaved.keep(bookSlug, path, text, baseContent);
      set((s) => ({ items: [...s.items, kept] }));
    } catch (err) {
      // Couldn't even write the recovery file — hold it in memory so the writer can still copy it.
      console.error('Could not write kept text to disk:', err);
      set((s) => ({
        items: [
          ...s.items,
          { id: `memory-${++memoryId}`, bookSlug, path, text, keptAt: new Date().toISOString(), recoveryFile: '' },
        ],
      }));
    }
  },

  dismiss: async (id) => {
    if (!id.startsWith('memory-')) await window.novelEngine.unsaved.discard(id);
    set((s) => ({ items: s.items.filter((i) => i.id !== id) }));
  },

  forget: (id) => set((s) => ({ items: s.items.filter((i) => i.id !== id) })),
}));
