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
  /** The passage sent with the message being answered: stays highlighted until the reply has arrived. */
  sent: HeldPassage | null;
  /** A chapter the Workspace pane should switch to (Ask in Workspace). */
  focus: { bookSlug: string; slug: string; seq: number } | null;
  hold: (passage: HeldPassage) => void;
  /** Stop holding a passage for the next message (the one awaiting a reply stays highlighted). */
  clear: () => void;
  /** The held passage was sent: keep it highlighted while the reply comes in. */
  markSent: () => void;
  /** The reply to `passage` has arrived (or failed): let its highlight go. */
  replyArrived: (passage: HeldPassage) => void;
  /** Another chapter or book: nothing here applies any more. */
  forget: () => void;
  focusChapter: (bookSlug: string, slug: string) => void;
};

export const useChapterSelectionStore = create<ChapterSelectionState>((set) => ({
  held: null,
  sent: null,
  focus: null,
  hold: (passage) => set({ held: passage, sent: null }),
  clear: () => set({ held: null }),
  markSent: () => set((s) => ({ sent: s.held, held: null })),
  replyArrived: (passage) => set((s) => (s.sent === passage ? { sent: null } : {})),
  forget: () => set({ held: null, sent: null }),
  focusChapter: (bookSlug, slug) => set((s) => ({ focus: { bookSlug, slug, seq: (s.focus?.seq ?? 0) + 1 } })),
}));
