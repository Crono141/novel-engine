import { useCallback, useEffect, useRef, useState } from 'react';
import { normalizeBookPath } from '@domain/bookPaths';
import type { ManuscriptAssembly } from '@domain/types';
import { useBookStore } from '../../stores/bookStore';
import { useFileChangeStore } from '../../stores/fileChangeStore';
import { usePaletteStore } from '../../stores/paletteStore';
import { useViewStore } from '../../stores/viewStore';
import { remapMovedPath, useOpenEditorStore } from '../../stores/openEditorStore';
import { useChapterDeepDive } from '../../hooks/useChapterDeepDive';
import { useAgentBusy } from '../../hooks/useAgentBusy';
import { FileEditor } from '../Files/FileEditor';
import { WysiwygEditor, type EditorApi } from '../Editor/WysiwygEditor';
import { FindReplaceModal } from '../Files/FindReplaceModal';
import { Icon } from '../common/Icon';
import { ProseViewer, useBookFile } from '../common/ProseViewer';
import { VersionHistoryModal } from '../common/VersionHistoryModal';
import { ChapterRail, useChapterList } from './ChapterRail';
import { remapChapterPath, structuralUndoKey, useChapterStructure } from './useChapterStructure';
import { UserEditsDiffModal } from './UserEditsDiffModal';
import { UnsavedTextBanner } from './UnsavedTextBanner';

