import { useEffect, useMemo, useRef, useState } from 'react';
import type { ChapterEditStatus } from '@domain/types';
import { parseChapterFolder, RESTRUCTURE_TEMP_PREFIX, type ChapterSection } from '@domain/chapterLayout';
import { useFileChangeStore } from '../../stores/fileChangeStore';
import { STRUCTURE_LOCKED_HINT } from '../../hooks/useAgentBusy';
import { ActionMenu, useActionMenu, type ActionMenuItem } from '../common/ActionMenu';
import { ConfirmDialog } from '../common/ConfirmDialog';
import { Icon } from '../common/Icon';
import type { ChapterStructureApi } from './useChapterStructure';

// ── Chapter list (same source + parsing as the legacy ChaptersPanel) ─────────

/** copyright/dedication are the fixed front-matter slots; frontmatter is any other front-matter page. */
export type ChapterKind = 'copyright' | 'dedication' | 'frontmatter' | 'body' | 'backmatter';

export type ChapterInfo = {
  slug: string;
  number: number;
  title: string;
  wordCount: number;
  hasDraft: boolean;
  hasNotes: boolean;
  hasUserEdits: boolean;
  kind: ChapterKind;
};

function humanize(slug: string): string {
  return slug
    .split('-')
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');
}

function slugify(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/** Rail kind/title for a chapter folder, using the same rules as chapter restructuring; null if it isn't one. */
function parseChapterName(folderName: string): { number: number; title: string; kind: ChapterKind } | null {
  const parsed = parseChapterFolder(folderName);
  if (!parsed) return null;
  if (parsed.section === 'back') return { number: parsed.number, title: humanize(parsed.titleSlug), kind: 'backmatter' };
  if (parsed.section === 'body') return { number: parsed.number, title: humanize(parsed.titleSlug), kind: 'body' };
  if (parsed.fixed) {
    return parsed.number === 0
      ? { number: 0, title: 'Copyright', kind: 'copyright' }
      : { number: 1, title: 'Dedication', kind: 'dedication' };
  }
  return { number: parsed.number, title: humanize(parsed.titleSlug), kind: 'frontmatter' };
}

/** A folder under chapters/ that isn't a chapter. */
export type OddFolder = {
  name: string;
  /** A temporary folder left by an interrupted chapter change — needs fixing. */
  leftover: boolean;
};

const KIND_ORDER: Record<ChapterKind, number> = {
  copyright: 0,
  dedication: 1,
  frontmatter: 2,
  body: 3,
  backmatter: 4,
};

/** The section a chapter belongs to in the rail (and in chapter restructuring). */
export function sectionOf(kind: ChapterKind): ChapterSection {
  if (kind === 'body') return 'body';
  if (kind === 'backmatter') return 'back';
  return 'front';
}

/** Copyright and dedication keep their slots; everything else can be moved and renamed. */
function isFixed(kind: ChapterKind): boolean {
  return kind === 'copyright' || kind === 'dedication';
}

/**
 * Chapter inventory for the manuscript screen — same listDir + wordCount +
 * exists checks ChaptersPanel performs, refreshed on every file change.
 */
export function useChapterList(activeSlug: string): { chapters: ChapterInfo[]; oddFolders: OddFolder[]; loading: boolean } {
  const revision = useFileChangeStore((s) => s.revision);
  const [chapters, setChapters] = useState<ChapterInfo[]>([]);
  const [oddFolders, setOddFolders] = useState<OddFolder[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!activeSlug) {
      setChapters([]);
      setOddFolders([]);
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);

    (async () => {
      try {
        const entries = await window.novelEngine.files.listDir(activeSlug, 'chapters');
        if (cancelled) return;

        // Folders that aren't chapters are listed separately (never as movable rows):
        // a .restructure-… leftover needs fixing; anything else is just shown.
        const dirs = entries.filter((e) => e.isDirectory);
        const chapterDirs = dirs.filter((e) => !e.name.startsWith('.') && parseChapterName(e.name) !== null);
        const odd = dirs
          .filter((e) => !chapterDirs.includes(e) && (!e.name.startsWith('.') || e.name.startsWith(RESTRUCTURE_TEMP_PREFIX)))
          .map((e) => ({ name: e.name, leftover: e.name.startsWith(RESTRUCTURE_TEMP_PREFIX) }));
        if (!cancelled) setOddFolders(odd);
        if (chapterDirs.length === 0) {
          if (!cancelled) {
            setChapters([]);
            setLoading(false);
          }
          return;
        }

        const wordCounts = await window.novelEngine.books.wordCount(activeSlug);
        if (cancelled) return;
        const wordCountMap = new Map(wordCounts.map((wc) => [wc.slug, wc.wordCount]));

        let editStatuses: ChapterEditStatus[] = [];
        try {
          editStatuses = await window.novelEngine.versions.getChapterEditStatuses(activeSlug);
        } catch { /* badge is best-effort — ignore */ }
        if (cancelled) return;
        const editedSet = new Set(
          editStatuses.filter((s) => s.hasUserEdits).map((s) => s.chapterSlug),
        );

        const infos = await Promise.all(
          chapterDirs.map(async (dir) => {
            const { number, title, kind } = parseChapterName(dir.name) ?? { number: 0, title: dir.name, kind: 'body' as const };
            let hasDraft = false;
            let hasNotes = false;
            try {
              hasDraft = await window.novelEngine.files.exists(activeSlug, `chapters/${dir.name}/draft.md`);
            } catch { /* treat as no draft */ }
            try {
              hasNotes = await window.novelEngine.files.exists(activeSlug, `chapters/${dir.name}/notes.md`);
            } catch { /* treat as no notes */ }
            return { slug: dir.name, number, title, wordCount: wordCountMap.get(dir.name) ?? 0, hasDraft, hasNotes, hasUserEdits: editedSet.has(dir.name), kind };
          }),
        );

        infos.sort((a, b) => {
          const kindDiff = KIND_ORDER[a.kind] - KIND_ORDER[b.kind];
          return kindDiff !== 0 ? kindDiff : a.number - b.number;
        });

        if (!cancelled) {
          setChapters(infos);
          setLoading(false);
        }
      } catch {
        if (!cancelled) {
          setChapters([]);
          setOddFolders([]);
          setLoading(false);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [activeSlug, revision]);

  return { chapters, oddFolders, loading };
}

// ── Rail ──────────────────────────────────────────────────────────────────────

type ChapterRailProps = {
  activeSlug: string;
  chapters: ChapterInfo[];
  loading: boolean;
  selectedSlug: string | null;
  onSelect: (slug: string) => void;
  onOpenNotes: (slug: string) => void;
  onDeepDive: (slug: string) => void;
  isDeepDiving: boolean;
  /** Restructuring (reorder, rename, insert, move, archive, undo) — see useChapterStructure. */
  structure: ChapterStructureApi;
  /** Folders under chapters/ that aren't chapters (shown apart, never movable). */
  oddFolders?: OddFolder[];
};

type DropTarget = { slug: string; position: 'before' | 'after' };

const DRAG_TYPE = 'application/x-novel-engine-chapter';

function RenameBox({
  initial,
  onCommit,
  onCancel,
}: {
  initial: string;
  onCommit: (title: string) => void;
  onCancel: () => void;
}): React.ReactElement {
  const [value, setValue] = useState(initial);
  const doneRef = useRef(false);
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    ref.current?.focus();
    ref.current?.select();
  }, []);
  const finish = (commit: boolean): void => {
    if (doneRef.current) return;
    doneRef.current = true;
    if (commit && value.trim() && value.trim() !== initial) onCommit(value.trim());
    else onCancel();
  };
  return (
    <input
      ref={ref}
      aria-label={`New title for ${initial}`}
      value={value}
      onChange={(e) => setValue(e.target.value)}
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Enter') finish(true);
        if (e.key === 'Escape') finish(false);
      }}
      onBlur={() => finish(true)}
      className="w-full rounded border border-ne-brass/60 bg-ne-bg0 px-1 py-0.5 text-[12.5px] text-ne-ink outline-none"
    />
  );
}

