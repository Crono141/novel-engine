import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { EditorContent, useEditor, type Editor } from '@tiptap/react';
import { EditorState } from '@tiptap/pm/state';
import { Node as PMNode } from '@tiptap/pm/model';
import { useBookStore } from '../../stores/bookStore';
import { PROSE_CLASS } from '../common/ProseViewer';
import { VersionHistoryPanel } from '../Files/VersionHistoryPanel';
import { editorExtensions } from '../../editor/editorExtensions';
import { parseMarkdown, serializeMarkdown, SourceMap, type ParsedMarkdown } from '../../editor/markdownDoc';
import { EditorToolbar } from './EditorToolbar';
import { RibbonHeader, type RibbonHost } from './ribbon';
import { proseFindAdapter, type FindAdapter, type TiptapLike } from '../../util/find';
import { useUnsavedTextStore } from '../../stores/unsavedTextStore';

/** Lets the Manuscript view carry unsaved work across an Editor ⇄ RAW switch. */
export type EditorApi = {
  getMarkdown: () => string;
  isDirty: () => boolean;
  /**
   * Save unsaved work through the editor itself (clears its dirty flag).
   * Resolves when there's nothing to save or the save succeeded; rejects when
   * the work couldn't be saved (write failed, or the editor is read-only).
   */
  save: () => Promise<void>;
  /** Find (and replace) in this editor's text; null until it's ready. */
  findAdapter?: () => FindAdapter | null;
};

type WysiwygEditorProps = {
  filePath: string;
  initialContent: string;
  onSave: (content: string) => Promise<void>;
  onClose: () => void;
  /** Read-only while an agent is writing this book. */
  disabled?: boolean;
  onApi?: (api: EditorApi | null) => void;
  /**
   * The on-disk text the content is based on, when it differs from
   * initialContent (unsaved work carried over from the other editor): the
   * editor then starts with unsaved changes, so they're saved or kept.
   */
  baseContent?: string;
  /** After reverting to an older version from the history panel (the new file content). */
  onReverted?: (content: string) => void;
} & RibbonHost;

function countWords(doc: PMNode): number {
  return doc.textBetween(0, doc.content.size, ' ', ' ').split(/\s+/).filter((w) => w.length > 0).length;
}

/**
 * What-you-see-is-what-you-get editor for chapter Markdown. Untouched
 * paragraphs are saved exactly as they were; see editor/markdownDoc.ts.
 */
