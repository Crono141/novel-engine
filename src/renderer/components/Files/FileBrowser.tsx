import { useEffect, useState, useCallback, useRef } from 'react';
import type { FileEntry } from '@domain/types';
import { AGENT_FILE_ARCHIVE_WARNING, getFileActionPolicy, splitExtension } from '@domain/bookPaths';
import { useBookStore } from '../../stores/bookStore';
import { useFileChangeStore } from '../../stores/fileChangeStore';
import { useOpenEditorStore } from '../../stores/openEditorStore';
import { STRUCTURE_LOCKED_HINT, useStructureLocked } from '../../hooks/useAgentBusy';
import { ActionMenu, isTextEntryTarget, useActionMenu, type ActionMenuItem } from '../common/ActionMenu';
import { ConfirmDialog } from '../common/ConfirmDialog';
import { Icon } from '../common/Icon';
import { ArchiveGroup } from './ArchiveGroup';
import { MoveToDialog } from './MoveToDialog';

type FileBrowserProps = {
  currentPath: string;
  onNavigate: (path: string) => void;
  onFileSelect: (path: string) => void;
};

type BrowserLayout = 'grid' | 'list';

type FileMetadata = {
  wordCount: number | null;
  preview: string;
};

function getFileIcon(name: string, isDirectory: boolean): string {
  if (isDirectory) return '📂';
  if (name.endsWith('.md')) return '📄';
  if (name.endsWith('.json')) return '🔧';
  return '📎';
}

function getFileType(name: string, isDirectory: boolean): string {
  if (isDirectory) return 'Folder';
  if (name.endsWith('.md')) return 'Markdown';
  if (name.endsWith('.json')) return 'JSON';
  const ext = name.split('.').pop()?.toUpperCase();
  return ext ? `${ext} File` : 'File';
}

function countWordsInText(text: string): number {
  return text.split(/\s+/).filter((w) => w.length > 0).length;
}

function parseChapterName(folderName: string): { number: number; title: string } | null {
  const match = folderName.match(/^(\d+)-(.+)$/);
  if (!match) return null;
  const num = parseInt(match[1], 10);
  const title = match[2]
    .split('-')
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ');
  return { number: num, title };
}

function sortEntries(entries: FileEntry[], isChaptersDir: boolean): FileEntry[] {
  const dirs = entries.filter((e) => e.isDirectory);
  const files = entries.filter((e) => !e.isDirectory);

  const sortFn = isChaptersDir
    ? (a: FileEntry, b: FileEntry) => {
        const aNum = parseInt(a.name.match(/^(\d+)/)?.[1] ?? '999', 10);
        const bNum = parseInt(b.name.match(/^(\d+)/)?.[1] ?? '999', 10);
        return aNum - bNum;
      }
    : (a: FileEntry, b: FileEntry) => a.name.localeCompare(b.name);

  dirs.sort(sortFn);
  files.sort((a, b) => a.name.localeCompare(b.name));

  return [...dirs, ...files];
}

// ── Actions (⋯ / right-click menu) ───────────────────────────────────────────

type Notice = { text: string; tone: 'info' | 'error'; undo?: () => void };

type EntryActions = {
  menuItems: (entry: FileEntry) => ActionMenuItem[];
  renamingPath: string | null;
  commitRename: (entry: FileEntry, newName: string) => Promise<void>;
  cancelRename: () => void;
};

