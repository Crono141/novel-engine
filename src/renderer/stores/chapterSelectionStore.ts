import { create } from 'zustand';
import type { SelectedPassage } from '@domain/selectedPassage';

/** A passage held for the Workspace chat: it goes to the agent with the next message. */
export type HeldPassage = SelectedPassage & { bookSlug: string };

/**
 * The passage the writer last selected in the Workspace's chapter pane
 * (or carried over from the Manuscript with "Ask in Workspace"). Held — not
 * read live from the page — because clicking into the chat box to type moves
 * the browser's selection away from the chapter.
 */
type ChapterSelectionState = {
  held: HeldPassage | null;
  /** A chapter the Workspace pane should switch to (Ask in Workspace). */
  focus: { bookSlug: string; slug: string; seq: number } | null;
  hold: (passage: HeldPassage) => void;
  clear: () => void;
  focusChapter: (bookSlug: string, slug: string) => void;
};

export const useChapterSelectionStore = create<ChapterSelectionState>((set) => ({
  held: null,
  focus: null,
  hold: (passage) => set({ held: passage }),
  clear: () => set({ held: null }),
  focusChapter: (bookSlug, slug) => set((s) => ({ focus: { bookSlug, slug, seq: (s.focus?.seq ?? 0) + 1 } })),
}));
