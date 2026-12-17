import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { placeComments, type MarkupComment, type PlacedComment } from '@domain/markup';
import { useChapterComments, useMarkupStore } from '../../stores/markupStore';
import { paintMarkup, proseText, quoteAt, rangeFor, spanOfRange, type ProseText } from '../../util/markupRanges';

/** A comment being written: on a passage, or (quote '') on the whole chapter. */
export type MarkupDraft = { quote: string; before: string; after: string; range: Range | null };

export type MarkupApi = {
  /** The chapter's comments in reading order, with whether each passage is still there. */
  placed: PlacedComment[];
  count: number;
  activeId: string | null;
  setActive: (id: string | null) => void;
  /** Bring a comment's passage into view (and make it the active one). */
  reveal: (id: string) => void;
  draft: MarkupDraft | null;
  /** Start a comment on the passage selected in the chapter; false if nothing there is selected. */
  commentOnSelection: () => boolean;
  commentOnChapter: () => void;
  cancelDraft: () => void;
  saveDraft: (note: string) => Promise<void>;
  editNote: (id: string, note: string) => Promise<void>;
  clear: (id: string) => Promise<void>;
  clearAll: () => Promise<void>;
};

/**
 * Markup for the chapter on screen: loads its comments, finds and highlights
 * their passages in the Reader or Editor (again whenever the text changes),
 * and makes, edits and clears comments. Highlights only while `showing`.
 */
