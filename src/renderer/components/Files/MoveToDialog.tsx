import { useEffect, useMemo, useState } from 'react';
import type { FileEntry } from '@domain/types';
import { isSameOrInside, isValidMoveDestination } from '@domain/bookPaths';
import { ConfirmDialog } from '../common/ConfirmDialog';
import { Icon } from '../common/Icon';

type FolderOption = { path: string; label: string; depth: number };

function collectFolders(entries: FileEntry[], depth: number, out: FolderOption[]): void {
  for (const entry of entries) {
    if (!entry.isDirectory) continue;
    out.push({ path: entry.path, label: entry.name, depth });
    if (entry.children) collectFolders(entry.children, depth + 1, out);
  }
}

/**
 * "Move to…" picker: every folder in the book where the item may go, with
 * its current folder and (for folders) itself and its insides left out.
 */
export function MoveToDialog({
  bookSlug,
  itemPath,
  itemName,
  isDirectory,
  busy,
  onMove,
  onCancel,
}: {
  bookSlug: string;
  itemPath: string;
  itemName: string;
  isDirectory: boolean;
  busy: boolean;
  onMove: (destFolder: string) => void;
  onCancel: () => void;
}): React.ReactElement {
  const [tree, setTree] = useState<FileEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    window.novelEngine.files
      .listDir(bookSlug)
      .then((entries) => {
        if (!cancelled) setTree(entries);
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(err instanceof Error ? err.message : 'Could not list folders');
      });
    return () => {
      cancelled = true;
    };
  }, [bookSlug]);

  const currentFolder = itemPath.includes('/') ? itemPath.slice(0, itemPath.lastIndexOf('/')) : '';

  const options = useMemo(() => {
    if (!tree) return [];
    const all: FolderOption[] = [{ path: '', label: 'Book (top level)', depth: 0 }];
    collectFolders(tree, 1, all);
    return all.filter(
      (o) =>
        isValidMoveDestination(o.path) &&
        o.path !== currentFolder &&
        !(isDirectory && isSameOrInside(o.path, itemPath)),
    );
  }, [tree, currentFolder, isDirectory, itemPath]);

  return (
    <ConfirmDialog
      title={`Move “${itemName}” to…`}
      confirmLabel="Move here"
      busyLabel="Moving…"
      busy={busy}
      confirmDisabled={selected === null}
      onConfirm={() => {
        if (selected !== null) onMove(selected);
      }}
      onCancel={onCancel}
    >
      {error ? (
        <p className="text-ne-sable">{error}</p>
      ) : !tree ? (
        <p>Loading folders…</p>
      ) : options.length === 0 ? (
        <p>There's no other folder to move this to.</p>
      ) : (
        <ul role="listbox" aria-label="Folders" className="max-h-64 overflow-y-auto rounded-md border border-ne-line-soft py-1">
          {options.map((o) => (
            <li key={o.path || '(root)'}>
              <button
                type="button"
                role="option"
                aria-selected={selected === o.path}
                onClick={() => setSelected(o.path)}
                style={{ paddingLeft: 8 + o.depth * 12 }}
                className={`flex w-full items-center gap-1.5 py-1 pr-2 text-left text-xs transition-colors ${
                  selected === o.path ? 'bg-ne-brass-dim text-ne-ink' : 'text-ne-ink-dim hover:bg-ne-bg2'
                }`}
              >
                <Icon name="folder" size={11} strokeWidth={2} />
                <span className="truncate">{o.label}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </ConfirmDialog>
  );
}
