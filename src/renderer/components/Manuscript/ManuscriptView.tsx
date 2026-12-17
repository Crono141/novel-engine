import { useCallback, useEffect, useRef, useState } from 'react';
import { normalizeBookPath } from '@domain/bookPaths';
import type { ManuscriptAssembly } from '@domain/types';
import { useBookStore } from '../../stores/bookStore';
import { useFileChangeStore } from '../../stores/fileChangeStore';
import { usePaletteStore } from '../../stores/paletteStore';
import { useViewStore } from '../../stores/viewStore';
import { useOpenEditorStore } from '../../stores/openEditorStore';
import { useChapterDeepDive } from '../../hooks/useChapterDeepDive';
import { BookFileEditor, type BookFileEditorHandle } from '../Editor/BookFileEditor';
import { captureScrollAnchor, restoreScrollAnchor } from '../../util/scrollAnchor';
import { caretInside, readSelectedPassage } from '../../util/selectedPassage';
import { useChapterSelectionStore } from '../../stores/chapterSelectionStore';
import { useWorkspaceStore } from '../../stores/workspaceStore';
import type { SelectedPassage } from '@domain/selectedPassage';
import { FindReplaceModal } from '../Files/FindReplaceModal';
import { useChapterFind } from '../Editor/useChapterFind';
import { Icon } from '../common/Icon';
import { ProseViewer, useBookFile } from '../common/ProseViewer';
import { VersionHistoryModal } from '../common/VersionHistoryModal';
import { ChapterRail, useChapterList } from './ChapterRail';
import { remapChapterPath, structuralUndoKey, useChapterStructure } from './useChapterStructure';
import { UnsavedTextBanner } from './UnsavedTextBanner';
import { MarkupPanel } from './MarkupPanel';
import { useMarkup } from './useMarkup';
import { useMarkupStore } from '../../stores/markupStore';

type ReaderScope = 'chapter' | 'book';
/** Reader, the WYSIWYG Editor, or RAW (the Markdown source in a plain text box). */
type Mode = 'reader' | 'editor' | 'raw';

// ── Palette registrations (S04 registry) ─────────────────────────────────────

let openFindReplaceFromPalette: (() => void) | null = null;
let openFullBookFromPalette: (() => void) | null = null;

const hasActiveBook = (): boolean => useBookStore.getState().activeSlug !== '';

usePaletteStore.getState().registerItems([
  {
    id: 'action-find-replace',
    group: 'Actions',
    label: 'Find & Replace — across the manuscript',
    icon: 'search',
    keywords: ['find', 'replace', 'search'],
    enabled: hasActiveBook,
    run: () => {
      useViewStore.getState().navigate('manuscript');
      openFindReplaceFromPalette?.();
    },
  },
  {
    id: 'action-read-full-manuscript',
    group: 'Actions',
    label: 'Read full manuscript',
    icon: 'manuscript',
    keywords: ['reading', 'book', 'full'],
    enabled: hasActiveBook,
    run: () => {
      useViewStore.getState().navigate('manuscript', { manuscriptMode: 'reader' });
      openFullBookFromPalette?.();
    },
  },
]);

// ── Segmented control ─────────────────────────────────────────────────────────