export function WysiwygEditor({
  filePath,
  initialContent,
  onSave,
  onClose,
  disabled = false,
  onApi,
  baseContent,
  onReverted,
  ribbonSlot,
  topInset = 0,
  layout,
  leading,
}: WysiwygEditorProps): React.ReactElement {
  const host: RibbonHost = { ribbonSlot };
  const { activeSlug } = useBookStore();
  /**
   * Where this editor's text belongs, captured when it opened: the book (a book
   * switch unmounts it after activeSlug has already changed) and the file
   * content the text is based on (updated on every successful save).
   */
  const originRef = useRef({ bookSlug: activeSlug, base: baseContent ?? initialContent });
  const startsDirty = baseContent !== undefined && baseContent !== initialContent;
  const parsedRef = useRef<ParsedMarkdown>(parseMarkdown(initialContent));
  const sourceRef = useRef<SourceMap | null>(null);
  const docRef = useRef<PMNode | null>(null);
  const dirtyRef = useRef(startsDirty);
  const [dirty, setDirtyState] = useState(startsDirty);
  const [wordCount, setWordCount] = useState(0);
  const [saveStatus, setSaveStatus] = useState<'idle' | 'saving' | 'saved'>('idle');
  const [showHistory, setShowHistory] = useState(false);
  const saveTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** Whether the current mouse press started in the margin (see the scroll area's onClick). */
  const marginPressRef = useRef(false);

  const setDirty = (value: boolean): void => {
    dirtyRef.current = value;
    setDirtyState(value);
  };

  const getMarkdown = useCallback((): string => {
    const doc = docRef.current;
    if (!doc || !sourceRef.current) return initialContent;
    return serializeMarkdown(doc, sourceRef.current, parsedRef.current.style);
  }, [initialContent]);

  const extensions = useMemo(() => editorExtensions(), []);
  const editor = useEditor(
    {
      extensions,
      content: parsedRef.current.doc,
      editable: !disabled,
      editorProps: {
        attributes: {
          // pre-wrap, not ProseMirror's break-spaces: lines wrap exactly as in the Reader.
          class: `${PROSE_CLASS} ${layout?.widthClass ?? 'max-w-[68ch]'} min-h-full outline-none !whitespace-pre-wrap`,
          spellcheck: 'true',
          'aria-label': 'Chapter editor',
          'data-prose-root': 'true',
        },
      },
      onCreate: ({ editor: e }) => {
        docRef.current = e.state.doc;
        sourceRef.current = new SourceMap(parsedRef.current, e.state.doc);
        setWordCount(countWords(e.state.doc));
      },
      onUpdate: ({ editor: e, transaction }) => {
        docRef.current = e.state.doc;
        if (transaction.docChanged) setDirty(true);
        setWordCount(countWords(e.state.doc));
      },
    },
    [],
  );

  /** Replace the document (e.g. after a version revert) with a fresh undo history. */
  const loadMarkdown = useCallback(
    (markdown: string) => {
      if (!editor) return;
      const parsed = parseMarkdown(markdown);
      const doc = PMNode.fromJSON(editor.schema, parsed.doc);
      editor.view.updateState(EditorState.create({ doc, plugins: editor.state.plugins }));
      parsedRef.current = parsed;
      docRef.current = doc;
      sourceRef.current = new SourceMap(parsed, doc);
      setWordCount(countWords(doc));
      setDirty(false);
    },
    [editor],
  );

  useEffect(() => {
    editor?.setEditable(!disabled);
  }, [editor, disabled]);

  const saveRef = useRef<() => Promise<boolean>>(async () => true);
  /** One find adapter per editor instance (it keeps the matches between calls). */
  const findAdapterRef = useRef<() => FindAdapter | null>(() => null);

  useEffect(() => {
    onApi?.({
      getMarkdown,
      isDirty: () => dirtyRef.current,
      save: async () => {
        if (!(await saveRef.current())) throw new Error(`Couldn't save your changes to ${filePath}.`);
      },
      findAdapter: () => findAdapterRef.current(),
    });
    return () => onApi?.(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onApi, getMarkdown]);

  /** True when everything is saved (or nothing needed saving); false when unsaved work remains. */
  const handleSave = useCallback(async (): Promise<boolean> => {
    if (!dirtyRef.current) return true;
    if (disabled) return false;
    setSaveStatus('saving');
    try {
      const markdown = getMarkdown();
      await onSave(markdown);
      originRef.current.base = markdown;
      // Anything typed while the save was in flight is still unsaved.
      setDirty(getMarkdown() !== markdown);
      setSaveStatus('saved');
      if (saveTimeoutRef.current) clearTimeout(saveTimeoutRef.current);
      saveTimeoutRef.current = setTimeout(() => setSaveStatus('idle'), 2000);
      return true;
    } catch (err) {
      console.error('Failed to save file:', err);
      setSaveStatus('idle');
      return false;
    }
  }, [disabled, getMarkdown, onSave]);
  saveRef.current = handleSave;

  // Ctrl/Cmd+S
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent): void => {
      if ((e.metaKey || e.ctrlKey) && e.key === 's') {
        e.preventDefault();
        void handleSave();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleSave]);

  // Save unsaved work when leaving (never while disabled: an agent is writing).
  const latest = useRef({ onSave, disabled, getMarkdown });
  latest.current = { onSave, disabled, getMarkdown };
  useEffect(
    () => () => {
      if (saveTimeoutRef.current) clearTimeout(saveTimeoutRef.current);
      const { onSave: save, disabled: isDisabled, getMarkdown: markdown } = latest.current;
      if (!dirtyRef.current) return;
      const text = markdown();
      const { bookSlug, base } = originRef.current;
      const keep = (): void => void useUnsavedTextStore.getState().keep(bookSlug, filePath, text, base);
      if (isDisabled) {
        keep(); // can't save while the book is locked — keep the text rather than lose it
        return;
      }
      save(text).catch((err: unknown) => {
        console.error('Auto-save failed:', err);
        keep();
      });
    },
    [],
  );

  const fileName = filePath.split('/').pop() ?? filePath;

  // The text stays put while the ribbon above it changes height (it opens,
  // a banner comes or goes): the room above the text changes by the same
  // amount as the scroll position. And keep the caret clear of the ribbon.
  const scrollRootRef = useRef<HTMLDivElement>(null);
  const insetRef = useRef(0);
  useLayoutEffect(() => {
    const el = scrollRootRef.current;
    const delta = topInset - insetRef.current;
    insetRef.current = topInset;
    if (el && delta !== 0) el.scrollTop += delta;
  }, [topInset]);
  useEffect(() => {
    let adapter: FindAdapter | null = null;
    findAdapterRef.current = () => {
      if (!editor || editor.isDestroyed || !scrollRootRef.current) return null;
      adapter ??= proseFindAdapter(editor.view.dom, scrollRootRef.current, { editor: editor as unknown as TiptapLike });
      return adapter;
    };
    return () => {
      adapter?.clear();
      findAdapterRef.current = () => null;
    };
  }, [editor]);
  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    const margin = { top: topInset + 24, bottom: 24, left: 0, right: 0 };
    editor.view.setProps({ scrollMargin: margin, scrollThreshold: margin });
  }, [editor, topInset]);

  return (
    <div className="flex h-full min-h-0 flex-col">
      <RibbonHeader host={host}>
      <div className="flex shrink-0 items-center justify-between border-b border-ne-line-soft px-6 py-2">
        <div className="flex items-center gap-2 text-sm text-ne-ink-dim">
          <span className="font-medium text-ne-ink">{fileName}</span>
          {dirty && (
            <span className="text-ne-forge" title="Unsaved changes">
              ●
            </span>
          )}
        </div>
        <div className="flex items-center gap-2">
          <span className="text-xs text-ne-ink-faint">{wordCount.toLocaleString()} words</span>
          <button
            onClick={() => void handleSave()}
            disabled={disabled || !dirty || saveStatus === 'saving'}
            className="rounded bg-ne-brass px-3 py-1 text-xs font-medium text-ne-bg0 transition-colors hover:bg-ne-brass-hi disabled:cursor-not-allowed disabled:opacity-50"
          >
            {saveStatus === 'saving' ? 'Saving...' : saveStatus === 'saved' ? 'Saved ✓' : 'Save'}
          </button>
          <button
            onClick={() => setShowHistory(!showHistory)}
            className={`rounded px-2.5 py-1 text-xs transition-colors ${
              showHistory ? 'border border-ne-brass/60 bg-ne-brass-dim text-ne-ink' : 'border border-ne-line bg-ne-bg2 text-ne-ink-dim hover:text-ne-ink'
            }`}
            title="Version history"
          >
            History
          </button>
          <button onClick={onClose} className="rounded bg-ne-bg2 px-3 py-1 text-xs text-ne-ink-dim transition-colors hover:text-ne-ink">
            Close
          </button>
        </div>
      </div>

      {editor && <EditorToolbar editor={editor} disabled={disabled} />}
      </RibbonHeader>

      <div className="flex min-h-0 flex-1 overflow-hidden">
        <div
          ref={scrollRootRef}
          data-scroll-root
          data-scroll-inset={topInset}
          style={{ paddingTop: (layout?.padTop ?? 48) + topInset, scrollPaddingTop: topInset + 16 }}
          className={`min-h-0 overflow-y-auto ${layout?.padClass ?? 'px-10 pb-24'} ${showHistory ? 'w-1/2' : 'flex-1'} ${disabled ? 'opacity-60' : ''}`}
          onMouseDown={(e) => {
            marginPressRef.current = e.target === e.currentTarget;
          }}
          onClick={(e) => {
            // A plain click in the margin puts the caret at the nearest text
            // (below the last paragraph: the end). Only a real margin click —
            // a drag-selection that ends in the margin also fires a click
            // here, and must keep its selection and scroll position.
            const pressedInMargin = marginPressRef.current;
            marginPressRef.current = false;
            if (!editor || e.target !== e.currentTarget || !pressedInMargin) return;
            if (!editor.state.selection.empty) return;
            const domSelection = window.getSelection();
            if (domSelection && !domSelection.isCollapsed) return;
            placeCaretNear(editor, e.clientX, e.clientY);
          }}
        >
          {leading}
          <EditorContent editor={editor} className="h-full" />
        </div>
        {showHistory && activeSlug && (
          <div className="w-1/2 border-l border-ne-line" style={{ paddingTop: topInset }}>
            <VersionHistoryPanel
              bookSlug={activeSlug}
              filePath={filePath}
              onClose={() => setShowHistory(false)}
              onReverted={() => {
                window.novelEngine.files
                  .read(activeSlug, filePath)
                  .then((reverted) => {
                    loadMarkdown(reverted);
                    originRef.current.base = reverted;
                    onReverted?.(reverted);
                  })
                  .catch((err: unknown) => console.error('Failed to reload after revert:', err));
              }}
            />
          </div>
        )}
      </div>
    </div>
  );
}

/** Put the caret at the text position nearest to a point (clamped into the text column). */
function placeCaretNear(editor: Editor, clientX: number, clientY: number): void {
  const box = (editor.view.dom as HTMLElement).getBoundingClientRect();
  const x = Math.min(Math.max(clientX, box.left + 1), box.right - 1);
  const y = Math.min(Math.max(clientY, box.top + 1), box.bottom - 1);
  const hit = box.width > 0 && box.height > 0 ? editor.view.posAtCoords({ left: x, top: y }) : null;
  if (hit) editor.chain().focus().setTextSelection(hit.pos).run();
  else editor.commands.focus('end');
}