function RenameInput({
  entry,
  onCommit,
  onCancel,
}: {
  entry: FileEntry;
  onCommit: (newName: string) => Promise<void>;
  onCancel: () => void;
}): React.ReactElement {
  const [value, setValue] = useState(entry.name);
  const doneRef = useRef(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const input = inputRef.current;
    if (!input) return;
    input.focus();
    // Select the name without its extension, as file managers do.
    const { base } = entry.isDirectory ? { base: entry.name } : splitExtension(entry.name);
    input.setSelectionRange(0, base.length);
  }, [entry]);

  const finish = (commit: boolean): void => {
    if (doneRef.current) return;
    doneRef.current = true;
    if (commit && value.trim() && value.trim() !== entry.name) void onCommit(value.trim());
    else onCancel();
  };

  return (
    <input
      ref={inputRef}
      aria-label={`New name for ${entry.name}`}
      value={value}
      onChange={(e) => setValue(e.target.value)}
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Enter') finish(true);
        if (e.key === 'Escape') finish(false);
      }}
      onBlur={() => finish(true)}
      className="w-full rounded border border-ne-brass/60 bg-ne-bg0 px-1.5 py-0.5 text-sm text-ne-ink outline-none"
    />
  );
}

/**
 * The ⋯ button plus right-click / Shift+F10 / Menu-key handling for one
 * file or folder. Children render the card or row itself.
 */
function EntryShell({
  entry,
  actions,
  className,
  onOpen,
  children,
}: {
  entry: FileEntry;
  actions: EntryActions;
  className: string;
  onOpen: () => void;
  children: React.ReactNode;
}): React.ReactElement {
  const menu = useActionMenu();
  const label = `Actions for ${entry.name}`;
  return (
    <div
      role="button"
      tabIndex={0}
      aria-label={entry.name}
      onClick={onOpen}
      onContextMenu={menu.triggerProps.onContextMenu}
      onKeyDown={(e) => {
        menu.triggerProps.onKeyDown(e);
        if (e.defaultPrevented || isTextEntryTarget(e.target)) return;
        if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) {
          e.preventDefault();
          onOpen();
        }
        if (e.target === e.currentTarget && e.key === 'F2') {
          const rename = actions.menuItems(entry).find((i) => i.id === 'rename');
          if (rename && !rename.disabled) {
            e.preventDefault();
            rename.onSelect();
          }
        }
      }}
      className={`group relative outline-none focus-visible:ring-1 focus-visible:ring-ne-brass/60 ${className}`}
    >
      {children}
      <button
        type="button"
        aria-label={label}
        aria-haspopup="menu"
        title="More actions"
        onClick={(e) => {
          e.stopPropagation();
          menu.openFromElement(e.currentTarget);
        }}
        onKeyDown={(e) => e.stopPropagation()}
        className="absolute right-2 top-2 rounded p-0.5 text-zinc-500 opacity-0 transition-opacity hover:bg-zinc-200 hover:text-zinc-900 focus:opacity-100 group-hover:opacity-100 group-focus-within:opacity-100 dark:hover:bg-zinc-700 dark:hover:text-zinc-100"
      >
        <Icon name="more" size={14} />
      </button>
      {menu.anchor && (
        <ActionMenu items={actions.menuItems(entry)} anchor={menu.anchor} label={label} onClose={menu.close} />
      )}
    </div>
  );
}

function EntryName({
  entry,
  actions,
  className,
  children,
}: {
  entry: FileEntry;
  actions: EntryActions;
  className: string;
  children: React.ReactNode;
}): React.ReactElement {
  if (actions.renamingPath === entry.path) {
    return (
      <RenameInput
        entry={entry}
        onCommit={(name) => actions.commitRename(entry, name)}
        onCancel={actions.cancelRename}
      />
    );
  }
  return <div className={className}>{children}</div>;
}

function FileCardGrid({
  entries,
  metadata,
  isChaptersDir,
  actions,
  onNavigate,
  onFileSelect,
}: {
  entries: FileEntry[];
  metadata: Map<string, FileMetadata>;
  isChaptersDir: boolean;
  actions: EntryActions;
  onNavigate: (path: string) => void;
  onFileSelect: (path: string) => void;
}): React.ReactElement {
  return (
    <div className="grid grid-cols-[repeat(auto-fill,minmax(160px,1fr))] gap-3">
      {entries.map((entry) => (
        <FileCard
          key={entry.path}
          entry={entry}
          metadata={metadata.get(entry.path) ?? null}
          isChaptersDir={isChaptersDir}
          actions={actions}
          onOpen={() => (entry.isDirectory ? onNavigate(entry.path) : onFileSelect(entry.path))}
          onFileSelect={onFileSelect}
        />
      ))}
    </div>
  );
}