function Segmented<T extends string>({
  options,
  value,
  onChange,
}: {
  options: { id: T; label: string }[];
  value: T;
  onChange: (id: T) => void;
}): React.ReactElement {
  return (
    <div className="flex overflow-hidden rounded-[7px] border border-ne-line">
      {options.map((option) => (
        <button
          key={option.id}
          onClick={() => onChange(option.id)}
          className={`px-3 py-1 text-[11px] transition-colors ${
            option.id === value ? 'bg-ne-bg2 text-ne-ink' : 'text-ne-ink-faint hover:text-ne-ink-dim'
          }`}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

// ── View ──────────────────────────────────────────────────────────────────────

/**
 * The Manuscript screen: chapter rail + Reader/Editor workbench. Merges the
 * legacy Reading Mode (full-book flow), the Files Chapters tab (management),
 * file editing with history, and Chapter Deep Dive into one surface.
 */
export function ManuscriptView(): React.ReactElement {
  const activeSlug = useBookStore((s) => s.activeSlug);
  const { currentView, payload } = useViewStore();
  const { chapters, oddFolders, loading: chaptersLoading } = useChapterList(activeSlug);
  const { deepDive, isDeepDiving } = useChapterDeepDive(activeSlug);

  const [selectedSlug, setSelectedSlug] = useState<string | null>(null);
  const [mode, setMode] = useState<Mode>('reader');
  const [scope, setScope] = useState<ReaderScope>('chapter');
  /** Editor file override (notes.md, Explorer "Edit" payloads); null = selected draft. */
  const [fileOverride, setFileOverride] = useState<string | null>(null);
  const [showFindReplace, setShowFindReplace] = useState(false);
  const [showHistoryModal, setShowHistoryModal] = useState(false);

  const bookRef = useRef<HTMLDivElement>(null);

  // Palette actions land here while the view is mounted (always, via ViewContent).
  useEffect(() => {
    openFindReplaceFromPalette = () => setShowFindReplace(true);
    openFullBookFromPalette = () => {
      setMode('reader');
      setScope('book');
    };
    return () => {
      openFindReplaceFromPalette = null;
      openFullBookFromPalette = null;
    };
  }, []);

  // Book switch → reset local state.
  useEffect(() => {
    setSelectedSlug(null);
    setFileOverride(null);
    setScope('chapter');
    setShowFindReplace(false);
  }, [activeSlug]);

  // Chapter or book switch → close the history modal (its file changes underneath).
  useEffect(() => {
    setShowHistoryModal(false);
  }, [selectedSlug, activeSlug]);

  // Deep links: chapterSlug / manuscriptMode / filePath (Explorer "Edit").
  // Each payload is applied once — coming back to this view, or anything else
  // re-rendering, must not re-select a chapter the user has since moved away from.
  const appliedPayloadRef = useRef<object | null>(null);
  useEffect(() => {
    if (currentView !== 'manuscript') return;
    if (payload === appliedPayloadRef.current) return;
    appliedPayloadRef.current = payload;
    if (payload.chapterSlug) {
      setSelectedSlug(payload.chapterSlug);
      setFileOverride(null);
      setScope('chapter');
    }
    if (payload.filePath) {
      const filePath = normalizeBookPath(payload.filePath);
      setFileOverride(filePath);
      const chapter = filePath.match(/^chapters\/([^/]+)\//)?.[1];
      if (chapter) setSelectedSlug(chapter);
    }
    if (payload.manuscriptMode) setMode(payload.manuscriptMode);
  }, [currentView, payload]);

  // Default selection: first drafted body chapter. Falls back to first body
  // chapter (EMPTY badge in the rail), then first row overall (front matter).
  // Preferring drafted chapters avoids repeatedly calling files:read on a
  // chapter dir whose draft.md doesn't exist yet (especially during auto-draft
  // runs that bump fileChangeStore.revision on every agent write).
  /**
   * A folder name a chapter change just selected (renamed or newly inserted)
   * that the chapter list hasn't caught up with yet — don't "fix" the
   * selection away from it in the meantime.
   */
  const awaitedSlugRef = useRef<string | null>(null);

  useEffect(() => {
    if (chapters.length === 0) return;
    if (selectedSlug !== null && chapters.some((c) => c.slug === selectedSlug)) {
      if (awaitedSlugRef.current === selectedSlug) awaitedSlugRef.current = null;
      return;
    }
    if (selectedSlug !== null && selectedSlug === awaitedSlugRef.current) return;
    const draftedBody = chapters.find((c) => c.kind === 'body' && c.hasDraft);
    const firstBody = chapters.find((c) => c.kind === 'body');
    setSelectedSlug((draftedBody ?? firstBody ?? chapters[0]).slug);
    setFileOverride(null);
  }, [chapters, selectedSlug]);

  const selectedChapter = chapters.find((c) => c.slug === selectedSlug) ?? null;
  const bodyChapters = chapters.filter((c) => c.kind === 'body');
  const bodyWordCount = bodyChapters.reduce((sum, c) => sum + c.wordCount, 0);
  const bodyIndex = selectedChapter ? bodyChapters.findIndex((c) => c.slug === selectedChapter.slug) : -1;

  const draftPath = selectedSlug ? `chapters/${selectedSlug}/draft.md` : null;
  const editorPath = fileOverride ?? draftPath;

  // ── Reader (single chapter, live-refreshing) ───────────────────────────────
  const chapterFile = useBookFile(
    activeSlug,
    mode === 'reader' && scope === 'chapter' ? draftPath : null,
  );

  // ── Reader (full book) — ports ReadingModeView's assembly + tracking ───────
  const [assembly, setAssembly] = useState<ManuscriptAssembly | null>(null);
  const [assemblyError, setAssemblyError] = useState<string | null>(null);

  useEffect(() => {
    if (mode !== 'reader' || scope !== 'book' || !activeSlug) return;
    let cancelled = false;
    setAssembly(null);
    setAssemblyError(null);
    window.novelEngine.books
      .assembleManuscript(activeSlug)
      .then((result) => {
        if (!cancelled) setAssembly(result);
      })
      .catch((err: unknown) => {
        if (!cancelled) setAssemblyError(err instanceof Error ? err.message : 'Failed to load manuscript');
      });
    return () => {
      cancelled = true;
    };
  }, [mode, scope, activeSlug]);

  // Track reading progress via IntersectionObserver on chapter headings —
  // highlights the corresponding rail chapter while scrolling.
  useEffect(() => {
    if (mode !== 'reader' || scope !== 'book' || !assembly || !bookRef.current) return;
    const headings = bookRef.current.querySelectorAll<HTMLElement>('h1[data-chapter-index]');
    if (!headings.length) return;

    const observer = new IntersectionObserver(
      (entries) => {
        const visible = entries.filter((e) => e.isIntersecting);
        if (visible.length > 0) {
          const idx = parseInt((visible[0].target as HTMLElement).dataset.chapterIndex ?? '0', 10);
          const slug = assembly.chapters[idx]?.slug;
          if (slug) setSelectedSlug(slug);
        }
      },
      { rootMargin: '-20% 0px -70% 0px' },
    );

    headings.forEach((h) => observer.observe(h));
    return () => observer.disconnect();
  }, [mode, scope, assembly]);

  const handleSelectChapter = (slug: string): void => {
    setSelectedSlug(slug);
    setFileOverride(null);
    if (mode === 'reader' && scope === 'book' && assembly) {
      const idx = assembly.chapters.findIndex((c) => c.slug === slug);
      if (idx >= 0) {
        bookRef.current
          ?.querySelector(`h1[data-chapter-index="${idx}"]`)
          ?.scrollIntoView({ block: 'start' });
      }
    }
  };

  const handleOpenNotes = (slug: string): void => {
    setSelectedSlug(slug);
    setFileOverride(`chapters/${slug}/notes.md`);
    setMode('editor');
  };

  // ── Editor (shared with the Workspace's Chapter tab) ───────────────────────
  const editing = mode !== 'reader';
  const editorRef = useRef<BookFileEditorHandle | null>(null);
  /** The area that shows the Reader, Editor or RAW (for keeping your place across a switch). */
  const viewRef = useRef<HTMLDivElement | null>(null);

  /** The open file was moved/renamed (follow it) or archived (close the editor). */
  const handleEditorPathChange = useCallback((next: string | null) => {
    if (next === null) {
      setFileOverride(null);
      setMode('reader');
    } else {
      setFileOverride(next);
    }
  }, []);

  /** Switching Editor ⇄ RAW carries unsaved work across (saved first, like leaving the editor). */
  /** "Chapter 3" above the text, in the Reader and the Editor alike. */
  const chapterLabel =
    selectedChapter?.kind === 'body' ? (
      <div className="mx-auto mb-3 max-w-[68ch] font-ne-ui text-[13px] font-semibold uppercase tracking-[0.1em] text-ne-brass">
        Chapter {selectedChapter.number}
      </div>
    ) : null;

  // Ctrl+F / Ctrl+H: find (and replace) in the chapter or file on screen.
  const [bookSearchSeed, setBookSearchSeed] = useState('');
  const find = useChapterFind({
    viewRef,
    surface: 'manuscript',
    mode,
    targetKey: `${activeSlug}:${scope}:${editing ? editorPath : draftPath}`,
    editorRef,
    onSearchBook: (query) => {
      setBookSearchSeed(query);
      setShowFindReplace(true);
    },
  });

  const handleModeChange = async (next: Mode): Promise<void> => {
    if (next === mode) return;
    const place = captureScrollAnchor(viewRef.current);
    if (editing && next !== 'reader') await editorRef.current?.prepareModeSwitch();
    if (editing && next === 'reader') await editorRef.current?.hideRibbon();
    setMode(next);
    restoreScrollAnchor(() => viewRef.current, place);
  };

  // ── Ask in Workspace: talk about a selected passage beside the chat ───────
  const [selectedPassage, setSelectedPassage] = useState<SelectedPassage | null>(null);
  const passageTitle = selectedChapter
    ? selectedChapter.kind === 'body'
      ? `Ch ${selectedChapter.number} — ${selectedChapter.title}`
      : selectedChapter.title
    : '';
  const passagePath = (mode !== 'reader' || scope === 'chapter') && draftPath && (!fileOverride || fileOverride === draftPath) ? draftPath : null;
  useEffect(() => {
    setSelectedPassage(null);
    if (!passagePath) return;
    const update = (): void => {
      const found = readSelectedPassage(viewRef.current, passagePath, passageTitle);
      if (found) setSelectedPassage(found.passage);
      else if (caretInside(viewRef.current)) setSelectedPassage(null);
    };
    document.addEventListener('selectionchange', update);
    const view = viewRef.current;
    view?.addEventListener('select', update, true);
    view?.addEventListener('mouseup', update, true);
    view?.addEventListener('keyup', update, true);
    return () => {
      document.removeEventListener('selectionchange', update);
      view?.removeEventListener('select', update, true);
      view?.removeEventListener('mouseup', update, true);
      view?.removeEventListener('keyup', update, true);
    };
  }, [passagePath, passageTitle, mode]);

  /** Hand the passage to the Workspace: open the chapter there; the next message includes it. */
  const askInWorkspace = (): void => {
    if (!selectedPassage || !selectedSlug) return;
    const passages = useChapterSelectionStore.getState();
    passages.focusChapter(activeSlug, selectedSlug);
    passages.hold({ ...selectedPassage, bookSlug: activeSlug });
    useWorkspaceStore.getState().setCompanionTab('chapter');
    useViewStore.getState().navigate('workspace');
  };

  // ── Markup: comments on the chapter, made while reading it whole ──────────
  const [markupOn, setMarkupOn] = useState(false);
  const markupAvailable = Boolean(
    selectedChapter?.hasDraft && draftPath && ((mode === 'reader' && scope === 'chapter') || (mode === 'editor' && !fileOverride)),
  );
  const markupShowing = markupOn && markupAvailable;
  const markup = useMarkup({ viewRef, bookSlug: activeSlug, chapterSlug: selectedSlug, showing: markupShowing });

  /** Hand every comment to the Workspace chat: open the chapter there; the author picks Discuss or Revise. */
  const sendMarkup = (): void => {
    if (!selectedSlug || markup.count === 0) return;
    useMarkupStore.getState().setPendingSend({ bookSlug: activeSlug, chapterSlug: selectedSlug, chapterTitle: passageTitle });
    useChapterSelectionStore.getState().focusChapter(activeSlug, selectedSlug);
    useWorkspaceStore.getState().setCompanionTab('chapter');
    useViewStore.getState().navigate('workspace');
  };

  // Ctrl+Alt+M: comment on the selected passage (turning markup on).
  const markupRef = useRef(markup);
  markupRef.current = markup;
  useEffect(() => {
    if (currentView !== 'manuscript' || !markupAvailable) return;
    const onKeyDown = (e: KeyboardEvent): void => {
      if (!(e.ctrlKey || e.metaKey) || !e.altKey || e.key.toLowerCase() !== 'm') return;
      e.preventDefault();
      setMarkupOn(true);
      markupRef.current.commentOnSelection();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [currentView, markupAvailable]);

  // ── Chapter restructuring (reorder/rename/insert/move/archive + undo) ─────
  const structure = useChapterStructure(activeSlug, {
    // Save the open editor first so nothing is written to a folder that's about to be renamed.
    // Save through the editor itself, so its unsaved flag clears and it
    // won't auto-save again (to a folder that's about to be renamed) when it closes.
    onBeforeChange: async () => {
      // Any open chapter editor (here or in the Workspace) saves first.
      await useOpenEditorStore.getState().saveIfAffected(activeSlug, 'chapters');
    },
    hasUnsavedChanges: () => useOpenEditorStore.getState().editors.some((e) => e.bookSlug === activeSlug && e.isDirty()),
    onChanged: (renamed, focus) => {
      setSelectedSlug((prev) => {
        const next = focus ?? (prev && renamed[prev] ? renamed[prev] : prev);
        if (next !== prev) {
          awaitedSlugRef.current = next;
          // Never wait forever (e.g. if the list refresh fails).
          setTimeout(() => {
            if (awaitedSlugRef.current === next) awaitedSlugRef.current = null;
          }, 5000);
        }
        return next;
      });
      setFileOverride((prev) => remapChapterPath(prev, renamed));
      // Let an editor open elsewhere (the Workspace) follow its chapter too.
      useOpenEditorStore.getState().notifyMovedBatch(
        activeSlug,
        Object.entries(renamed).map(([from, to]) => ({ from: `chapters/${from}`, to: `chapters/${to}` })),
      );
    },
  });

  // Editors everywhere pause while chapter folders are being renamed.
  useEffect(() => {
    if (!structure.pending) return;
    useOpenEditorStore.getState().setRestructuring(activeSlug);
    return () => useOpenEditorStore.getState().setRestructuring(null);
  }, [structure.pending, activeSlug]);

  // Ctrl/Cmd+Z on the Manuscript view (outside text) undoes chapter changes.
  const structureRef = useRef(structure);
  structureRef.current = structure;
  useEffect(() => {
    if (currentView !== 'manuscript') return;
    const onKeyDown = (e: KeyboardEvent): void => {
      const action = structuralUndoKey(e);
      if (!action) return;
      e.preventDefault();
      void (action === 'undo' ? structureRef.current.undo() : structureRef.current.redo());
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [currentView]);

  if (!activeSlug) {
    return (
      <div className="flex h-full items-center justify-center bg-ne-bg0 text-sm text-ne-ink-faint">
        Select a book in the Library to read its manuscript
      </div>
    );
  }

  // Full-book HTML: chapter H1s carry data-chapter-index for the observer.
  const bookMarkdown = assembly
    ? assembly.content
        .split('\n\n---\n\n')
        .map((part, idx) =>
          part.replace(
            /^# .+/m,
            `<h1 data-chapter-index="${idx}">${assembly.chapters[idx]?.title ?? ''}</h1>`,
          ),
        )
        .join('\n\n---\n\n')
    : '';

  return (
    <div className="flex h-full min-h-0 bg-ne-bg0">
      <ChapterRail
        activeSlug={activeSlug}
        chapters={chapters}
        loading={chaptersLoading}
        selectedSlug={selectedSlug}
        onSelect={handleSelectChapter}
        onOpenNotes={handleOpenNotes}
        onDeepDive={(slug) => void deepDive(slug)}
        isDeepDiving={isDeepDiving}
        structure={structure}
        oddFolders={oddFolders}
      />

      <div className="flex min-w-0 flex-1 flex-col">
        <UnsavedTextBanner bookSlug={activeSlug} />
        {/* Toolbar */}
        <div className="flex shrink-0 items-center gap-3.5 border-b border-ne-line-soft px-5 py-2.5">
          <Segmented<Mode>
            options={[
              { id: 'reader', label: 'Reader' },
              { id: 'editor', label: 'Editor' },
              { id: 'raw', label: 'RAW' },
            ]}
            value={mode}
            onChange={(next) => void handleModeChange(next)}
          />
          {mode === 'reader' && (
            <Segmented<ReaderScope>
              options={[
                { id: 'chapter', label: 'Chapter' },
                { id: 'book', label: 'Full book' },
              ]}
              value={scope}
              onChange={setScope}
            />
          )}
          {selectedPassage && (
            <button
              onClick={askInWorkspace}
              title="Open this chapter in the Workspace; your next message there includes the selected passage"
              className="flex items-center gap-1 rounded-md border border-ne-brass/40 bg-ne-brass/10 px-2 py-1 text-[11px] font-semibold text-ne-brass transition-colors hover:bg-ne-brass/20"
            >
              Ask in Workspace
            </button>
          )}
          {markupAvailable && (
            <button
              onClick={() => setMarkupOn((on) => !on)}
              aria-pressed={markupOn}
              title={markupOn ? 'Hide markup' : 'Markup: comment on passages as you read; send the comments to an agent'}
              className={`flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] transition-colors ${
                markupOn
                  ? 'border-ne-brass/50 bg-ne-brass/15 text-ne-brass'
                  : 'border-ne-line bg-ne-bg2 text-ne-ink-dim hover:border-ne-brass/50 hover:text-ne-ink'
              }`}
            >
              <Icon name="pencil" size={10} strokeWidth={2} />
              Markup{markup.count > 0 ? ` · ${markup.count}` : ''}
            </button>
          )}
          <span className="ml-auto text-[11px] tabular-nums text-ne-ink-faint">
            {bodyIndex >= 0
              ? `Chapter ${bodyIndex + 1} of ${bodyChapters.length}`
              : selectedChapter?.title ?? ''}
            {bodyWordCount > 0 && ` · ${bodyWordCount.toLocaleString()} words`}
          </span>
          {mode === 'reader' && scope === 'chapter' && draftPath && (
            <button
              onClick={() => setShowHistoryModal(true)}
              title="Version history"
              className="flex items-center gap-1 rounded-md border border-ne-line bg-ne-bg2 px-2 py-1 text-[11px] text-ne-ink-dim transition-colors hover:border-ne-brass/50 hover:text-ne-ink"
            >
              <Icon name="history" size={10} strokeWidth={2} />
              History
            </button>
          )}
          <button
            onClick={() => setShowFindReplace(true)}
            title="Find & Replace"
            className="rounded-md border border-ne-line bg-ne-bg2 p-1.5 text-ne-ink-dim transition-colors hover:border-ne-brass/50 hover:text-ne-ink"
          >
            <Icon name="search" size={13} strokeWidth={2} />
          </button>
        </div>

        {/* Body (and the markup beside it) */}
        <div className="flex min-h-0 flex-1">
        <div ref={viewRef} className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        {find.overlay}
        {mode === 'reader' && scope === 'chapter' && (
          <div data-scroll-root className="min-h-0 flex-1 overflow-y-auto px-10 py-12 pb-24">
            {chapterFile.error || !selectedChapter?.hasDraft ? (
              <div className="pt-8 text-center text-sm text-ne-ink-faint">
                No draft yet{selectedChapter ? ` for ${selectedChapter.title}` : ''}.
              </div>
            ) : chapterFile.loading ? (
              <div className="pt-8 text-center text-sm text-ne-ink-faint">Loading…</div>
            ) : (
              <>
                {chapterLabel}
                <ProseViewer content={chapterFile.content} wide />
              </>
            )}
          </div>
        )}

        {mode === 'reader' && scope === 'book' && (
          <div ref={bookRef} className="min-h-0 flex-1 overflow-y-auto px-10 py-12 pb-24">
            {assemblyError ? (
              <div className="pt-8 text-center text-sm text-ne-ink-faint">{assemblyError}</div>
            ) : !assembly ? (
              <div className="pt-8 text-center text-sm text-ne-ink-faint">Assembling manuscript…</div>
            ) : assembly.chapterCount === 0 ? (
              <div className="pt-8 text-center text-sm text-ne-ink-faint">No chapter drafts found yet.</div>
            ) : (
              <ProseViewer content={bookMarkdown} wide />
            )}
          </div>
        )}

        {editing &&
          (editorPath ? (
            <BookFileEditor
              key={`${activeSlug}:${editorPath}`}
              ref={editorRef}
              surface="manuscript"
              bookSlug={activeSlug}
              filePath={editorPath}
              mode={mode === 'raw' ? 'raw' : 'editor'}
              chapterTitle={selectedChapter?.title ?? selectedSlug ?? ''}
              onPathChange={handleEditorPathChange}
              leading={fileOverride ? undefined : chapterLabel}
              ribbonExtra={find.ribbonBar}
              onClose={() => {
                // Close slides the ribbon away first (in the editor); keep the
                // place when it's the chapter itself that was open.
                if (fileOverride) {
                  setFileOverride(null);
                  setMode('reader');
                  return;
                }
                const place = captureScrollAnchor(viewRef.current);
                setMode('reader');
                restoreScrollAnchor(() => viewRef.current, place);
              }}
            />
          ) : (
            <div className="flex flex-1 items-center justify-center text-sm text-ne-ink-faint">Select a chapter to edit</div>
          ))}
        </div>
        {markupShowing && (
          <MarkupPanel
            markup={markup}
            canComment={selectedPassage !== null}
            onSend={sendMarkup}
            onClose={() => setMarkupOn(false)}
          />
        )}
        </div>
      </div>

      {showFindReplace && (
        <FindReplaceModal
          initialQuery={bookSearchSeed}
          onClose={() => {
            setShowFindReplace(false);
            setBookSearchSeed('');
          }}
        />
      )}
      {showHistoryModal && activeSlug && draftPath && (
        <VersionHistoryModal
          bookSlug={activeSlug}
          filePath={draftPath}
          onClose={() => setShowHistoryModal(false)}
        />
      )}
    </div>
  );
}
