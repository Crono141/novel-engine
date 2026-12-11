import { forwardRef, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react';
import { normalizeBookPath } from '@domain/bookPaths';
import { useEditingLocked } from '../../hooks/useAgentBusy';
import { useFileChangeStore } from '../../stores/fileChangeStore';
import { remapThroughBatch, useOpenEditorStore } from '../../stores/openEditorStore';
import { useUnsavedTextStore } from '../../stores/unsavedTextStore';
import { FileEditor } from '../Files/FileEditor';
import { UserEditsDiffModal } from '../Manuscript/UserEditsDiffModal';
import { WysiwygEditor, type EditorApi } from './WysiwygEditor';
import type { FindAdapter } from '../../util/find';
import { captureScrollAnchor, restoreScrollAnchor } from '../../util/scrollAnchor';

/** Verity-authored chapter drafts (body chapters 02+) get tracked-edit UI: every change is versioned and surfaced to Verity. */
export function isVerityDraft(path: string): boolean {
  const match = normalizeBookPath(path).match(/^chapters\/(\d+)-[^/]+\/draft\.md$/);
  return match !== null && parseInt(match[1], 10) >= 2;
}

/** Identity of the file the editor shows: book, path and reload generation. */
function editorContentKey(slug: string, path: string, reloadKey: number): string {
  return `${slug}\u0000${path}\u0000${reloadKey}`;
}

export type EditorSurface = 'manuscript' | 'workspace' | 'explorer';

const SURFACE_NAMES: Record<EditorSurface, string> = {
  manuscript: 'the Manuscript',
  workspace: 'the Workspace',
  explorer: 'the Explorer',
};

export type BookFileEditorHandle = {
  /** Before switching Editor ⇄ RAW: save (if allowed) and carry unsaved work to the other editor. */
  prepareModeSwitch: () => Promise<void>;
  /** Save unsaved work through the editor; throws if it couldn't. */
  save: () => Promise<void>;
  isDirty: () => boolean;
  /** Slide the header ribbon away (before switching to the Reader); resolves when it's gone. */
  hideRibbon: () => Promise<void>;
  /** Find (and replace) in the open editor; null while it's loading. */
  findAdapter: () => FindAdapter | null;
};

/** How long the header ribbon takes to slide in or out. */
export const RIBBON_MS = 160;

/**
 * Where the text sits in each surface's Reader, so the editor's text lines up
 * with it exactly (same margins, same line width — no jump when switching).
 */
export const SURFACE_LAYOUT: Record<EditorSurface, { padTop: number; padClass: string; widthClass: string }> = {
  manuscript: { padTop: 48, padClass: 'px-10 pb-24', widthClass: 'max-w-[68ch]' },
  workspace: { padTop: 24, padClass: 'px-8 pb-14', widthClass: 'max-w-[62ch]' },
  // The Explorer's document pane sits in the same companion column.
  explorer: { padTop: 24, padClass: 'px-8 pb-14', widthClass: 'max-w-[62ch]' },
};

function prefersReducedMotion(): boolean {
  return typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

type Props = {
  /** Which surface this editor belongs to (one open editor per file across surfaces). */
  surface: EditorSurface;
  bookSlug: string;
  filePath: string;
  mode: 'editor' | 'raw';
  /** Shown in "View my changes". */
  chapterTitle: string;
  /** The file was moved/renamed (new path) or archived (null) from under the editor. */
  onPathChange: (next: string | null) => void;
  onClose: () => void;
  /** Shown above the text in the Editor, as the Reader shows it (e.g. the "Chapter 3" label). */
  leading?: React.ReactNode;
  /** Extra rows at the bottom of the header ribbon (the find bar). */
  ribbonExtra?: React.ReactNode;
};

/**
 * Edits one book file — the Manuscript screen and the Workspace's Chapter tab
 * both use this, so both get the same protections:
 *
 * - Content is tied to (book, file, reload): switching files never shows or
 *   saves one file's text under another.
 * - Saves never overwrite a file that changed on disk since it was loaded (an
 *   agent's write, a revert): the editor says so and offers Reload / Keep mine.
 *   On close, such unsaved work goes to the unsaved-text recovery list.
 * - Locked (read-only) for the whole of an agent turn on the book — from the
 *   moment a message is sent — and while chapters are being rearranged.
 * - Follows the file when it's renamed or moved; closes when it's archived.
 * - A file is open in only one editor at a time; elsewhere it says where.
 */
export const BookFileEditor = forwardRef<BookFileEditorHandle, Props>(function BookFileEditor(
  { surface, bookSlug, filePath, mode, chapterTitle, onPathChange, onClose, leading, ribbonExtra },
  ref,
) {
  const path = normalizeBookPath(filePath);
  const isTrackedDraft = isVerityDraft(path);

  // ── Header ribbon: floats over the top of the text instead of pushing it
  // down, so the text stays where the Reader had it. Editors portal their
  // header rows into `ribbonSlot`; the text gets room above it (topInset).
  const ribbonRef = useRef<HTMLDivElement>(null);
  const [ribbonSlot, setRibbonSlot] = useState<HTMLDivElement | null>(null);
  const [ribbonHeight, setRibbonHeight] = useState(0);
  const [ribbonLeaving, setRibbonLeaving] = useState(false);
  useLayoutEffect(() => {
    const h = ribbonRef.current?.offsetHeight ?? 0;
    if (h !== ribbonHeight) setRibbonHeight(h);
  });
  useEffect(() => {
    const el = ribbonRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => setRibbonHeight(el.offsetHeight));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  const hideRibbon = useCallback((): Promise<void> => {
    if (prefersReducedMotion()) return Promise.resolve();
    setRibbonLeaving(true);
    return new Promise((resolve) => setTimeout(resolve, RIBBON_MS));
  }, []);
  const layout = SURFACE_LAYOUT[surface];
  const locked = useEditingLocked(bookSlug);
  const [showUserEdits, setShowUserEdits] = useState(false);

  // ── Content, loaded once per file (not revision-driven) ────────────────────
  /** Bumped to force a reload from disk (discard-revert, external-change Reload). */
  const [reloadKey, setReloadKey] = useState(0);
  /** The editor pane (for keeping the writer's place when the file is reloaded). */
  const paneRef = useRef<HTMLDivElement>(null);
  /**
   * Reload the file into a fresh editor (an agent wrote it, Reload, a revert)
   * without losing the writer's place: the new editor would otherwise start
   * at the top. The place is kept by paragraph, so text added or removed
   * above it moves the view with it.
   */
  const reloadKeepingPlace = useCallback((): void => {
    const place = captureScrollAnchor(paneRef.current);
    setLoadedContent(null);
    setReloadKey((k) => k + 1);
    restoreScrollAnchor(() => paneRef.current, place);
  }, []);
  const contentKey = editorContentKey(bookSlug, path, reloadKey);
  const [loadedContent, setLoadedContent] = useState<{ key: string; content: string } | null>(null);
  const content = loadedContent !== null && loadedContent.key === contentKey ? loadedContent.content : null;

  /** Last content known to match disk (load or self-save) — the staleness baseline, per file. */
  const lastDiskRef = useRef<{ key: string; content: string } | null>(null);
  const lastDiskContent = useCallback(
    (): string | null => (lastDiskRef.current !== null && lastDiskRef.current.key === contentKey ? lastDiskRef.current.content : null),
    [contentKey],
  );

  useEffect(() => {
    let cancelled = false;
    const key = contentKey;
    window.novelEngine.files
      .read(bookSlug, path)
      .then((text) => {
        if (cancelled) return;
        setLoadedContent({ key, content: text });
        lastDiskRef.current = { key, content: text };
      })
      .catch(() => {
        // Missing file (e.g. a new notes.md) — start empty.
        if (cancelled) return;
        setLoadedContent({ key, content: '' });
        lastDiskRef.current = { key, content: '' };
      });
    return () => {
      cancelled = true;
    };
  }, [bookSlug, path, contentKey]);

  // ── External changes (agent write, save from the other surface, revert) ───
  const revision = useFileChangeStore((s) => s.revision);
  const [externalChange, setExternalChange] = useState(false);
  useEffect(() => setExternalChange(false), [bookSlug, path, reloadKey]);
  /** The editor (set below) — declared early so change detection can ask whether it has unsaved work. */
  const editorApiRef = useRef<EditorApi | null>(null);
  useEffect(() => {
    const baseline = lastDiskContent();
    if (baseline === null) return;
    let cancelled = false;
    window.novelEngine.files
      .read(bookSlug, path)
      .then((disk) => {
        if (cancelled || disk === baseline) return;
        // Nothing unsaved here: just show the new version. With unsaved
        // work, the writer chooses (Reload / Keep mine).
        if (editorApiRef.current?.isDirty()) setExternalChange(true);
        else reloadKeepingPlace();
      })
      .catch(() => {
        // Deleted on disk — a save will recreate it; ignore.
      });
    return () => {
      cancelled = true;
    };
    // Deliberately revision-only: "did the last file-change signal touch the
    // file this editor loaded?" Self-saves update lastDiskRef, so never flag.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [revision]);

  /** Save from either editor; skips a write identical to what is on disk. */
  const saveContent = useCallback(
    async (text: string): Promise<void> => {
      const baseline = lastDiskContent();
      if (text === baseline) return;
      // Never write while chapter folders are being renamed, or into a chapter
      // folder that has since moved or been archived — writing would recreate
      // it under its old name as a phantom chapter.
      if (useOpenEditorStore.getState().restructuring === bookSlug) {
        throw new Error('Chapters are being rearranged — try saving again in a moment.');
      }
      const chapterFolder = /^chapters\/([^/]+)\//.exec(path)?.[1];
      if (chapterFolder && !(await window.novelEngine.files.exists(bookSlug, `chapters/${chapterFolder}`))) {
        throw new Error(`Chapter folder "${chapterFolder}" has moved, so this save was skipped rather than recreate it.`);
      }
      // Never silently overwrite a version written since this editor loaded
      // the file (e.g. by an agent): the writer picks Reload or Keep mine first.
      // And never recreate a file that was moved or archived from under the
      // editor (a new, still-empty file is fine to create).
      if (baseline !== null) {
        const disk = await window.novelEngine.files.read(bookSlug, path).catch(() => null);
        if (disk === null && baseline !== '') {
          throw new Error(`${path} was moved or removed, so this save was skipped rather than recreate it.`);
        }
        if (disk !== null && disk !== baseline) {
          if (editorApiRef.current?.isDirty()) setExternalChange(true);
          throw new Error(`${path} changed outside the editor since you opened it — choose Reload or Keep mine first.`);
        }
      }
      const key = contentKey;
      await window.novelEngine.files.write(bookSlug, path, text);
      lastDiskRef.current = { key, content: text };
      // Let an editor of the same file elsewhere (if any) notice the new version.
      useFileChangeStore.getState().notifyChange();
      // This exact text is on disk now, so a recovery copy of it is no longer needed.
      const kept = useUnsavedTextStore.getState();
      for (const item of kept.items.filter((i) => i.bookSlug === bookSlug && normalizeBookPath(i.path) === path && i.text === text)) {
        void kept.dismiss(item.id).catch((err: unknown) => console.error('Could not clear the recovery copy:', err));
      }
    },
    [bookSlug, path, contentKey, lastDiskContent],
  );

  const setEditorApi = useCallback((api: EditorApi | null) => {
    editorApiRef.current = api;
  }, []);

  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  // ── One editor per file: register with the open-editor list ────────────────
  const holder = useOpenEditorStore((s) => s.editors.find((e) => e.owner !== surface && e.bookSlug === bookSlug && e.path === path)?.owner);
  // Opening a file that's open in the other surface takes it over: that one
  // saves and closes, then this one loads the saved version.
  useEffect(() => {
    if (holder) void useOpenEditorStore.getState().takeOver(surface, bookSlug, path);
  }, [holder, surface, bookSlug, path]);
  // When the other surface lets go of the file, load it afresh: it may have
  // saved changes there since this editor read it.
  const hadHolderRef = useRef(holder);
  useEffect(() => {
    if (hadHolderRef.current && !holder) reloadKeepingPlace();
    hadHolderRef.current = holder;
  }, [holder]);
  useEffect(() => {
    if (holder) return;
    const registered = useOpenEditorStore.getState().register({
      owner: surface,
      bookSlug,
      path,
      save: async () => {
        await editorApiRef.current?.save();
      },
      isDirty: () => editorApiRef.current?.isDirty() ?? false,
      keepUnsaved: () => {
        const api = editorApiRef.current;
        if (!api?.isDirty()) return;
        void useUnsavedTextStore.getState().keep(bookSlug, path, api.getMarkdown(), lastDiskContent() ?? '');
      },
      release: async () => {
        const api = editorApiRef.current;
        if (api?.isDirty()) {
          try {
            await api.save();
          } catch (err) {
            console.error(`Couldn't save ${path} before handing it over — keeping it for recovery:`, err);
            void useUnsavedTextStore.getState().keep(bookSlug, path, api.getMarkdown(), lastDiskContent() ?? '');
          }
        }
        onCloseRef.current();
      },
    });
    if (!registered) return;
    return () => useOpenEditorStore.getState().unregister(surface);
  }, [surface, bookSlug, path, holder, lastDiskContent]);

  // ── Follow renames/moves; close when archived ──────────────────────────────
  const moves = useOpenEditorStore((s) => s.moves);
  const handledSeqRef = useRef(useOpenEditorStore.getState().moves.at(-1)?.seq ?? 0);
  useEffect(() => {
    let current: string | null = path;
    for (const batch of moves) {
      if (batch.seq <= handledSeqRef.current) continue;
      handledSeqRef.current = batch.seq;
      if (batch.bookSlug !== bookSlug || current === null) continue;
      current = remapThroughBatch(current, batch.moves);
    }
    if (current !== path) onPathChange(current);
  }, [moves, bookSlug, path, onPathChange]);

  useImperativeHandle(
    ref,
    () => ({
      prepareModeSwitch: async () => {
        const api = editorApiRef.current;
        if (api?.isDirty()) {
          const markdown = api.getMarkdown();
          try {
            if (!locked) await saveContent(markdown);
          } catch (err) {
            console.error('Failed to save before switching editors:', err);
          }
          setLoadedContent({ key: contentKey, content: markdown });
        } else {
          const disk = lastDiskContent();
          if (disk !== null) setLoadedContent({ key: contentKey, content: disk });
        }
      },
      save: async () => {
        await editorApiRef.current?.save();
      },
      isDirty: () => editorApiRef.current?.isDirty() ?? false,
      hideRibbon,
      findAdapter: () => editorApiRef.current?.findAdapter?.() ?? null,
    }),
    [locked, saveContent, contentKey, lastDiskContent, hideRibbon],
  );

  const closeWithRibbon = (): void => {
    void hideRibbon().then(onClose);
  };

  const reloadFromDisk = (): void => {
    setExternalChange(false);
    reloadKeepingPlace();
  };

  /** A revert from the editor's own history panel wrote this version: it's what's on disk now. */
  const adoptRevertedVersion = (reverted: string): void => {
    lastDiskRef.current = { key: contentKey, content: reverted };
    setExternalChange(false);
  };

  /** Keep mine: accept the current disk version as the baseline, so the next save replaces it on purpose. */
  const keepMine = async (): Promise<void> => {
    const disk = await window.novelEngine.files.read(bookSlug, path).catch(() => null);
    if (disk !== null) lastDiskRef.current = { key: contentKey, content: disk };
    setExternalChange(false);
  };

  if (holder) {
    return (
      <div className="flex flex-1 items-center justify-center px-6 text-center text-sm text-ne-ink-faint">
        Saving and closing it in {SURFACE_NAMES[holder as EditorSurface] ?? 'the other view'}…
      </div>
    );
  }

  return (
    <div ref={paneRef} data-editor-pane className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
      {/* The ribbon: banners + the editor's own header rows, over the text. */}
      <div
        ref={ribbonRef}
        data-editor-ribbon
        className={`absolute inset-x-0 top-0 z-20 bg-ne-bg1 shadow-[0_6px_14px_-8px_rgba(0,0,0,0.45)] ${
          ribbonLeaving ? 'ne-ribbon-out' : 'ne-ribbon-in'
        }`}
      >
      {(isTrackedDraft || locked) && (
        <div className="flex shrink-0 items-center gap-2 border-b border-ne-spark/30 bg-ne-spark/10 px-6 py-2">
          {locked ? (
            <>
              <span className="h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-ne-spark" />
              <p className="min-w-0 flex-1 text-xs text-ne-ink-dim">
                <strong className="text-ne-ink">An agent is working on this book — editing is paused.</strong>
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
      {externalChange && (
        <div className="flex shrink-0 items-center gap-2 border-b border-ne-brass/30 bg-ne-brass/10 px-6 py-2">
          <p className="min-w-0 flex-1 text-xs text-ne-ink-dim">
            This file changed outside the editor while you had unsaved changes. Reload discards yours; Keep mine replaces the other version when you save.
          </p>
          <button
            onClick={reloadFromDisk}
            className="shrink-0 rounded-md border border-ne-brass/40 bg-ne-bg2 px-2.5 py-1 text-[11px] font-semibold text-ne-brass transition-colors hover:bg-ne-brass/15"
          >
            Reload
          </button>
          <button
            onClick={() => void keepMine()}
            className="shrink-0 rounded-md border border-ne-line bg-ne-bg2 px-2.5 py-1 text-[11px] text-ne-ink-dim transition-colors hover:text-ne-ink"
          >
            Keep mine
          </button>
        </div>
      )}
        <div ref={setRibbonSlot} />
        {ribbonExtra}
      </div>
      {content !== null ? (
        mode === 'editor' ? (
          <WysiwygEditor
            key={`wysiwyg:${path}:${reloadKey}`}
            filePath={path}
            initialContent={content}
            baseContent={lastDiskContent() ?? undefined}
            disabled={locked}
            onSave={saveContent}
            onApi={setEditorApi}
            onClose={closeWithRibbon}
            onReverted={adoptRevertedVersion}
            ribbonSlot={ribbonSlot}
            topInset={ribbonHeight}
            layout={layout}
            leading={leading}
          />
        ) : (
          <FileEditor
            key={`raw:${path}:${reloadKey}`}
            filePath={path}
            initialContent={content}
            baseContent={lastDiskContent() ?? undefined}
            disabled={locked}
            onSave={saveContent}
            onApi={setEditorApi}
            onClose={closeWithRibbon}
            onReverted={adoptRevertedVersion}
            ribbonSlot={ribbonSlot}
            topInset={ribbonHeight}
            layout={layout}
          />
        )
      ) : (
        <div className="flex flex-1 items-center justify-center text-sm text-ne-ink-faint">Loading…</div>
      )}
      {showUserEdits && isTrackedDraft && (
        <UserEditsDiffModal
          bookSlug={bookSlug}
          filePath={path}
          chapterTitle={chapterTitle}
          onClose={() => setShowUserEdits(false)}
          onReverted={reloadKeepingPlace}
        />
      )}
    </div>
  );
});