function FileCard({
  entry,
  metadata,
  isChaptersDir,
  actions,
  onOpen,
  onFileSelect,
}: {
  entry: FileEntry;
  metadata: FileMetadata | null;
  isChaptersDir: boolean;
  actions: EntryActions;
  onOpen: () => void;
  onFileSelect: (path: string) => void;
}): React.ReactElement {
  const icon = getFileIcon(entry.name, entry.isDirectory);
  const chapterInfo = isChaptersDir && entry.isDirectory ? parseChapterName(entry.name) : null;

  return (
    <EntryShell
      entry={entry}
      actions={actions}
      onOpen={onOpen}
      className="rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900 p-4 hover:border-zinc-400 dark:hover:border-zinc-700 hover:bg-zinc-100 dark:hover:bg-zinc-800/80 cursor-pointer transition-colors"
    >
      {/* Icon and name */}
      <div className="flex items-start gap-3">
        <span className="text-2xl shrink-0">{icon}</span>
        <div className="min-w-0 flex-1">
          {chapterInfo ? (
            <>
              <div className="text-sm font-medium text-zinc-800 dark:text-zinc-200 truncate">
                Chapter {chapterInfo.number}
              </div>
              <div className="text-xs text-zinc-500 dark:text-zinc-400 truncate">{chapterInfo.title}</div>
            </>
          ) : (
            <EntryName
              entry={entry}
              actions={actions}
              className="text-sm font-medium text-zinc-800 dark:text-zinc-200 truncate"
            >
              {entry.isDirectory ? entry.name : entry.name.replace(/\.md$/, '')}
            </EntryName>
          )}

          {/* Metadata line */}
          {entry.isDirectory ? (
            <div className="mt-1 text-xs text-zinc-500">
              {entry.children?.length ?? 0} item{(entry.children?.length ?? 0) !== 1 ? 's' : ''}
            </div>
          ) : (
            <div className="mt-1 flex items-center gap-2">
              {metadata?.wordCount !== null && metadata?.wordCount !== undefined && (
                <span className="rounded bg-zinc-100 dark:bg-zinc-800 px-1.5 py-0.5 text-[10px] text-zinc-500 dark:text-zinc-400">
                  {metadata.wordCount.toLocaleString()} words
                </span>
              )}
            </div>
          )}

          {/* Preview for markdown files */}
          {!entry.isDirectory && metadata?.preview && (
            <div className="mt-2 text-xs text-zinc-500 line-clamp-2 leading-relaxed">
              {metadata.preview}
            </div>
          )}

          {/* Chapter quick-access links */}
          {chapterInfo && entry.isDirectory && (
            <div className="mt-2 flex gap-2">
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  onFileSelect(`${entry.path}/draft.md`);
                }}
                onKeyDown={(e) => e.stopPropagation()}
                className="rounded bg-zinc-100 dark:bg-zinc-800 px-2 py-0.5 text-[10px] text-zinc-500 dark:text-zinc-400 hover:bg-zinc-200 dark:hover:bg-zinc-700 hover:text-zinc-800 dark:hover:text-zinc-200 transition-colors"
              >
                Draft
              </button>
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  onFileSelect(`${entry.path}/notes.md`);
                }}
                onKeyDown={(e) => e.stopPropagation()}
                className="rounded bg-zinc-100 dark:bg-zinc-800 px-2 py-0.5 text-[10px] text-zinc-500 dark:text-zinc-400 hover:bg-zinc-200 dark:hover:bg-zinc-700 hover:text-zinc-800 dark:hover:text-zinc-200 transition-colors"
              >
                Notes
              </button>
            </div>
          )}
        </div>
      </div>
    </EntryShell>
  );
}