function ChapterRow({
  chapter,
  isSelected,
  locked,
  renaming,
  menuItems,
  dropIndicator,
  dragging,
  onSelect,
  onCommitRename,
  onCancelRename,
  dragHandlers,
}: {
  chapter: ChapterInfo;
  isSelected: boolean;
  locked: boolean;
  renaming: boolean;
  menuItems: ActionMenuItem[] | null;
  dropIndicator: 'before' | 'after' | null;
  dragging: boolean;
  onSelect: () => void;
  onCommitRename: (title: string) => void;
  onCancelRename: () => void;
  dragHandlers: React.HTMLAttributes<HTMLDivElement> & { draggable: boolean };
}): React.ReactElement {
  const menu = useActionMenu();
  const isCopyright = chapter.kind === 'copyright';
  const movable = !isFixed(chapter.kind);
  const label = `Actions for ${chapter.title}`;

  return (
    <div
      className={`group relative ${dragging ? 'opacity-40' : ''}`}
      data-chapter={chapter.slug}
      {...dragHandlers}
    >
      {dropIndicator === 'before' && (
        <div className="pointer-events-none absolute inset-x-1 -top-px z-10 h-0.5 rounded bg-ne-brass" />
      )}
      {movable && (
        <span
          aria-hidden="true"
          title={locked ? STRUCTURE_LOCKED_HINT : 'Drag to reorder'}
          className={`absolute left-0 top-1/2 -translate-y-1/2 px-0.5 opacity-0 transition-opacity group-hover:opacity-100 ${
            locked ? 'cursor-not-allowed text-ne-ink-faint/40' : 'cursor-grab text-ne-ink-faint'
          }`}
        >
          <Icon name="grip" size={11} />
        </span>
      )}
      <button
        onClick={onSelect}
        onContextMenu={menuItems ? menu.triggerProps.onContextMenu : undefined}
        onKeyDown={menuItems ? menu.triggerProps.onKeyDown : undefined}
        className={`flex w-full items-center gap-2.5 rounded-md py-2 pl-3 pr-2.5 text-left transition-colors ${
          isSelected ? 'bg-ne-brass-dim' : 'hover:bg-ne-bg1'
        }`}
      >
        <span
          className={`w-5 shrink-0 text-right font-ne-serif text-sm ${
            isSelected ? 'text-ne-brass-hi' : 'text-ne-ink-faint'
          }`}
        >
          {chapter.kind === 'backmatter' ? `z${chapter.number}` : chapter.number}
        </span>
        <span className="min-w-0 flex-1">
          {renaming ? (
            <RenameBox initial={chapter.title} onCommit={onCommitRename} onCancel={onCancelRename} />
          ) : (
            <span
              className={`block truncate text-[12.5px] font-medium ${
                isSelected ? 'text-ne-ink' : 'text-ne-ink-dim'
              }`}
            >
              {chapter.title}
            </span>
          )}
          <span className="block text-[10.5px] tabular-nums text-ne-ink-faint">
            {chapter.wordCount > 0 ? `${chapter.wordCount.toLocaleString()} words` : '—'}
          </span>
        </span>
        {isCopyright ? (
          <span className="shrink-0 rounded border border-ne-line px-1.5 py-0.5 text-[9px] font-bold tracking-[0.06em] text-ne-ink-faint">
            AUTO
          </span>
        ) : chapter.hasDraft && chapter.hasUserEdits ? (
          <span className="shrink-0 rounded border border-ne-brass/40 bg-ne-brass/15 px-1.5 py-0.5 text-[9px] font-bold tracking-[0.06em] text-ne-brass">
            EDITED
          </span>
        ) : chapter.hasDraft ? (
          <span className="shrink-0 rounded border border-ne-spark/30 bg-ne-spark/15 px-1.5 py-0.5 text-[9px] font-bold tracking-[0.06em] text-ne-spark">
            DRAFT
          </span>
        ) : (
          <span className="shrink-0 rounded border border-ne-line px-1.5 py-0.5 text-[9px] font-bold tracking-[0.06em] text-ne-ink-faint">
            EMPTY
          </span>
        )}
      </button>

      {/* ⋯ menu — hover or keyboard focus reveals it (copyright is display-only) */}
      {menuItems && (
        <button
          type="button"
          aria-label={label}
          aria-haspopup="menu"
          title="Chapter actions"
          onClick={(e) => {
            e.stopPropagation();
            menu.openFromElement(e.currentTarget);
          }}
          className="absolute right-1 top-1 rounded bg-ne-bg1/80 p-0.5 text-ne-ink-faint opacity-0 transition-opacity hover:text-ne-ink focus:opacity-100 group-hover:opacity-100 group-focus-within:opacity-100"
        >
          <Icon name="more" size={13} />
        </button>
      )}
      {menu.anchor && menuItems && (
        <ActionMenu items={menuItems} anchor={menu.anchor} label={label} onClose={menu.close} />
      )}
      {dropIndicator === 'after' && (
        <div className="pointer-events-none absolute inset-x-1 -bottom-px z-10 h-0.5 rounded bg-ne-brass" />
      )}
    </div>
  );
}