/** Verity-authored chapter drafts (body chapters 02+) get tracked-edit UI: every change is versioned and surfaced to Verity. */
function isVerityDraft(path: string): boolean {
  const match = normalizeBookPath(path).match(/^chapters\/(\d+)-[^/]+\/draft\.md$/);
  return match !== null && parseInt(match[1], 10) >= 2;
}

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
/** Identity of the file the editor shows: book, path and reload generation. */
function editorContentKey(slug: string | null, path: string | null, reloadKey: number): string {
  return `${slug ?? ''}\u0000${path ?? ''}\u0000${reloadKey}`;
}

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
  const [showUserEdits, setShowUserEdits] = useState(false);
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
    setShowUserEdits(false);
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

  // ── Editor content (loaded once per file — not revision-driven) ────────────
  const editing = mode !== 'reader';
  /** Bumped after a discard-revert to force the editor to reload from disk. */
  const [editorReloadKey, setEditorReloadKey] = useState(0);
  /**
   * Which file (and reload generation) the editor content belongs to. Content
   * is stored together with this key and only used while it still matches, so
   * switching files can never mount an editor with another file's text (which
   * the next save would then write into the wrong file).
   */
  const contentKey = editorContentKey(activeSlug, editorPath, editorReloadKey);
  const [loadedContent, setLoadedContent] = useState<{ key: string; content: string } | null>(null);
  const editorContent =
    loadedContent !== null && loadedContent.key === contentKey ? loadedContent.content : null;
  /** Tracked-edit UI for Verity drafts — editable, with every change versioned. */
  const isTrackedDraft = editorPath !== null && isVerityDraft(editorPath);

  // Agent-activity guard: while any CLI call is active for this book, tracked
  // drafts fall back to read-only so user saves can't race agent writes.
  const agentBusy = useAgentBusy(activeSlug);

  /** Last content known to match disk (load or self-save) — staleness baseline, per file. */
  const lastDiskRef = useRef<{ key: string; content: string } | null>(null);
  const lastDiskContent = (): string | null =>
    lastDiskRef.current !== null && lastDiskRef.current.key === contentKey
      ? lastDiskRef.current.content
      : null;

  useEffect(() => {
    if (!editing || !editorPath || !activeSlug) {
      setLoadedContent(null);
      return;
    }
    let cancelled = false;
    const key = contentKey;
    window.novelEngine.files
      .read(activeSlug, editorPath)
      .then((content) => {
        if (!cancelled) {
          setLoadedContent({ key, content });
          lastDiskRef.current = { key, content };
        }
      })
      .catch(() => {
        // Missing file (e.g. new notes.md) — start empty.
        if (!cancelled) {
          setLoadedContent({ key, content: '' });
          lastDiskRef.current = { key, content: '' };
        }
      });
    return () => {
      cancelled = true;
    };
    // editorReloadKey forces a reload from disk after a discard-revert
  }, [editing, editorPath, activeSlug, editorReloadKey, contentKey]);

  // ── External-change detection (agent write / revert from another surface) ──
  const revision = useFileChangeStore((s) => s.revision);
  const [externalChange, setExternalChange] = useState(false);

  // Reset staleness whenever the open file, book, or reload generation changes.
  useEffect(() => {
    setExternalChange(false);
  }, [editorPath, activeSlug, editorReloadKey]);

  useEffect(() => {
    const baseline = lastDiskContent();
    if (!editing || !editorPath || !activeSlug || baseline === null) return;
    let cancelled = false;
    window.novelEngine.files
      .read(activeSlug, editorPath)
      .then((disk) => {
        if (!cancelled && disk !== baseline) setExternalChange(true);
      })
      .catch(() => {
        // Deleted on disk — FileEditor save will recreate; ignore.
      });
    return () => {
      cancelled = true;
    };
    // Deliberately revision-only: this effect answers "did the last file-change
    // signal touch the file the editor loaded?" — self-saves update
    // lastDiskRef (see saveEditorContent below), so they never flag.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [revision]);

  /** True while a chapter restructure runs (set below, once the structure hook exists). */
  const restructuringRef = useRef(false);

  /** Save from either editor; skips a write identical to what is on disk. */
  const saveEditorContent = async (newContent: string): Promise<void> => {
    if (!activeSlug || !editorPath || newContent === lastDiskContent()) return;
    // Never write while chapter folders are being renamed, or into a chapter
    // folder that has since moved or been archived — writing would recreate
    // it under its old name as a phantom chapter.
    if (restructuringRef.current) {
      throw new Error('Chapters are being rearranged — try saving again in a moment.');
    }
    const chapterFolder = /^chapters\/([^/]+)\//.exec(normalizeBookPath(editorPath))?.[1];
    if (chapterFolder && !(await window.novelEngine.files.exists(activeSlug, `chapters/${chapterFolder}`))) {
      throw new Error(`Chapter folder "${chapterFolder}" has moved, so this save was skipped rather than recreate it.`);
    }
    const key = contentKey;
    await window.novelEngine.files.write(activeSlug, editorPath, newContent);
    // Keep the staleness baseline in sync so self-saves don't trigger the
    // external-change bar on the revision bump.
    lastDiskRef.current = { key, content: newContent };
  };

  const editorApiRef = useRef<EditorApi | null>(null);
  const setEditorApi = useCallback((api: EditorApi | null) => {
    editorApiRef.current = api;
  }, []);

  // Let the Explorer save this file before moving it, and follow it afterwards.
  useEffect(() => {
    if (!editing || !editorPath || !activeSlug) return;
    const store = useOpenEditorStore.getState();
    store.register(activeSlug, editorPath, async () => {
      await editorApiRef.current?.save();
    });
    return () => useOpenEditorStore.getState().unregister(editorPath);
  }, [editing, editorPath, activeSlug]);

  const moved = useOpenEditorStore((s) => s.moved);
  const handledMoveRef = useRef(0);
  useEffect(() => {
    if (!moved || moved.seq === handledMoveRef.current || !editorPath) return;
    handledMoveRef.current = moved.seq;
    const next = remapMovedPath(editorPath, moved);
    if (next === editorPath) return;
    if (next === null) {
      // Archived from under the editor — close it rather than recreate the file on the next save.
      setFileOverride(null);
      setMode('reader');
    } else {
      setFileOverride(next);
    }
  }, [moved, editorPath]);

  /** Switching Editor ⇄ RAW carries unsaved work across (saved first, like leaving the editor). */
  const handleModeChange = async (next: Mode): Promise<void> => {
    if (next === mode) return;
    const api = editorApiRef.current;
    if (editing && next !== 'reader' && api?.isDirty()) {
      const markdown = api.getMarkdown();
      const readOnly = isTrackedDraft && agentBusy;
      try {
        if (!readOnly) await saveEditorContent(markdown);
      } catch (err) {
        console.error('Failed to save before switching editors:', err);
      }
      setLoadedContent({ key: contentKey, content: markdown });
    } else if (editing && next !== 'reader' && lastDiskContent() !== null) {
      setLoadedContent({ key: contentKey, content: lastDiskContent() ?? '' });
    }
    setMode(next);
  };

  // ── Chapter restructuring (reorder/rename/insert/move/archive + undo) ─────
  const structure = useChapterStructure(activeSlug, {
    // Save the open editor first so nothing is written to a folder that's about to be renamed.
    // Save through the editor itself, so its unsaved flag clears and it
    // won't auto-save again (to a folder that's about to be renamed) when it closes.
    onBeforeChange: async () => {
      const api = editorApiRef.current;
      if (!editing || !api?.isDirty() || (isTrackedDraft && agentBusy)) return;
      await api.save();
    },
    hasUnsavedChanges: () => editorApiRef.current?.isDirty() ?? false,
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
    },
  });

  restructuringRef.current = structure.pending;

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

  const handleExternalReload = (): void => {
    setExternalChange(false);
    setLoadedContent(null);
    setEditorReloadKey((k) => k + 1);
  };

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

        {/* Body */}
        {mode === 'reader' && scope === 'chapter' && (
          <div className="min-h-0 flex-1 overflow-y-auto px-10 py-12 pb-24">
            {chapterFile.error || !selectedChapter?.hasDraft ? (
              <div className="pt-8 text-center text-sm text-ne-ink-faint">
                No draft yet{selectedChapter ? ` for ${selectedChapter.title}` : ''}.
              </div>
            ) : chapterFile.loading ? (
              <div className="pt-8 text-center text-sm text-ne-ink-faint">Loading…</div>
            ) : (
              <>
                {selectedChapter?.kind === 'body' && (
                  <div className="mx-auto mb-3 max-w-[68ch] font-ne-ui text-[13px] font-semibold uppercase tracking-[0.1em] text-ne-brass">
                    Chapter {selectedChapter.number}
                  </div>
                )}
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

        {editing && (
          <div data-editor-pane className="flex min-h-0 flex-1 flex-col">
            {isTrackedDraft && editorPath && (
              <div className="flex shrink-0 items-center gap-2 border-b border-ne-spark/30 bg-ne-spark/10 px-6 py-2">
                {agentBusy ? (
                  <>
                    <span className="h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-ne-spark" />
                    <p className="min-w-0 flex-1 text-xs text-ne-ink-dim">
                      <strong className="text-ne-ink">Verity is working on this book — editing is paused.</strong>
                    </p>
                  </>
                ) : (
                  <>
                    <p className="min-w-0 flex-1 text-xs text-ne-ink-dim">
                      <strong className="text-ne-ink">You're editing Verity's draft.</strong>{' '}
                      Every change is tracked and shared with Verity on her next revision.
                    </p>
                    <button
                      onClick={() => setShowUserEdits(true)}
                      className="shrink-0 rounded-md border border-ne-line bg-ne-bg2 px-2.5 py-1 text-[11px] text-ne-ink-dim transition-colors hover:border-ne-brass/50 hover:text-ne-ink"
                    >
                      View my changes
                    </button>
                  </>
                )}
              </div>
            )}
            {externalChange && editorPath && (
              <div className="flex shrink-0 items-center gap-2 border-b border-ne-brass/30 bg-ne-brass/10 px-6 py-2">
                <p className="min-w-0 flex-1 text-xs text-ne-ink-dim">
                  This file changed outside the editor.
                </p>
                <button
                  onClick={handleExternalReload}
                  className="shrink-0 rounded-md border border-ne-brass/40 bg-ne-bg2 px-2.5 py-1 text-[11px] font-semibold text-ne-brass transition-colors hover:bg-ne-brass/15"
                >
                  Reload
                </button>
                <button
                  onClick={() => setExternalChange(false)}
                  className="shrink-0 rounded-md border border-ne-line bg-ne-bg2 px-2.5 py-1 text-[11px] text-ne-ink-dim transition-colors hover:text-ne-ink"
                >
                  Keep mine
                </button>
              </div>
            )}
            {editorPath && editorContent !== null ? (
              mode === 'editor' ? (
                <WysiwygEditor
                  key={`wysiwyg:${editorPath}:${editorReloadKey}`}
                  filePath={editorPath}
                  initialContent={editorContent}
                  disabled={(isTrackedDraft && agentBusy) || structure.pending}
                  onSave={saveEditorContent}
                  onApi={setEditorApi}
                  onClose={() => {
                    setFileOverride(null);
                    setMode('reader');
                  }}
                />
              ) : (
                <FileEditor
                  key={`raw:${editorPath}:${editorReloadKey}`}
                  filePath={editorPath}
                  initialContent={editorContent}
                  disabled={(isTrackedDraft && agentBusy) || structure.pending}
                  onSave={saveEditorContent}
                  onApi={setEditorApi}
                  onClose={() => {
                    setFileOverride(null);
                    setMode('reader');
                  }}
                />
              )
            ) : (
              <div className="flex flex-1 items-center justify-center text-sm text-ne-ink-faint">
                {editorPath ? 'Loading…' : 'Select a chapter to edit'}
              </div>
            )}
          </div>
        )}
      </div>

      {showFindReplace && <FindReplaceModal onClose={() => setShowFindReplace(false)} />}
      {showUserEdits && isTrackedDraft && editorPath && (
        <UserEditsDiffModal
          bookSlug={activeSlug}
          filePath={editorPath}
          chapterTitle={selectedChapter?.title ?? selectedSlug ?? ''}
          onClose={() => setShowUserEdits(false)}
          onReverted={() => setEditorReloadKey((k) => k + 1)}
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