function FileListView({
  entries,
  metadata,
  isChaptersDir,
  actions,
  onNavigate,
  onFileSelect,
}: {
  entries: FileEntry[];
  metadata: Map<string, FileMetadata>;
  isChaptersDir: boolean;
  actions: EntryActions;
  onNavigate: (path: string) => void;
  onFileSelect: (path: string) => void;
}): React.ReactElement {
  return (
    <div className="w-full">
      {/* Header */}
      <div className="flex items-center gap-4 border-b border-zinc-200 dark:border-zinc-800 px-4 py-2 text-xs font-medium uppercase tracking-wider text-zinc-500">
        <div className="w-8" />
        <div className="flex-1">Name</div>
        <div className="w-24 text-right">Type</div>
        <div className="w-24 text-right">Words</div>
        <div className="w-8" />
      </div>

      {/* Rows */}
      {entries.map((entry) => {
        const icon = getFileIcon(entry.name, entry.isDirectory);
        const fileType = getFileType(entry.name, entry.isDirectory);
        const meta = metadata.get(entry.path);
        const chapterInfo = isChaptersDir && entry.isDirectory ? parseChapterName(entry.name) : null;

        return (
          <EntryShell
            key={entry.path}
            entry={entry}
            actions={actions}
            onOpen={() => (entry.isDirectory ? onNavigate(entry.path) : onFileSelect(entry.path))}
            className="flex items-center gap-4 border-b border-zinc-200 dark:border-zinc-800/50 px-4 py-2 cursor-pointer hover:bg-zinc-200/50 dark:hover:bg-zinc-800/50 transition-colors"
          >
            <div className="w-8 text-center shrink-0">{icon}</div>
            <div className="flex-1 min-w-0">
              {chapterInfo ? (
                <span className="text-sm text-zinc-800 dark:text-zinc-200 truncate block">
                  {`Chapter ${chapterInfo.number}: ${chapterInfo.title}`}
                </span>
              ) : (
                <EntryName
                  entry={entry}
                  actions={actions}
                  className="text-sm text-zinc-800 dark:text-zinc-200 truncate block"
                >
                  {entry.name}
                </EntryName>
              )}
            </div>
            <div className="w-24 text-right text-xs text-zinc-500 shrink-0">{fileType}</div>
            <div className="w-24 text-right text-xs text-zinc-500 shrink-0">
              {meta?.wordCount !== null && meta?.wordCount !== undefined
                ? meta.wordCount.toLocaleString()
                : entry.isDirectory
                  ? `${entry.children?.length ?? 0} items`
                  : '—'}
            </div>
            <div className="w-8 shrink-0" />
          </EntryShell>
        );
      })}
    </div>
  );
}

/**
 * Menu contents and the side effects behind them. Everything that changes
 * the book goes through `window.novelEngine.files.*`, which enforces the
 * same rules again in the main process.
 */
