import { useCallback, useEffect, useRef, useState } from 'react';
import { useBookStore } from '../../../stores/bookStore';
import { FileBrowser } from '../../Files/FileBrowser';
import { Icon } from '../../common/Icon';
import { ProseViewer, useBookFile } from '../../common/ProseViewer';
import { VersionHistoryModal } from '../../common/VersionHistoryModal';
import { BookFileEditor, type BookFileEditorHandle } from '../../Editor/BookFileEditor';
import { useChapterFind } from '../../Editor/useChapterFind';
import { FindReplaceModal } from '../../Files/FindReplaceModal';
import { captureScrollAnchor, restoreScrollAnchor } from '../../../util/scrollAnchor';

type Mode = 'reader' | 'editor' | 'raw';

function formatJson(raw: string): string {
  try {
    return JSON.stringify(JSON.parse(raw), null, 2);
  } catch {
    return raw;
  }
}

function extensionOf(path: string): string {
  const name = path.split('/').pop() ?? path;
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
}

const MARKDOWN = new Set(['md', 'markdown']);
/** Plain-text files the RAW editor can edit. */
const TEXT = new Set(['md', 'markdown', 'txt', 'json', 'yaml', 'yml', 'csv']);

/** The views a file offers: Markdown gets the Editor; other text files the RAW editor only. */
function modesFor(path: string): { id: Mode; label: string }[] {
  const ext = extensionOf(path);
  if (MARKDOWN.has(ext)) {
    return [
      { id: 'reader', label: 'Reader' },
      { id: 'editor', label: 'Editor' },
      { id: 'raw', label: 'RAW' },
    ];
  }
  if (TEXT.has(ext)) {
    return [
      { id: 'reader', label: 'Reader' },
      { id: 'raw', label: 'RAW' },
    ];
  }
  return [];
}

/**
 * Full book-directory explorer: embeds FileBrowser with a breadcrumb, and
 * opens a file in the same Reader / Editor / RAW switch as the Chapter tab —
 * the editor is BookFileEditor (with all its protections), and Ctrl+F finds
 * (and replaces) in whichever view is showing.
 */
