import { useCallback, useEffect, useRef, useState } from 'react';
import { FindBar, type FindMemory } from './FindBar';
import { proseFindAdapter, type FindAdapter, type FindStart } from '../../util/find';
import type { BookFileEditorHandle, EditorSurface } from './BookFileEditor';

type Options = {
  /** The element holding the chapter views (Reader / Editor / RAW). */
  viewRef: React.RefObject<HTMLElement | null>;
  surface: EditorSurface;
  mode: 'reader' | 'editor' | 'raw';
  /** Changes when the text on screen is a different file or view. */
  targetKey: string;
  editorRef: React.RefObject<BookFileEditorHandle | null>;
  onSearchBook?: (query: string) => void;
};

/**
 * Selected text in `view` to search for (one line, not too long), and where
 * the selection starts (the search starts from there).
 */
function selectionIn(view: HTMLElement): { text: string; at: FindStart | null } {
  const active = document.activeElement;
  let text = '';
  let at: FindStart | null = null;
  if (active instanceof HTMLTextAreaElement && view.contains(active)) {
    text = active.value.slice(active.selectionStart, active.selectionEnd);
    at = { textOffset: active.selectionStart };
  } else {
    const selection = window.getSelection();
    if (selection && selection.rangeCount > 0 && selection.anchorNode && view.contains(selection.anchorNode)) {
      text = selection.isCollapsed ? '' : selection.toString();
      const range = selection.getRangeAt(0);
      at = { node: range.startContainer, offset: range.startOffset };
    }
  }
  text = text.trim();
  return { text: text && !text.includes('\n') && text.length <= 200 ? text : '', at };
}

/**
 * Ctrl+F (find) and Ctrl+H (find and replace) for a chapter view. Returns the
 * find bar to float over the Reader (`overlay`), or to put in the editor's
 * header ribbon (`ribbonBar`).
 *
 * Which view gets it: on the Manuscript screen, the chapter (unless you're
 * typing in another box); in the Workspace, only when your last click or
 * focus was in the chapter pane — Ctrl+F from the chat box isn't for it.
 */
export function useChapterFind({ viewRef, surface, mode, targetKey, editorRef, onSearchBook }: Options): {
  overlay: React.ReactNode;
  ribbonBar: React.ReactNode;
} {
  const [open, setOpen] = useState(false);
  const [request, setRequest] = useState<{ seq: number; seed: string; at: FindStart | null; replace: boolean }>({ seq: 0, seed: '', at: null, replace: false });
  const memory = useRef<FindMemory>({ query: '', caseSensitive: false, showReplace: false, replacement: '', focusedSeq: 0, index: 0, count: 0 }).current;
  const lastInsideRef = useRef(false);
  const modeRef = useRef(mode);
  modeRef.current = mode;

  useEffect(() => {
    const note = (e: Event): void => {
      const view = viewRef.current;
      lastInsideRef.current = Boolean(view && e.target instanceof Node && view.contains(e.target));
    };
    document.addEventListener('pointerdown', note, true);
    document.addEventListener('focusin', note, true);
    return () => {
      document.removeEventListener('pointerdown', note, true);
      document.removeEventListener('focusin', note, true);
    };
  }, [viewRef]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey) return;
      const key = e.key.toLowerCase();
      if (key !== 'f' && key !== 'h') return;
      const view = viewRef.current;
      if (!view || !view.isConnected || view.closest('.hidden')) return; // not on screen (screens are hidden, not unmounted)
      const active = document.activeElement as HTMLElement | null;
      const focusInside = Boolean(active && view.contains(active));
      // Beside the chat (Workspace, Explorer), only when you're working in this pane.
      if (surface !== 'manuscript') {
        if (!focusInside && !lastInsideRef.current) return;
      } else if (!focusInside && active && (active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement || active.isContentEditable)) {
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      const { text, at } = selectionIn(view);
      setOpen(true);
      setRequest((r) => ({ seq: r.seq + 1, seed: text, at, replace: key === 'h' }));
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [viewRef, surface]);

  // The Reader's adapter is made here (one per rendered text); the editors make their own.
  const overlayRef = useRef<HTMLDivElement>(null);
  const readerRef = useRef<{ root: Element; adapter: FindAdapter } | null>(null);
  const getAdapter = useCallback((): FindAdapter | null => {
    if (modeRef.current !== 'reader') return editorRef.current?.findAdapter() ?? null;
    const root = viewRef.current?.querySelector('[data-prose-root]');
    const scroller = root?.closest<HTMLElement>('[data-scroll-root], .overflow-y-auto');
    if (!root || !scroller) return null;
    if (readerRef.current?.root !== root) {
      readerRef.current = { root, adapter: proseFindAdapter(root, scroller, { covered: () => overlayRef.current?.offsetHeight ?? 0 }) };
    }
    return readerRef.current.adapter;
  }, [editorRef, viewRef]);

  const close = useCallback(() => setOpen(false), []);

  const bar = open ? (
    <FindBar
      memory={memory}
      getAdapter={getAdapter}
      targetKey={`${targetKey}:${mode}`}
      focusSeq={request.seq}
      seedQuery={request.seed}
      seedAt={request.at}
      replaceRequested={request.replace}
      onSearchBook={onSearchBook}
      onClose={close}
    />
  ) : null;

  return {
    overlay:
      bar && mode === 'reader' ? (
        <div ref={overlayRef} className="ne-ribbon-in absolute inset-x-0 top-0 z-20 shadow-[0_6px_14px_-8px_rgba(0,0,0,0.45)]">
          {bar}
        </div>
      ) : null,
    ribbonBar: mode !== 'reader' ? bar : null,
  };
}