function useEntryActions(
  activeSlug: string,
  onChanged: () => void,
  onNotice: (notice: Notice) => void,
): EntryActions & {
  moving: FileEntry | null;
  setMoving: (entry: FileEntry | null) => void;
  moveBusy: boolean;
  confirmMove: (destFolder: string) => Promise<void>;
  archiving: FileEntry | null;
  setArchiving: (entry: FileEntry | null) => void;
  archiveBusy: boolean;
  confirmArchive: () => Promise<void>;
} {
  const locked = useStructureLocked(activeSlug);
  const [renamingPath, setRenamingPath] = useState<string | null>(null);
  const [moving, setMoving] = useState<FileEntry | null>(null);
  const [moveBusy, setMoveBusy] = useState(false);
  const [archiving, setArchiving] = useState<FileEntry | null>(null);
  const [archiveBusy, setArchiveBusy] = useState(false);

  const fail = useCallback(
    (err: unknown, fallback: string) => {
      console.error(fallback, err);
      onNotice({ text: err instanceof Error ? err.message : fallback, tone: 'error' });
    },
    [onNotice],
  );

  const archiveNow = useCallback(
    async (entry: FileEntry): Promise<void> => {
      const openEditor = useOpenEditorStore.getState();
      await openEditor.saveIfAffected(activeSlug, entry.path);
      const archivedPath = await window.novelEngine.files.archive(activeSlug, entry.path);
      openEditor.notifyMoved(activeSlug, entry.path, null);
      onChanged();
      onNotice({
        text: `Archived “${entry.name}”. It's in Archive at the bottom of the Book view.`,
        tone: 'info',
        undo: () => {
          window.novelEngine.files
            .restore(activeSlug, archivedPath)
            .then(() => {
              onChanged();
              onNotice({ text: `Restored “${entry.name}”.`, tone: 'info' });
            })
            .catch((err: unknown) => fail(err, 'Restore failed.'));
        },
      });
    },
    [activeSlug, onChanged, onNotice, fail],
  );

  const menuItems = (entry: FileEntry): ActionMenuItem[] => {
    const policy = getFileActionPolicy(entry.path, entry.isDirectory, activeSlug);
    const items: ActionMenuItem[] = [];
    if (!entry.isDirectory) {
      items.push({
        id: 'open',
        label: 'Open with default app',
        icon: 'external',
        onSelect: () => {
          window.novelEngine.books
            .getAbsolutePath(activeSlug, entry.path)
            .then((abs) => window.novelEngine.shell.openPath(abs))
            .catch((err: unknown) => fail(err, 'Could not open the file.'));
        },
      });
    }
    if (policy.canRename) {
      items.push({
        id: 'rename',
        label: 'Rename',
        icon: 'pencil',
        disabled: locked,
        hint: STRUCTURE_LOCKED_HINT,
        onSelect: () => setRenamingPath(entry.path),
      });
    }
    if (policy.canDuplicate) {
      items.push({
        id: 'duplicate',
        label: 'Duplicate',
        icon: 'copy',
        onSelect: () => {
          window.novelEngine.files
            .duplicate(activeSlug, entry.path)
            .then((copyPath) => {
              onChanged();
              onNotice({ text: `Made a copy: ${copyPath.slice(copyPath.lastIndexOf('/') + 1)}.`, tone: 'info' });
            })
            .catch((err: unknown) => fail(err, 'Duplicate failed.'));
        },
      });
    }
    if (policy.canMove) {
      items.push({
        id: 'move',
        label: 'Move to…',
        icon: 'folder',
        disabled: locked,
        hint: STRUCTURE_LOCKED_HINT,
        onSelect: () => setMoving(entry),
      });
    }
    items.push(
      {
        id: 'show',
        label: 'Show in file manager',
        icon: 'folder',
        separatorBefore: items.length > 0,
        onSelect: () => {
          window.novelEngine.files
            .showInFolder(activeSlug, entry.path)
            .catch((err: unknown) => fail(err, 'Could not open the file manager.'));
        },
      },
      {
        id: 'copy-path',
        label: 'Copy path',
        icon: 'copy',
        onSelect: () => {
          window.novelEngine.files
            .copyPath(activeSlug, entry.path)
            .then(() => onNotice({ text: 'Path copied.', tone: 'info' }))
            .catch((err: unknown) => fail(err, 'Could not copy the path.'));
        },
      },
    );
    if (policy.canArchive) {
      items.push({
        id: 'archive',
        label: 'Archive',
        icon: 'archive',
        separatorBefore: true,
        disabled: locked,
        hint: STRUCTURE_LOCKED_HINT,
        onSelect: () => {
          if (policy.archiveWarning) {
            setArchiving(entry);
          } else {
            archiveNow(entry).catch((err: unknown) => fail(err, 'Archive failed.'));
          }
        },
      });
    }
    return items;
  };

  const commitRename = async (entry: FileEntry, newName: string): Promise<void> => {
    setRenamingPath(null);
    try {
      const openEditor = useOpenEditorStore.getState();
      await openEditor.saveIfAffected(activeSlug, entry.path);
      const renamedTo = await window.novelEngine.files.rename(activeSlug, entry.path, newName);
      openEditor.notifyMoved(activeSlug, entry.path, renamedTo);
      onChanged();
    } catch (err) {
      fail(err, 'Rename failed.');
    }
  };

  const confirmMove = async (destFolder: string): Promise<void> => {
    if (!moving) return;
    setMoveBusy(true);
    try {
      const openEditor = useOpenEditorStore.getState();
      await openEditor.saveIfAffected(activeSlug, moving.path);
      const movedTo = await window.novelEngine.files.move(activeSlug, moving.path, destFolder);
      openEditor.notifyMoved(activeSlug, moving.path, movedTo);
      onNotice({ text: `Moved “${moving.name}” to ${destFolder || 'the top of the book'}.`, tone: 'info' });
      setMoving(null);
      onChanged();
    } catch (err) {
      fail(err, 'Move failed.');
    } finally {
      setMoveBusy(false);
    }
  };

  const confirmArchive = async (): Promise<void> => {
    if (!archiving) return;
    setArchiveBusy(true);
    try {
      await archiveNow(archiving);
      setArchiving(null);
    } catch (err) {
      fail(err, 'Archive failed.');
    } finally {
      setArchiveBusy(false);
    }
  };

  return {
    menuItems,
    renamingPath,
    commitRename,
    cancelRename: () => setRenamingPath(null),
    moving,
    setMoving,
    moveBusy,
    confirmMove,
    archiving,
    setArchiving,
    archiveBusy,
    confirmArchive,
  };
}