export function ExplorerTab(): React.ReactElement {
  const activeSlug = useBookStore((s) => s.activeSlug);
  const [dirPath, setDirPath] = useState('');
  const [previewPath, setPreviewPath] = useState<string | null>(null);
  const [historyPath, setHistoryPath] = useState<string | null>(null);
  const [mode, setMode] = useState<Mode>('reader');
  const editorRef = useRef<BookFileEditorHandle | null>(null);
  /** The area that shows the Reader, Editor or RAW (for keeping your place across a switch). */
  const viewRef = useRef<HTMLDivElement | null>(null);
  const [bookSearch, setBookSearch] = useState<string | null>(null);
  const find = useChapterFind({
    viewRef,
    surface: 'explorer',
    mode,
    targetKey: `${activeSlug}:${previewPath}`,
    editorRef,
    onSearchBook: setBookSearch,
  });

  // Book switch → back to the root listing.
  useEffect(() => {
    setDirPath('');
    setPreviewPath(null);
    setHistoryPath(null);
    setMode('reader');
  }, [activeSlug]);

  /** Open another file: it starts in the Reader. */
  const openFile = useCallback((path: string | null) => {
    setPreviewPath(path);
    setMode('reader');
  }, []);

  /** Switching Editor ⇄ RAW carries unsaved work across. */
  const changeMode = async (next: Mode): Promise<void> => {
    if (next === mode) return;
    const place = captureScrollAnchor(viewRef.current);
    if (mode !== 'reader' && next !== 'reader') await editorRef.current?.prepareModeSwitch();
    if (mode !== 'reader' && next === 'reader') await editorRef.current?.hideRibbon();
    setMode(next);
    restoreScrollAnchor(() => viewRef.current, place);
  };

  /** Leave the file (back to the list): the editor saves or keeps unsaved work first. */
  const backToFiles = async (): Promise<void> => {
    if (mode !== 'reader') await editorRef.current?.hideRibbon();
    openFile(null);
  };

  /** The file was renamed/moved (follow it) or archived (back to the list). */
  const handlePathChange = useCallback((next: string | null) => {
    if (next) setPreviewPath(next);
    else openFile(null);
  }, [openFile]);

  const { content, loading, error } = useBookFile(activeSlug, previewPath);

  // ── File view ──────────────────────────────────────────────────────────────
  if (previewPath) {
    const isMarkdown = MARKDOWN.has(extensionOf(previewPath));
    const isJson = extensionOf(previewPath) === 'json';
    const fileName = previewPath.split('/').pop() ?? previewPath;
    const modes = modesFor(previewPath);
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="flex shrink-0 items-center gap-2 border-b border-ne-line-soft px-3 py-2">
          <button
            onClick={() => void backToFiles()}
            title="Back to files"
            className="flex shrink-0 items-center gap-1 rounded-md border border-ne-line bg-ne-bg2 px-2 py-1 text-[11px] text-ne-ink-dim transition-colors hover:border-ne-brass/50 hover:text-ne-ink"
          >
            <Icon name="chevronRight" size={10} strokeWidth={2} className="rotate-180" />
            Files
          </button>
          <span
            className="min-w-0 flex-1 truncate font-ne-mono text-[10.5px] text-ne-ink-dim"
            title={previewPath}
          >
            {previewPath}
          </span>
          {modes.length > 0 && !error && (
            <div className="flex shrink-0 overflow-hidden rounded-[7px] border border-ne-line" role="group" aria-label="File view">
              {modes.map((option) => (
                <button
                  key={option.id}
                  onClick={() => void changeMode(option.id)}
                  aria-pressed={option.id === mode}
                  className={`px-2.5 py-1 text-[11px] transition-colors ${
                    option.id === mode ? 'bg-ne-bg2 text-ne-ink' : 'text-ne-ink-faint hover:text-ne-ink-dim'
                  }`}
                >
                  {option.label}
                </button>
              ))}
            </div>
          )}
          <button
            onClick={() => setHistoryPath(previewPath)}
            title="Version history"
            className="flex shrink-0 items-center gap-1 rounded-md border border-ne-line bg-ne-bg2 px-2 py-1 text-[11px] text-ne-ink-dim transition-colors hover:border-ne-brass/50 hover:text-ne-ink"
          >
            <Icon name="history" size={10} strokeWidth={2} />
            History
          </button>
        </div>

        <div ref={viewRef} className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
          {find.overlay}
          {mode !== 'reader' && activeSlug ? (
            <BookFileEditor
              key={`${activeSlug}:${previewPath}`}
              ref={editorRef}
              surface="explorer"
              bookSlug={activeSlug}
              filePath={previewPath}
              ribbonExtra={find.ribbonBar}
              mode={mode}
              chapterTitle={fileName}
              onPathChange={handlePathChange}
              onClose={() => {
                // The ribbon has already slid away (in the editor); keep the place.
                const place = captureScrollAnchor(viewRef.current);
                setMode('reader');
                restoreScrollAnchor(() => viewRef.current, place);
              }}
            />
          ) : (
            <div data-scroll-root className="min-h-0 flex-1 overflow-y-auto px-8 py-6 pb-14">
              {error ? (
                <div className="pt-8 text-center text-sm text-ne-ink-faint">{error}</div>
              ) : loading ? (
                <div className="pt-8 text-center text-sm text-ne-ink-faint">Loading…</div>
              ) : (
                <ProseViewer content={isJson ? formatJson(content) : content} raw={!isMarkdown} />
              )}
            </div>
          )}
        </div>

        {bookSearch !== null && <FindReplaceModal initialQuery={bookSearch} onClose={() => setBookSearch(null)} />}
        {historyPath && activeSlug && (
          <VersionHistoryModal
            bookSlug={activeSlug}
            filePath={historyPath}
            onClose={() => setHistoryPath(null)}
          />
        )}
      </div>
    );
  }

  // ── Directory browser ─────────────────────────────────────────────────────
  const segments = dirPath ? dirPath.split('/') : [];
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 flex-wrap items-center gap-1 border-b border-ne-line-soft px-3 py-1.5 text-[11px]">
        <button
          onClick={() => setDirPath('')}
          className={dirPath ? 'text-ne-ink-dim transition-colors hover:text-ne-ink' : 'text-ne-ink'}
        >
          Book
        </button>
        {segments.map((segment, index) => (
          <span key={segments.slice(0, index + 1).join('/')} className="flex items-center gap-1">
            <span className="text-ne-ink-faint">/</span>
            <button
              onClick={() => setDirPath(segments.slice(0, index + 1).join('/'))}
              className={
                index === segments.length - 1
                  ? 'text-ne-ink'
                  : 'text-ne-ink-dim transition-colors hover:text-ne-ink'
              }
            >
              {segment}
            </button>
          </span>
        ))}
      </div>
      <div className="min-h-0 flex-1">
        <FileBrowser currentPath={dirPath} onNavigate={setDirPath} onFileSelect={openFile} />
      </div>
    </div>
  );
}