/**
 * ~236px manuscript chapter rail — the book's table of contents: front
 * matter / story chapters / back matter. Rows drag to reorder within their
 * section; each row's ⋯ menu (or right-click) holds Notes, Deep Dive,
 * Rename, Insert, Move up/down, Move to another section and Archive.
 */
export function ChapterRail({
  activeSlug,
  chapters,
  loading,
  selectedSlug,
  onSelect,
  onOpenNotes,
  onDeepDive,
  isDeepDiving,
  structure,
  oddFolders = [],
}: ChapterRailProps): React.ReactElement {
  const notifyChange = useFileChangeStore((s) => s.notifyChange);

  const [addingBackMatter, setAddingBackMatter] = useState(false);
  const [newChapterTitle, setNewChapterTitle] = useState('');
  const [addingInProgress, setAddingInProgress] = useState(false);
  const [renamingSlug, setRenamingSlug] = useState<string | null>(null);
  const [inserting, setInserting] = useState<{ anchor: ChapterInfo; position: 'before' | 'after' } | null>(null);
  const [insertTitle, setInsertTitle] = useState('');
  const [drag, setDrag] = useState<{ slug: string; section: ChapterSection } | null>(null);
  const [dropTarget, setDropTarget] = useState<DropTarget | null>(null);

  const locked = structure.locked || structure.pending;

  const frontMatter = useMemo(
    () => chapters.filter((c) => sectionOf(c.kind) === 'front'),
    [chapters],
  );
  const bodyChapters = useMemo(() => chapters.filter((c) => c.kind === 'body'), [chapters]);
  const backMatter = useMemo(() => chapters.filter((c) => c.kind === 'backmatter'), [chapters]);

  const sectionRows = (section: ChapterSection): ChapterInfo[] =>
    section === 'front' ? frontMatter : section === 'body' ? bodyChapters : backMatter;
  /** The rows of a section that can move, in order (what the service reorders). */
  const movableIn = (section: ChapterSection): ChapterInfo[] => sectionRows(section).filter((c) => !isFixed(c.kind));

  const handleAddBackMatterChapter = async (): Promise<void> => {
    const title = newChapterTitle.trim();
    if (!title || addingInProgress) return;

    setAddingInProgress(true);
    try {
      const maxNum = backMatter.reduce((max, ch) => Math.max(max, ch.number), -1);
      const nextNum = maxNum + 1;
      const slug = slugify(title) || `chapter-${nextNum}`;
      const folderName = `z${nextNum}-${slug}`;

      await window.novelEngine.files.write(activeSlug, `chapters/${folderName}/draft.md`, `# ${title}\n\n`);

      setNewChapterTitle('');
      setAddingBackMatter(false);
      notifyChange();
      onSelect(folderName);
    } catch (err) {
      console.error('[ChapterRail] Failed to create back matter chapter:', err);
    } finally {
      setAddingInProgress(false);
    }
  };

  const moveBy = (chapter: ChapterInfo, delta: -1 | 1): void => {
    const section = sectionOf(chapter.kind);
    const order = movableIn(section).map((c) => c.slug);
    const i = order.indexOf(chapter.slug);
    const j = i + delta;
    if (i < 0 || j < 0 || j >= order.length) return;
    [order[i], order[j]] = [order[j], order[i]];
    void structure.reorder(section, order);
  };

  const menuItemsFor = (chapter: ChapterInfo): ActionMenuItem[] | null => {
    if (chapter.kind === 'copyright') return null;
    const section = sectionOf(chapter.kind);
    const fixed = isFixed(chapter.kind);
    const order = movableIn(section);
    const index = order.findIndex((c) => c.slug === chapter.slug);
    const structural = (item: Omit<ActionMenuItem, 'disabled' | 'hint'>): ActionMenuItem => ({
      ...item,
      disabled: locked,
      hint: STRUCTURE_LOCKED_HINT,
    });

    const items: ActionMenuItem[] = [
      {
        id: 'notes',
        label: chapter.hasNotes ? 'Notes' : 'Notes (new)',
        icon: 'pencil',
        onSelect: () => onOpenNotes(chapter.slug),
      },
    ];
    if (chapter.kind === 'body' && chapter.hasDraft) {
      items.push({
        id: 'deep-dive',
        label: isDeepDiving ? 'Deep Dive…' : 'Deep Dive (Lumen)',
        icon: 'sparkles',
        disabled: isDeepDiving,
        onSelect: () => onDeepDive(chapter.slug),
      });
    }
    if (!fixed) {
      items.push(
        structural({ id: 'rename', label: 'Rename', icon: 'pencil', separatorBefore: true, onSelect: () => setRenamingSlug(chapter.slug) }),
        structural({ id: 'insert-before', label: 'Insert chapter before', icon: 'plus', onSelect: () => setInserting({ anchor: chapter, position: 'before' }) }),
      );
    }
    items.push(
      structural({
        id: 'insert-after',
        label: 'Insert chapter after',
        icon: 'plus',
        separatorBefore: fixed,
        onSelect: () => setInserting({ anchor: chapter, position: 'after' }),
      }),
    );
    if (!fixed) {
      if (index > 0) items.push(structural({ id: 'move-up', label: 'Move up', icon: 'arrowUp', onSelect: () => moveBy(chapter, -1) }));
      if (index >= 0 && index < order.length - 1) {
        items.push(structural({ id: 'move-down', label: 'Move down', icon: 'arrowDown', onSelect: () => moveBy(chapter, 1) }));
      }
      const targets: { section: ChapterSection; label: string }[] =
        section === 'body'
          ? [{ section: 'front', label: 'Move to front matter' }, { section: 'back', label: 'Move to back matter' }]
          : [{ section: 'body', label: 'Move to story chapters' }];
      targets.forEach((t, i) =>
        items.push(
          structural({
            id: `to-${t.section}`,
            label: t.label,
            icon: 'folder',
            separatorBefore: i === 0,
            onSelect: () => void structure.moveToSection(chapter.slug, t.section),
          }),
        ),
      );
      items.push(
        structural({
          id: 'archive',
          label: 'Archive',
          icon: 'archive',
          separatorBefore: true,
          onSelect: () => void structure.archive(chapter.slug),
        }),
      );
    }
    return items;
  };

  // ── Drag and drop (native HTML5, within one section) ───────────────────────

  const dragHandlersFor = (chapter: ChapterInfo): React.HTMLAttributes<HTMLDivElement> & { draggable: boolean } => {
    const section = sectionOf(chapter.kind);
    const movable = !isFixed(chapter.kind);
    return {
      draggable: movable && !locked && renamingSlug === null,
      onDragStart: (e) => {
        if (!movable || locked) {
          e.preventDefault();
          return;
        }
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData(DRAG_TYPE, chapter.slug);
        e.dataTransfer.setData('text/plain', chapter.title);
        setDrag({ slug: chapter.slug, section });
      },
      onDragOver: (e) => {
        if (!drag || drag.section !== section || !movable) return; // only within a section
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
        const rect = e.currentTarget.getBoundingClientRect();
        const position = e.clientY < rect.top + rect.height / 2 ? 'before' : 'after';
        if (dropTarget?.slug !== chapter.slug || dropTarget.position !== position) {
          setDropTarget({ slug: chapter.slug, position });
        }
      },
      onDrop: (e) => {
        if (!drag || drag.section !== section || !movable) return;
        e.preventDefault();
        const target = dropTarget ?? { slug: chapter.slug, position: 'before' as const };
        const order = movableIn(section).map((c) => c.slug).filter((s) => s !== drag.slug);
        const at = order.indexOf(target.slug);
        if (at >= 0) {
          order.splice(target.position === 'before' ? at : at + 1, 0, drag.slug);
          const before = movableIn(section).map((c) => c.slug);
          if (order.join('/') !== before.join('/')) void structure.reorder(section, order);
        }
        setDrag(null);
        setDropTarget(null);
      },
      onDragEnd: () => {
        setDrag(null);
        setDropTarget(null);
      },
    };
  };

  const renderRow = (chapter: ChapterInfo): React.ReactElement => (
    <ChapterRow
      key={chapter.slug}
      chapter={chapter}
      isSelected={chapter.slug === selectedSlug}
      locked={locked}
      renaming={renamingSlug === chapter.slug}
      menuItems={menuItemsFor(chapter)}
      dropIndicator={dropTarget?.slug === chapter.slug && drag?.slug !== chapter.slug ? dropTarget.position : null}
      dragging={drag?.slug === chapter.slug}
      onSelect={() => onSelect(chapter.slug)}
      onCommitRename={(title) => {
        setRenamingSlug(null);
        void structure.rename(chapter.slug, title);
      }}
      onCancelRename={() => setRenamingSlug(null)}
      dragHandlers={dragHandlersFor(chapter)}
    />
  );

  const sectionHeader = (label: string): React.ReactElement => (
    <div className="px-2.5 pb-1 pt-4 text-[9.5px] font-bold tracking-[0.13em] text-ne-ink-faint first:pt-1">
      {label}
    </div>
  );

  const confirmInsert = (): void => {
    if (!inserting || !insertTitle.trim()) return;
    const { anchor, position } = inserting;
    setInserting(null);
    setInsertTitle('');
    void structure.insert(anchor.slug, position, insertTitle.trim());
  };

  return (
    <aside className="flex w-[236px] shrink-0 flex-col border-r border-ne-line bg-ne-bg0">
      <div className="min-h-0 flex-1 overflow-y-auto px-2 py-2">
        {loading && chapters.length === 0 ? (
          <div className="space-y-2 px-1 pt-2">
            {[1, 2, 3].map((i) => (
              <div key={i} className="h-11 animate-pulse rounded-md bg-ne-bg1" />
            ))}
          </div>
        ) : chapters.length === 0 ? (
          <div className="px-3 pt-6 text-center text-xs text-ne-ink-faint">
            Chapters appear here as Verity writes the first draft.
          </div>
        ) : (
          <>
            {frontMatter.length > 0 && (
              <>
                {sectionHeader('FRONT MATTER')}
                {frontMatter.map(renderRow)}
              </>
            )}
            {sectionHeader('STORY CHAPTERS')}
            {bodyChapters.length === 0 ? (
              <div className="px-3 py-2 text-[11px] text-ne-ink-faint">No story chapters yet.</div>
            ) : (
              bodyChapters.map(renderRow)
            )}
            {sectionHeader('BACK MATTER')}
            {backMatter.map(renderRow)}
            {oddFolders.some((f) => f.leftover) && (
              <>
                {sectionHeader('NEEDS ATTENTION')}
                {oddFolders
                  .filter((f) => f.leftover)
                  .map((f) => (
                    <div
                      key={f.name}
                      className="mx-1 mb-1 rounded-md border border-ne-sable/40 bg-ne-sable/10 px-2.5 py-2 text-[11px] text-ne-ink-dim"
                    >
                      <div className="break-all font-ne-mono text-[10.5px] text-ne-ink" title={`chapters/${f.name}`}>
                        chapters/{f.name}
                      </div>
                      <p className="mt-0.5">A chapter change was interrupted and left this folder behind. Nothing is lost.</p>
                      <div className="mt-1 flex gap-3">
                        <button
                          type="button"
                          onClick={() => void structure.recover()}
                          disabled={locked}
                          title={locked ? STRUCTURE_LOCKED_HINT : undefined}
                          className="font-semibold text-ne-brass hover:underline disabled:cursor-not-allowed disabled:opacity-50"
                        >
                          Fix now
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            window.novelEngine.files
                              .showInFolder(activeSlug, `chapters/${f.name}`)
                              .catch((err: unknown) => console.error('Show in file manager failed:', err));
                          }}
                          className="text-ne-ink-dim hover:text-ne-ink hover:underline"
                        >
                          Show in file manager
                        </button>
                      </div>
                    </div>
                  ))}
              </>
            )}
            {oddFolders.some((f) => !f.leftover) && (
              <>
                {sectionHeader('OTHER FOLDERS')}
                {oddFolders
                  .filter((f) => !f.leftover)
                  .map((f) => (
                    <div key={f.name} className="truncate px-2.5 py-1 text-[11px] text-ne-ink-faint" title="Not a chapter — its name doesn't start with a chapter number">
                      {f.name}
                    </div>
                  ))}
              </>
            )}
            {addingBackMatter ? (
              <div className="mt-1 flex items-center gap-1.5 rounded-md border border-ne-line bg-ne-bg1 px-2 py-1.5">
                <input
                  type="text"
                  value={newChapterTitle}
                  onChange={(e) => setNewChapterTitle(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void handleAddBackMatterChapter();
                    if (e.key === 'Escape') {
                      setAddingBackMatter(false);
                      setNewChapterTitle('');
                    }
                  }}
                  placeholder="Chapter title"
                  className="min-w-0 flex-1 bg-transparent text-xs text-ne-ink outline-none placeholder:text-ne-ink-faint"
                  // eslint-disable-next-line jsx-a11y/no-autofocus
                  autoFocus
                />
                <button
                  onClick={() => void handleAddBackMatterChapter()}
                  disabled={!newChapterTitle.trim() || addingInProgress}
                  className="shrink-0 rounded bg-gradient-to-b from-ne-brass-hi to-ne-brass px-2 py-0.5 text-[10px] font-semibold text-ne-bg0 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  {addingInProgress ? '…' : 'Add'}
                </button>
              </div>
            ) : (
              <button
                onClick={() => setAddingBackMatter(true)}
                className="mt-1 flex w-full items-center gap-1.5 rounded-md px-2.5 py-1.5 text-[11px] text-ne-ink-faint transition-colors hover:bg-ne-bg1 hover:text-ne-ink-dim"
              >
                <Icon name="plus" size={11} strokeWidth={2} />
                Add back matter
              </button>
            )}
          </>
        )}
      </div>

      {structure.notice && (
        <div
          role={structure.notice.tone === 'error' ? 'alert' : 'status'}
          className={`mx-2 mb-2 flex items-start gap-2 rounded-md border px-2.5 py-1.5 text-[11px] ${
            structure.notice.tone === 'error'
              ? 'border-ne-sable/40 bg-ne-sable/10 text-ne-ink'
              : 'border-ne-line bg-ne-bg1 text-ne-ink-dim'
          }`}
        >
          <span className="min-w-0 flex-1">{structure.notice.text}</span>
          {structure.notice.action && (
            <button
              type="button"
              onClick={() => void (structure.notice?.action === 'redo' ? structure.redo() : structure.undo())}
              disabled={locked}
              title={locked ? STRUCTURE_LOCKED_HINT : undefined}
              className="shrink-0 font-semibold text-ne-brass hover:underline disabled:cursor-not-allowed disabled:opacity-50"
            >
              {structure.notice.action === 'redo' ? 'Redo' : 'Undo'}
            </button>
          )}
          <button
            type="button"
            aria-label="Dismiss"
            onClick={structure.dismissNotice}
            className="shrink-0 text-ne-ink-faint hover:text-ne-ink"
          >
            <Icon name="x" size={10} strokeWidth={2} />
          </button>
        </div>
      )}

      {inserting && (
        <ConfirmDialog
          title={`Insert a chapter ${inserting.position} “${inserting.anchor.title}”`}
          confirmLabel="Insert"
          autoFocusConfirm={false}
          confirmDisabled={!insertTitle.trim()}
          onConfirm={confirmInsert}
          onCancel={() => {
            setInserting(null);
            setInsertTitle('');
          }}
        >
          <label className="block">
            <span className="mb-1 block">Chapter title</span>
            <input
              type="text"
              value={insertTitle}
              onChange={(e) => setInsertTitle(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') confirmInsert();
              }}
              // eslint-disable-next-line jsx-a11y/no-autofocus
              autoFocus
              className="w-full rounded-md border border-ne-line bg-ne-bg0 px-2 py-1 text-xs text-ne-ink outline-none focus:border-ne-brass/60"
            />
          </label>
          <p className="text-ne-ink-faint">The chapters after it are renumbered.</p>
        </ConfirmDialog>
      )}
    </aside>
  );
}