function NoticeBar({ notice, onDismiss }: { notice: Notice; onDismiss: () => void }): React.ReactElement {
  return (
    <div
      role={notice.tone === 'error' ? 'alert' : 'status'}
      className={`mx-6 mb-2 flex items-center gap-3 rounded-md border px-3 py-1.5 text-xs ${
        notice.tone === 'error'
          ? 'border-ne-sable/40 bg-ne-sable/10 text-ne-ink'
          : 'border-ne-line bg-ne-bg1 text-ne-ink-dim'
      }`}
    >
      <span className="min-w-0 flex-1">{notice.text}</span>
      {notice.undo && (
        <button
          type="button"
          onClick={() => {
            notice.undo?.();
            onDismiss();
          }}
          className="shrink-0 font-semibold text-ne-brass hover:underline"
        >
          Undo
        </button>
      )}
      <button type="button" aria-label="Dismiss" onClick={onDismiss} className="shrink-0 text-ne-ink-faint hover:text-ne-ink">
        <Icon name="x" size={11} strokeWidth={2} />
      </button>
    </div>
  );
}

const NOTICE_MS = 8000;

export function FileBrowser({
  currentPath,
  onNavigate,
  onFileSelect,
}: FileBrowserProps): React.ReactElement {
  const { activeSlug } = useBookStore();
  const revision = useFileChangeStore((s) => s.revision);
  const notifyChange = useFileChangeStore((s) => s.notifyChange);
  const [entries, setEntries] = useState<FileEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [layout, setLayout] = useState<BrowserLayout>('grid');
  const [metadata, setMetadata] = useState<Map<string, FileMetadata>>(new Map());
  const [notice, setNotice] = useState<Notice | null>(null);
  /** Which book/folder `entries` belongs to — refreshes of the same folder keep it on screen. */
  const [loadedKey, setLoadedKey] = useState<string | null>(null);
  const listingKey = `${activeSlug}:${currentPath}`;

  const isChaptersDir = currentPath === 'chapters';

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), NOTICE_MS);
    return () => clearTimeout(timer);
  }, [notice]);

  const actions = useEntryActions(activeSlug, notifyChange, setNotice);

  // Load directory listing (re-runs when files change on disk)
  useEffect(() => {
    if (!activeSlug) {
      setEntries([]);
      return;
    }

    let cancelled = false;
    setLoading(true);
    setError(null);
    setMetadata(new Map());

    const loadDir = async () => {
      try {
        const fullTree = await window.novelEngine.files.listDir(activeSlug, currentPath || undefined);
        if (cancelled) return;

        // If we requested a subdirectory, `listDir` may return the full tree.
        // We need to find the entries at the current path level.
        let dirEntries: FileEntry[];

        if (!currentPath) {
          // Root level
          dirEntries = fullTree;
        } else {
          // Navigate into the tree to find the right level
          const targetEntries = findEntriesAtPath(fullTree, currentPath);
          dirEntries = targetEntries ?? [];
        }

        const sorted = sortEntries(dirEntries, isChaptersDir);
        if (!cancelled) {
          setEntries(sorted);
          setLoadedKey(`${activeSlug}:${currentPath}`);
          setLoading(false);
        }

        // Lazy-load metadata for markdown files
        loadFileMetadata(activeSlug, sorted, cancelled).then((meta) => {
          if (!cancelled) {
            setMetadata(meta);
          }
        });
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Failed to load directory');
          setEntries([]);
          setLoading(false);
        }
      }
    };

    loadDir();

    return () => {
      cancelled = true;
    };
  }, [activeSlug, currentPath, isChaptersDir, revision]);

  // Keep the listing on screen during refreshes (rename/archive bump the
  // revision) so focus and the open menu don't flash away.
  if (loading && loadedKey !== listingKey) {
    return (
      <div className="flex h-full items-center justify-center">
        <div className="text-zinc-500">Loading directory...</div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2">
        <div className="text-red-600 dark:text-red-400">Failed to load directory</div>
        <div className="text-sm text-zinc-500">{error}</div>
      </div>
    );
  }

  const showArchive = currentPath === '' && activeSlug !== '';

  if (entries.length === 0 && !showArchive) {
    return (
      <div className="flex h-full items-center justify-center">
        <div className="text-zinc-500">This directory is empty.</div>
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col">
      {/* Layout toggle */}
      <div className="shrink-0 flex items-center justify-end px-6 py-2">
        <div className="flex items-center gap-1 rounded-lg bg-zinc-100 dark:bg-zinc-800 p-0.5">
          <button
            onClick={() => setLayout('grid')}
            className={`rounded px-2 py-1 text-xs transition-colors ${
              layout === 'grid'
                ? 'bg-zinc-200 dark:bg-zinc-700 text-zinc-900 dark:text-zinc-100'
                : 'text-zinc-500 dark:text-zinc-400 hover:text-zinc-800 dark:hover:text-zinc-200'
            }`}
            title="Grid view"
          >
            ⊞
          </button>
          <button
            onClick={() => setLayout('list')}
            className={`rounded px-2 py-1 text-xs transition-colors ${
              layout === 'list'
                ? 'bg-zinc-200 dark:bg-zinc-700 text-zinc-900 dark:text-zinc-100'
                : 'text-zinc-500 dark:text-zinc-400 hover:text-zinc-800 dark:hover:text-zinc-200'
            }`}
            title="List view"
          >
            ☰
          </button>
        </div>
      </div>

      {notice && <NoticeBar notice={notice} onDismiss={() => setNotice(null)} />}

      {/* Content */}
      <div className="flex-1 overflow-y-auto px-6 pb-6">
        {layout === 'grid' ? (
          <FileCardGrid
            entries={entries}
            metadata={metadata}
            isChaptersDir={isChaptersDir}
            actions={actions}
            onNavigate={onNavigate}
            onFileSelect={onFileSelect}
          />
        ) : (
          <FileListView
            entries={entries}
            metadata={metadata}
            isChaptersDir={isChaptersDir}
            actions={actions}
            onNavigate={onNavigate}
            onFileSelect={onFileSelect}
          />
        )}
        {showArchive && (
          <ArchiveGroup bookSlug={activeSlug} onNotice={(text, tone) => setNotice({ text, tone })} />
        )}
      </div>

      {actions.moving && (
        <MoveToDialog
          bookSlug={activeSlug}
          itemPath={actions.moving.path}
          itemName={actions.moving.name}
          isDirectory={actions.moving.isDirectory}
          busy={actions.moveBusy}
          onMove={(dest) => void actions.confirmMove(dest)}
          onCancel={() => actions.setMoving(null)}
        />
      )}

      {actions.archiving && (
        <ConfirmDialog
          title={`Archive “${actions.archiving.name}”?`}
          confirmLabel="Archive"
          busyLabel="Archiving…"
          busy={actions.archiveBusy}
          onConfirm={() => void actions.confirmArchive()}
          onCancel={() => actions.setArchiving(null)}
        >
          <p>{AGENT_FILE_ARCHIVE_WARNING}</p>
          <p>You can restore it from Archive at the bottom of the Book view.</p>
        </ConfirmDialog>
      )}
    </div>
  );
}

