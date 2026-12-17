import { create } from 'zustand';
import type { MarkupComment } from '@domain/markup';

/** Markup waiting in the Workspace to be sent to the open chat (Discuss or Revise). */
export type PendingMarkupSend = { bookSlug: string; chapterSlug: string; chapterTitle: string };

const keyOf = (bookSlug: string, chapterSlug: string): string => `${bookSlug}\u0000${chapterSlug}`;

/**
 * The author's comments per chapter (markup.json), shared by the Manuscript
 * (where they're made) and the Workspace (where they're sent from), so both
 * always see the same list. Every change is written straight to disk.
 */
type MarkupState = {
  byChapter: Record<string, MarkupComment[]>;
  pendingSend: PendingMarkupSend | null;
  comments: (bookSlug: string, chapterSlug: string) => MarkupComment[] | undefined;
  /** Read a chapter's comments from disk (again). */
  load: (bookSlug: string, chapterSlug: string) => Promise<MarkupComment[]>;
  /** Replace a chapter's comments and save them. */
  save: (bookSlug: string, chapterSlug: string, comments: MarkupComment[]) => Promise<void>;
  setPendingSend: (pending: PendingMarkupSend | null) => void;
};

export const useMarkupStore = create<MarkupState>((set, get) => ({
  byChapter: {},
  pendingSend: null,
  comments: (bookSlug, chapterSlug) => get().byChapter[keyOf(bookSlug, chapterSlug)],
  load: async (bookSlug, chapterSlug) => {
    const { comments } = await window.novelEngine.markup.load(bookSlug, chapterSlug);
    set((s) => ({ byChapter: { ...s.byChapter, [keyOf(bookSlug, chapterSlug)]: comments } }));
    return comments;
  },
  save: async (bookSlug, chapterSlug, comments) => {
    set((s) => ({ byChapter: { ...s.byChapter, [keyOf(bookSlug, chapterSlug)]: comments } }));
    await window.novelEngine.markup.save(bookSlug, chapterSlug, { comments });
  },
  setPendingSend: (pending) => set({ pendingSend: pending }),
}));

/** A chapter's comments (loaded on first use; undefined until then). */
export function useChapterComments(bookSlug: string, chapterSlug: string | null): MarkupComment[] | undefined {
  return useMarkupStore((s) => (chapterSlug ? s.byChapter[keyOf(bookSlug, chapterSlug)] : undefined));
}
