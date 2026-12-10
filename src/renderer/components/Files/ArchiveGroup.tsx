import { useEffect, useState } from 'react';
import type { ArchivedItem } from '@domain/types';
import { isChapterFolderPath } from '@domain/bookPaths';
import { useFileChangeStore } from '../../stores/fileChangeStore';
import { STRUCTURE_LOCKED_HINT, useStructureLocked } from '../../hooks/useAgentBusy';
import { ActionMenu, useActionMenu, type ActionMenuItem } from '../common/ActionMenu';
import { ConfirmDialog } from '../common/ConfirmDialog';
import { Icon } from '../common/Icon';

function displayName(p: string): string {
  return p.slice(p.lastIndexOf('/') + 1);
}

function ArchivedRow({
  item,
  locked,
  onRestore,
  onDelete,
}: {
  item: ArchivedItem;
  locked: boolean;
  onRestore: () => void;
  onDelete: () => void;
}): React.ReactElement {
  const menu = useActionMenu();
  const name = displayName(item.originalPath);
  const items: ActionMenuItem[] = [
    {
      id: 'restore',
      label: 'Restore',
      icon: 'undo',
      onSelect: onRestore,
      disabled: locked,
      hint: STRUCTURE_LOCKED_HINT,
    },
    { id: 'delete', label: 'Delete permanently', icon: 'x', danger: true, separatorBefore: true, onSelect: onDelete },
  ];
  return (
    <div
      tabIndex={0}
      {...menu.triggerProps}
      className="group flex items-center gap-2 rounded-md px-3 py-1.5 text-xs text-ne-ink-dim outline-none hover:bg-ne-bg1 focus-visible:ring-1 focus-visible:ring-ne-brass/60"
    >
      <Icon name={item.isDirectory ? 'folder' : 'archive'} size={12} strokeWidth={2} className="shrink-0 text-ne-ink-faint" />
      <span className="min-w-0 flex-1 truncate" title={`Originally ${item.originalPath}`}>
        {name}
        <span className="ml-2 text-[10.5px] text-ne-ink-faint">{item.originalPath}</span>
      </span>
      <button
        type="button"
        aria-label={`Actions for archived ${name}`}
        aria-haspopup="menu"
        onClick={(e) => {
          e.stopPropagation();
          menu.openFromElement(e.currentTarget);
        }}
        className="rounded p-0.5 text-ne-ink-faint opacity-0 transition-opacity hover:text-ne-ink focus:opacity-100 group-hover:opacity-100 group-focus-within:opacity-100"
      >
        <Icon name="more" size={14} />
      </button>
      {menu.anchor && (
        <ActionMenu items={items} anchor={menu.anchor} label={`Actions for archived ${name}`} onClose={menu.close} />
      )}
    </div>
  );
}

/**
 * Collapsed "Archive" group at the bottom of the Explorer's book view.
 * Archived items can only be restored or deleted permanently from here.
 */
export function ArchiveGroup({
  bookSlug,
  onNotice,
}: {
  bookSlug: string;
  onNotice: (text: string, tone: 'info' | 'error') => void;
}): React.ReactElement | null {
  const revision = useFileChangeStore((s) => s.revision);
  const notifyChange = useFileChangeStore((s) => s.notifyChange);
  const locked = useStructureLocked(bookSlug);
  const [items, setItems] = useState<ArchivedItem[]>([]);
  const [open, setOpen] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<ArchivedItem | null>(null);
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
    let cancelled = false;
    window.novelEngine.files
      .listArchive(bookSlug)
      .then((list) => {
        if (!cancelled) setItems(list);
      })
      .catch((err: unknown) => {
        console.error('Failed to list the archive:', err);
        if (!cancelled) setItems([]);
      });
    return () => {
      cancelled = true;
    };
  }, [bookSlug, revision]);

  if (items.length === 0) return null;

  const restore = async (item: ArchivedItem): Promise<void> => {
    try {
      if (isChapterFolderPath(item.originalPath)) {
        // Chapters go back at the end of their section, with references updated.
        const result = await window.novelEngine.chapters.restore(bookSlug, item.archivedPath);
        onNotice(`Restored to chapters/${result.focus ?? ''}.`, 'info');
      } else {
        const restoredTo = await window.novelEngine.files.restore(bookSlug, item.archivedPath);
        onNotice(`Restored to ${restoredTo}.`, 'info');
      }
      notifyChange();
    } catch (err) {
      onNotice(err instanceof Error ? err.message : 'Restore failed.', 'error');
    }
  };

  const confirmDelete = async (): Promise<void> => {
    if (!pendingDelete) return;
    setDeleting(true);
    try {
      await window.novelEngine.files.deleteArchived(bookSlug, pendingDelete.archivedPath);
      onNotice(`Deleted ${displayName(pendingDelete.originalPath)} permanently.`, 'info');
      setPendingDelete(null);
      notifyChange();
    } catch (err) {
      onNotice(err instanceof Error ? err.message : 'Delete failed.', 'error');
    } finally {
      setDeleting(false);
    }
  };

  return (
    <section className="mt-6 border-t border-ne-line-soft pt-3" aria-label="Archive">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="flex items-center gap-1.5 px-1 text-[11px] font-semibold tracking-[0.08em] text-ne-ink-faint transition-colors hover:text-ne-ink-dim"
      >
        <Icon name={open ? 'chevronDown' : 'chevronRight'} size={11} strokeWidth={2} />
        ARCHIVE ({items.length})
      </button>
      {open && (
        <div className="mt-2 space-y-0.5">
          {items.map((item) => (
            <ArchivedRow
              key={item.archivedPath}
              item={item}
              locked={locked}
              onRestore={() => void restore(item)}
              onDelete={() => setPendingDelete(item)}
            />
          ))}
        </div>
      )}
      {pendingDelete && (
        <ConfirmDialog
          title="Delete permanently?"
          confirmLabel="Delete permanently"
          busyLabel="Deleting…"
          busy={deleting}
          danger
          onConfirm={() => void confirmDelete()}
          onCancel={() => setPendingDelete(null)}
        >
          <p>
            <strong className="text-ne-ink">{displayName(pendingDelete.originalPath)}</strong>
            {pendingDelete.isDirectory ? ' and everything in it' : ''} will be deleted from your computer,
            along with its saved versions. This can't be undone.
          </p>
        </ConfirmDialog>
      )}
    </section>
  );
}