/**
 * Walk the file tree to find entries at a specific path.
 * The tree from `listDir` gives us the full recursive tree from the requested root.
 * If `listDir(slug, 'source')` returns entries directly under source/, they're already correct.
 * If `listDir(slug)` returns the full tree, we need to traverse.
 */
function findEntriesAtPath(tree: FileEntry[], targetPath: string): FileEntry[] | null {
  // First check if the tree entries' paths suggest they're already at the target level
  if (tree.length > 0) {
    const firstPath = tree[0].path;
    // If first entry's path starts with targetPath + '/', entries are direct children
    if (firstPath.startsWith(targetPath + '/')) {
      const expectedDepth = targetPath.split('/').length + 1;
      const firstDepth = firstPath.split('/').length;
      if (firstDepth === expectedDepth) {
        return tree;
      }
    }
  }

  // Otherwise, traverse the tree to find the target directory
  const parts = targetPath.split('/').filter(Boolean);
  let current = tree;

  for (const part of parts) {
    const dir = current.find((e) => e.isDirectory && e.name === part);
    if (!dir || !dir.children) return null;
    current = dir.children;
  }

  return current;
}

/**
 * Load word counts and previews for markdown files in the current directory.
 * For chapter directories, also loads word count from draft.md inside each chapter subfolder.
 */