export function useMarkup(params: {
  viewRef: React.RefObject<HTMLElement | null>;
  bookSlug: string;
  chapterSlug: string | null;
  showing: boolean;
  /** Ctrl+Alt+M comments on the selection while this is true (the view is on screen and can show markup). */
  shortcut?: boolean;
  /** Turn the view's markup on (the shortcut was used while it was off). */
  turnOn?: () => void;
  /** A comment was added (the passage it was on was selected; the view may let that selection go). */
  onCommentAdded?: () => void;
}): MarkupApi {
  const { viewRef, bookSlug, chapterSlug, showing } = params;
  const owner = useId();
  const comments = useChapterComments(bookSlug, chapterSlug);
  const [placed, setPlaced] = useState<PlacedComment[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [draft, setDraft] = useState<MarkupDraft | null>(null);
  const rangesRef = useRef<Map<string, Range>>(new Map());
  const proseRef = useRef<ProseText | null>(null);

  // Load the chapter's comments (each time it's opened: they may have been sent meanwhile).
  useEffect(() => {
    setActiveId(null);
    setDraft(null);
    if (!bookSlug || !chapterSlug) return;
    useMarkupStore.getState().load(bookSlug, chapterSlug).catch((err) => console.warn('[markup] load failed:', err));
  }, [bookSlug, chapterSlug]);

  const root = useCallback((): Element | null => viewRef.current?.querySelector('[data-prose-root]') ?? null, [viewRef]);

  // Find every passage in the text on screen (again on every change to it), and paint.
  const activeRef = useRef<string | null>(null);
  activeRef.current = activeId;
  const draftRef = useRef<MarkupDraft | null>(null);
  draftRef.current = draft;
  const repaint = useCallback(() => {
    const list = comments ?? [];
    const prose = root();
    if (!prose) {
      proseRef.current = null;
      rangesRef.current = new Map();
      setPlaced(placeComments('', list).map((p) => ({ ...p, changed: false })));
      paintMarkup(owner, [], null);
      return;
    }
    const text = proseText(prose);
    proseRef.current = text;
    const next = placeComments(text.text, list);
    const ranges = new Map<string, Range>();
    for (const p of next) {
      const r = p.at ? rangeFor(text, p.at) : null;
      if (r) ranges.set(p.comment.id, r);
    }
    rangesRef.current = ranges;
    setPlaced(next);
    if (!showing) {
      paintMarkup(owner, [], null);
      return;
    }
    const draftRange = draftRef.current?.range ?? null;
    const active = draftRange ?? (activeRef.current ? ranges.get(activeRef.current) ?? null : null);
    paintMarkup(owner, [...ranges.values(), ...(draftRange ? [draftRange] : [])], active);
  }, [comments, root, showing, owner]);

  useEffect(() => {
    repaint();
  }, [repaint, activeId, draft]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view || typeof MutationObserver === 'undefined') return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const observer = new MutationObserver(() => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        // A draft's range belongs to the old text: let it go if its words are gone.
        const d = draftRef.current;
        if (d?.range && !root()?.contains(d.range.startContainer)) setDraft({ ...d, range: null });
        repaint();
      }, 120);
    });
    observer.observe(view, { childList: true, subtree: true, characterData: true });
    return () => {
      observer.disconnect();
      if (timer) clearTimeout(timer);
    };
  }, [viewRef, repaint, root]);

  useEffect(() => () => paintMarkup(owner, [], null), [owner]);

  // A click on a commented passage shows its comment.
  useEffect(() => {
    const view = viewRef.current;
    if (!view || !showing) return;
    const onClick = (): void => {
      const selection = window.getSelection();
      if (!selection || !selection.isCollapsed || !selection.anchorNode) return;
      for (const [id, range] of rangesRef.current) {
        if (range.isPointInRange(selection.anchorNode, selection.anchorOffset)) {
          setActiveId(id);
          return;
        }
      }
    };
    view.addEventListener('click', onClick);
    return () => view.removeEventListener('click', onClick);
  }, [viewRef, showing]);

  const save = useCallback(
    async (next: MarkupComment[]) => {
      if (!bookSlug || !chapterSlug) return;
      await useMarkupStore.getState().save(bookSlug, chapterSlug, next);
    },
    [bookSlug, chapterSlug],
  );

  const commentOnSelection = useCallback((): boolean => {
    const prose = root();
    const selection = window.getSelection();
    if (!prose || !selection || selection.isCollapsed || selection.rangeCount === 0) return false;
    const range = selection.getRangeAt(0);
    if (!prose.contains(range.startContainer) || !prose.contains(range.endContainer)) return false;
    const text = proseRef.current ?? proseText(prose);
    const span = spanOfRange(text, range);
    if (!span) return false;
    setActiveId(null);
    setDraft({ ...quoteAt(text, span), range: rangeFor(text, span) });
    return true;
  }, [root]);

  // Ctrl+Alt+M: comment on the selected passage (turning markup on).
  const commentRef = useRef(commentOnSelection);
  commentRef.current = commentOnSelection;
  const turnOnRef = useRef(params.turnOn);
  turnOnRef.current = params.turnOn;
  useEffect(() => {
    if (!params.shortcut) return;
    const onKeyDown = (e: KeyboardEvent): void => {
      if (!(e.ctrlKey || e.metaKey) || !e.altKey || e.key.toLowerCase() !== 'm') return;
      e.preventDefault();
      turnOnRef.current?.();
      commentRef.current();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [params.shortcut]);

  const onAddedRef = useRef(params.onCommentAdded);
  onAddedRef.current = params.onCommentAdded;

  const reveal = useCallback((id: string) => {
    setActiveId(id);
    const range = rangesRef.current.get(id);
    const el = range?.startContainer.parentElement;
    el?.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
  }, []);

  const list = useMemo(() => comments ?? [], [comments]);

  return {
    placed,
    count: list.length,
    activeId,
    setActive: setActiveId,
    reveal,
    draft,
    commentOnSelection,
    commentOnChapter: () => {
      setActiveId(null);
      setDraft({ quote: '', before: '', after: '', range: null });
    },
    cancelDraft: () => setDraft(null),
    saveDraft: async (note: string) => {
      const d = draftRef.current;
      if (!d || !note.trim()) return;
      const comment: MarkupComment = {
        id: crypto.randomUUID(),
        note: note.trim(),
        quote: d.quote,
        before: d.before,
        after: d.after,
        createdAt: new Date().toISOString(),
      };
      setDraft(null);
      if (d.quote) {
        window.getSelection()?.removeAllRanges();
        onAddedRef.current?.();
      }
      await save([...list, comment]);
      setActiveId(comment.id);
    },
    editNote: async (id, note) => {
      if (!note.trim()) return;
      await save(list.map((c) => (c.id === id ? { ...c, note: note.trim() } : c)));
    },
    clear: async (id) => {
      if (activeRef.current === id) setActiveId(null);
      await save(list.filter((c) => c.id !== id));
    },
    clearAll: async () => {
      setActiveId(null);
      await save([]);
    },
  };
}
