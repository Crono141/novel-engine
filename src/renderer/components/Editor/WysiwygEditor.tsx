import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { EditorContent, useEditor } from '@tiptap/react';
import { EditorState } from '@tiptap/pm/state';
import { Node as PMNode } from '@tiptap/pm/model';
import { useBookStore } from '../../stores/bookStore';
import { PROSE_CLASS } from '../common/ProseViewer';
import { VersionHistoryPanel } from '../Files/VersionHistoryPanel';
import { editorExtensions } from '../../editor/editorExtensions';
import { parseMarkdown, serializeMarkdown, SourceMap, type ParsedMarkdown } from '../../editor/markdownDoc';
import { EditorToolbar } from './EditorToolbar';

/** Lets the Manuscript view carry unsaved work across an Editor ⇄ RAW switch. */
export type EditorApi = {
  getMarkdown: () => string;
  isDirty: () => boolean;
  /** Save unsaved work through the editor itself (clears its dirty flag); no-op when clean or read-only. */
  save: () => Promise<void>;
};

type WysiwygEditorProps = {
  filePath: string;
  initialContent: string;
  onSave: (content: string) => Promise<void>;
  onClose: () => void;
  /** Read-only while an agent is writing this book. */
  disabled?: boolean;
  onApi?: (api: EditorApi | null) => void;
};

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
}: WysiwygEditorProps): React.ReactElement {
  const { activeSlug } = useBookStore();
  const parsedRef = useRef<ParsedMarkdown>(parseMarkdown(initialContent));
  const sourceRef = useRef<SourceMap | null>(null);
  const docRef = useRef<PMNode | null>(null);
  const dirtyRef = useRef(false);
  const [dirty, setDirtyState] = useState(false);
  const [wordCount, setWordCount] = useState(0);
  const [saveStatus, setSaveStatus] = useState<'idle' | 'saving' | 'saved'>('idle');
  const [showHistory, setShowHistory] = useState(false);
  const saveTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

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
          class: `${PROSE_CLASS} max-w-[68ch] min-h-full outline-none`,
          spellcheck: 'true',
          'aria-label': 'Chapter editor',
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

  const saveRef = useRef<() => Promise<void>>(async () => undefined);

  useEffect(() => {
    onApi?.({ getMarkdown, isDirty: () => dirtyRef.current, save: () => saveRef.current() });
    return () => onApi?.(null);
  }, [onApi, getMarkdown]);

  const handleSave = useCallback(async () => {
    if (disabled || !dirtyRef.current) return;
    setSaveStatus('saving');
    try {
      await onSave(getMarkdown());
      setDirty(false);
      setSaveStatus('saved');
      if (saveTimeoutRef.current) clearTimeout(saveTimeoutRef.current);
      saveTimeoutRef.current = setTimeout(() => setSaveStatus('idle'), 2000);
    } catch (err) {
      console.error('Failed to save file:', err);
      setSaveStatus('idle');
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
      if (!isDisabled && dirtyRef.current) {
        save(markdown()).catch((err: unknown) => console.error('Auto-save failed:', err));
      }
    },
    [],
  );

  const fileName = filePath.split('/').pop() ?? filePath;

  return (
    <div className="flex h-full min-h-0 flex-col">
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

      <div className="flex min-h-0 flex-1 overflow-hidden">
        <div
          className={`min-h-0 overflow-y-auto px-10 py-12 pb-24 ${showHistory ? 'w-1/2' : 'flex-1'} ${disabled ? 'opacity-60' : ''}`}
          onClick={(e) => {
            // Clicking the margin below the text puts the caret at the end.
            if (e.target === e.currentTarget) editor?.commands.focus('end');
          }}
        >
          <EditorContent editor={editor} className="h-full" />
        </div>
        {showHistory && activeSlug && (
          <div className="w-1/2 border-l border-ne-line">
            <VersionHistoryPanel
              bookSlug={activeSlug}
              filePath={filePath}
              onClose={() => setShowHistory(false)}
              onReverted={() => {
                window.novelEngine.files
                  .read(activeSlug, filePath)
                  .then(loadMarkdown)
                  .catch((err: unknown) => console.error('Failed to reload after revert:', err));
              }}
            />
          </div>
        )}
      </div>
    </div>
  );
}