async function loadFileMetadata(
  bookSlug: string,
  entries: FileEntry[],
  cancelled: boolean,
): Promise<Map<string, FileMetadata>> {
  const meta = new Map<string, FileMetadata>();
  const promises: Promise<void>[] = [];

  for (const entry of entries) {
    if (cancelled) break;

    if (!entry.isDirectory && entry.name.endsWith('.md')) {
      promises.push(
        window.novelEngine.files
          .read(bookSlug, entry.path)
          .then((content) => {
            if (!cancelled) {
              const words = countWordsInText(content);
              const firstLine = content.split('\n').find((line) => {
                const trimmed = line.trim();
                return trimmed.length > 0 && !trimmed.startsWith('#');
              }) ?? '';
              meta.set(entry.path, {
                wordCount: words,
                preview: firstLine.slice(0, 120),
              });
            }
          })
          .catch(() => {
            // Silently skip files that can't be read
          }),
      );
    } else if (entry.isDirectory && entry.children) {
      // For chapter directories, try to get draft.md word count
      const draftChild = entry.children.find((c) => c.name === 'draft.md');
      if (draftChild) {
        promises.push(
          window.novelEngine.files
            .read(bookSlug, draftChild.path)
            .then((content) => {
              if (!cancelled) {
                meta.set(entry.path, {
                  wordCount: countWordsInText(content),
                  preview: '',
                });
              }
            })
            .catch(() => {
              // Silently skip
            }),
        );
      }
    }
  }

  await Promise.allSettled(promises);
  return meta;
}
