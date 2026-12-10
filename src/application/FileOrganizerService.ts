import type { IFileOrganizerService, IFileSystemService, IVersionService } from '@domain/interfaces';
import type { ArchivedItem } from '@domain/types';
import {
  ARCHIVE_INDEX_PATH,
  BOOK_ARCHIVE_DIR,
  getFileActionPolicy,
  isAgentCriticalPath,
  isArchivePath,
  isChapterFolderPath,
  isSameOrInside,
  isValidMoveDestination,
  normalizeBookPath,
  isTidiedChapterFileName,
  variantName,
  validateEntryName,
} from '@domain/bookPaths';

type ArchiveIndex = { version: 1; items: ArchivedItem[] };

/** Shown when a restructuring action is attempted while an agent writes to the book. */
export const BOOK_BUSY_MESSAGE =
  "An agent is working on this book right now. Try again when it's finished.";

function hasUnsafeSegment(p: string): boolean {
  return p.split(/[\\/]/).some((seg) => seg === '..' || seg === '') || /^[a-zA-Z]:/.test(p) || p.startsWith('/');
}

/** Under `_archive/` (not the folder itself or its index), with no `..` or absolute parts. */
function isSafeArchivedPath(p: string): boolean {
  return (
    !hasUnsafeSegment(p) &&
    normalizeBookPath(p) === p &&
    p.startsWith(`${BOOK_ARCHIVE_DIR}/`) &&
    p !== ARCHIVE_INDEX_PATH
  );
}

/** A relative book path outside the archive, with no `..` or absolute parts. */
function isSafeOriginalPath(p: string): boolean {
  return !hasUnsafeSegment(p) && normalizeBookPath(p) === p && !isArchivePath(p);
}

function parentOf(p: string): string {
  const i = p.lastIndexOf('/');
  return i < 0 ? '' : p.slice(0, i);
}

function baseName(p: string): string {
  return p.slice(p.lastIndexOf('/') + 1);
}

function joinPath(folder: string, name: string): string {
  return folder ? `${folder}/${name}` : name;
}

/**
 * Explorer file organisation (rename, move, duplicate, archive, restore).
 * Every relocation carries version history along; operations on one book
 * are serialised so double-clicks can't interleave.
 */
export class FileOrganizerService implements IFileOrganizerService {
  private queues = new Map<string, Promise<unknown>>();

  constructor(
    private fs: IFileSystemService,
    private versions: IVersionService,
    private isBookBusy: (bookSlug: string) => boolean,
  ) {}

  async rename(bookSlug: string, path: string, newName: string): Promise<string> {
    return this.runExclusive(bookSlug, async () => {
      const from = normalizeBookPath(path);
      const isDirectory = await this.requireKind(bookSlug, from);
      if (!getFileActionPolicy(from, isDirectory, bookSlug).canRename) {
        throw new Error(`"${baseName(from)}" can't be renamed — the app or its agents rely on its name.`);
      }
      const problem = validateEntryName(newName);
      if (problem) throw new Error(problem);
      this.assertNotBusy(bookSlug);

      const to = joinPath(parentOf(from), newName.trim());
      if (to === from) return from;
      this.assertNotReservedTarget(bookSlug, to);
      await this.relocate(bookSlug, from, to);
      return to;
    });
  }

  async move(bookSlug: string, path: string, destFolder: string): Promise<string> {
    return this.runExclusive(bookSlug, async () => {
      const from = normalizeBookPath(path);
      const dest = normalizeBookPath(destFolder);
      const isDirectory = await this.requireKind(bookSlug, from);
      if (!getFileActionPolicy(from, isDirectory, bookSlug).canMove) {
        throw new Error(`"${baseName(from)}" can't be moved — the app or its agents rely on where it is.`);
      }
      if (isArchivePath(dest)) throw new Error('Use Archive to put things in the archive.');
      if (!isValidMoveDestination(dest)) throw new Error(`Things can't be moved into "${dest}".`);
      if (dest && (await this.fs.getPathKind(bookSlug, dest)) !== 'directory') {
        throw new Error(`The folder "${dest}" doesn't exist.`);
      }
      if (isSameOrInside(dest, from)) throw new Error("A folder can't be moved inside itself.");
      this.assertNotBusy(bookSlug);

      const to = joinPath(dest, baseName(from));
      if (to === from) return from;
      this.assertNotReservedTarget(bookSlug, to);
      await this.relocate(bookSlug, from, to);
      return to;
    });
  }

  async duplicate(bookSlug: string, path: string): Promise<string> {
    return this.runExclusive(bookSlug, async () => {
      const from = normalizeBookPath(path);
      const isDirectory = await this.requireKind(bookSlug, from);
      if (!getFileActionPolicy(from, isDirectory, bookSlug).canDuplicate) {
        throw new Error(`"${baseName(from)}" can't be duplicated here.`);
      }
      const folder = parentOf(from);
      const name = baseName(from);
      let to = joinPath(folder, variantName(folder, name, isDirectory, { kind: 'copy', n: 1 }));
      for (let n = 2; (await this.fs.getPathKind(bookSlug, to)) !== null; n++) {
        to = joinPath(folder, variantName(folder, name, isDirectory, { kind: 'copy', n }));
      }
      await this.fs.copyPath(bookSlug, from, to);
      return to;
    });
  }

  async archive(bookSlug: string, path: string): Promise<string> {
    return this.runExclusive(bookSlug, async () => {
      const from = normalizeBookPath(path);
      const isDirectory = await this.requireKind(bookSlug, from);
      if (!getFileActionPolicy(from, isDirectory, bookSlug).canArchive) {
        throw new Error(`"${baseName(from)}" can't be archived — the book needs it.`);
      }
      this.assertNotBusy(bookSlug);
      return this.archiveUnchecked(bookSlug, from, isDirectory);
    });
  }

  /**
   * Archive without the Explorer policy check or the per-book queue — for
   * callers that already hold the book's queue and enforce their own rules
   * (e.g. chapter restructuring). Records the item in the archive index.
   */
  async archiveUnchecked(bookSlug: string, from: string, isDirectory: boolean): Promise<string> {
    // Every archived item gets its own container folder, so nothing archived
    // later can land inside an earlier archived folder (and be deleted or
    // restored along with it).
    const container = await this.newContainer(bookSlug);
    const to = `${container}/${from}`;
    await this.relocate(bookSlug, from, to);
    try {
      const index = await this.readIndex(bookSlug);
      index.items.push({ archivedPath: to, originalPath: from, isDirectory, archivedAt: new Date().toISOString() });
      await this.writeIndex(bookSlug, index);
    } catch (err) {
      // Without an index entry the item couldn't be restored from the app — undo the move.
      await this.relocate(bookSlug, to, from).catch((rollbackErr: unknown) => {
        console.error('[FileOrganizer] Rollback after failed archive-index write failed:', rollbackErr);
      });
      throw err;
    }
    return to;
  }

  async listArchive(bookSlug: string): Promise<ArchivedItem[]> {
    const index = await this.readIndex(bookSlug);
    const present: ArchivedItem[] = [];
    for (const item of index.items) {
      if ((await this.fs.getPathKind(bookSlug, item.archivedPath)) !== null) present.push(item);
    }
    return present.sort((a, b) => b.archivedAt.localeCompare(a.archivedAt));
  }

  async restore(bookSlug: string, archivedPath: string): Promise<string> {
    return this.runExclusive(bookSlug, async () => {
      this.assertNotBusy(bookSlug);
      const item = (await this.readIndex(bookSlug)).items.find((i) => i.archivedPath === normalizeBookPath(archivedPath));
      if (item && isChapterFolderPath(item.originalPath)) {
        // Chapters go back into a free slot and need their references updated.
        throw new Error('Restore chapters with chapters:restore (the Manuscript chapter list).');
      }
      return this.restoreUnchecked(bookSlug, archivedPath);
    });
  }

  /**
   * Restore without the per-book queue. `target` overrides where the item
   * goes (chapter restructuring picks a free chapter slot); otherwise it
   * returns to its original path, suffixed on a clash.
   */
  async restoreUnchecked(bookSlug: string, archivedPath: string, target?: string): Promise<string> {
    const key = normalizeBookPath(archivedPath);
    if (!isArchivePath(key) || key === BOOK_ARCHIVE_DIR) throw new Error('Only archived items can be restored.');
    const index = await this.readIndex(bookSlug);
    const item = index.items.find((i) => i.archivedPath === key);
    if (!item) throw new Error(`"${baseName(key)}" isn't in this book's archive.`);
    if ((await this.fs.getPathKind(bookSlug, item.archivedPath)) === null) {
      throw new Error(`"${baseName(key)}" is no longer in the archive folder.`);
    }
    if (target === undefined) {
      // A file archived from inside a chapter folder only goes back into that
      // chapter — never into a recreated folder with the chapter's old name.
      const chapterFolder = /^chapters\/([^/]+)\/./.exec(item.originalPath)?.[1];
      if (chapterFolder && (await this.fs.getPathKind(bookSlug, `chapters/${chapterFolder}`)) !== 'directory') {
        throw new Error(
          `"${baseName(item.originalPath)}" came from chapter folder "${chapterFolder}", which isn't in the book any more. Restore that chapter first.`,
        );
      }
    }
    const to = target ?? (await this.uniquePath(bookSlug, item.originalPath, item.isDirectory));
    await this.relocate(bookSlug, item.archivedPath, to);
    await this.removeEmptyContainer(bookSlug, item.archivedPath);
    index.items = index.items.filter((i) => i !== item);
    try {
      await this.writeIndex(bookSlug, index);
    } catch (err) {
      // The file is back in place; a stale index entry is filtered out by listArchive.
      console.error('[FileOrganizer] Restored, but updating the archive index failed:', err);
    }
    return to;
  }

  async remapArchivedOrigins(bookSlug: string, folderRenames: Record<string, string>): Promise<void> {
    const index = await this.readIndex(bookSlug);
    let changed = false;
    for (const item of index.items) {
      const m = /^chapters\/([^/]+)(\/.+)$/.exec(item.originalPath);
      const renamed = m ? folderRenames[m[1]] : undefined;
      if (m && renamed && renamed !== m[1]) {
        item.originalPath = `chapters/${renamed}${m[2]}`;
        changed = true;
      }
    }
    if (changed) await this.writeIndex(bookSlug, index);
  }

  async deleteArchived(bookSlug: string, archivedPath: string): Promise<void> {
    return this.runExclusive(bookSlug, async () => {
      const key = normalizeBookPath(archivedPath);
      if (!isArchivePath(key) || key === BOOK_ARCHIVE_DIR || key === ARCHIVE_INDEX_PATH) {
        throw new Error('Only archived items can be deleted permanently.');
      }
      const index = await this.readIndex(bookSlug);
      const item = index.items.find((i) => i.archivedPath === key);
      if (!item) throw new Error(`"${baseName(key)}" isn't in this book's archive.`);
      // Never take other archived items down with this one.
      const nested = index.items.filter((i) => i !== item && isSameOrInside(i.archivedPath, key));
      if (nested.length > 0) {
        throw new Error(
          `"${baseName(key)}" contains other archived items (${nested.map((i) => baseName(i.originalPath)).join(', ')}). Delete or restore those first.`,
        );
      }
      await this.fs.deletePath(bookSlug, key);
      await this.versions.deleteHistory(bookSlug, key);
      await this.removeEmptyContainer(bookSlug, key);
      index.items = index.items.filter((i) => i !== item);
      await this.writeIndex(bookSlug, index);
    });
  }

  /**
   * Run `task` after every earlier task for the same book has settled. Public
   * so other restructuring services can share the same per-book queue.
   */
  runExclusive<T>(bookSlug: string, task: () => Promise<T>): Promise<T> {
    const previous = this.queues.get(bookSlug) ?? Promise.resolve();
    const next = previous.catch(() => undefined).then(task);
    const tail = next.catch(() => undefined);
    this.queues.set(bookSlug, tail);
    void tail.then(() => {
      if (this.queues.get(bookSlug) === tail) this.queues.delete(bookSlug);
    });
    return next;
  }

  /** Move on disk, then re-key history. If history can't follow, put the file back. */
  async relocate(bookSlug: string, from: string, to: string): Promise<void> {
    await this.fs.movePath(bookSlug, from, to);
    try {
      await this.versions.moveHistory(bookSlug, from, to);
    } catch (err) {
      await this.fs.movePath(bookSlug, to, from).catch((rollbackErr: unknown) => {
        console.error('[FileOrganizer] Rollback after failed history move failed:', rollbackErr);
      });
      throw err;
    }
  }

  isBusy(bookSlug: string): boolean {
    return this.isBookBusy(bookSlug);
  }

  assertNotBusy(bookSlug: string): void {
    if (this.isBookBusy(bookSlug)) throw new Error(BOOK_BUSY_MESSAGE);
  }

  /** First free path: `p`, then `name (2).ext`, `name (3).ext`, … */
  async uniquePath(bookSlug: string, p: string, isDirectory: boolean): Promise<string> {
    if ((await this.fs.getPathKind(bookSlug, p)) === null) return p;
    const folder = parentOf(p);
    for (let n = 2; ; n++) {
      const candidate = joinPath(folder, variantName(folder, baseName(p), isDirectory, { kind: 'numbered', n }));
      if ((await this.fs.getPathKind(bookSlug, candidate)) === null) return candidate;
    }
  }

  private async requireKind(bookSlug: string, p: string): Promise<boolean> {
    if (!p) throw new Error("The book folder itself can't be changed here.");
    const kind = await this.fs.getPathKind(bookSlug, p);
    if (kind === null) throw new Error(`"${baseName(p)}" no longer exists.`);
    return kind === 'directory';
  }

  private assertNotReservedTarget(bookSlug: string, to: string): void {
    if (isTidiedChapterFileName(to)) {
      throw new Error(
        'Inside a chapter folder, names starting with draft, notes, chapter or section get tidied up automatically. Pick another name (draft-… and notes-… are fine).',
      );
    }
    if (isAgentCriticalPath(to, bookSlug)) {
      throw new Error(`"${baseName(to)}" is a name the app uses for its own file there. Pick another name.`);
    }
    if (isArchivePath(to)) throw new Error('Names starting with _archive are reserved.');
  }

  /** A fresh `_archive/<timestamp>` folder name nobody uses yet. */
  private async newContainer(bookSlug: string): Promise<string> {
    const stamp = new Date().toISOString().replace(/\.\d+Z$/, '').replace(/[:T]/g, '-');
    let container = `${BOOK_ARCHIVE_DIR}/${stamp}`;
    for (let n = 2; (await this.fs.getPathKind(bookSlug, container)) !== null; n++) {
      container = `${BOOK_ARCHIVE_DIR}/${stamp}-${n}`;
    }
    return container;
  }

  /** Drop the item's `_archive/<container>` folder once nothing is left in it. */
  private async removeEmptyContainer(bookSlug: string, archivedPath: string): Promise<void> {
    const container = /^_archive\/[^/]+/.exec(archivedPath)?.[0];
    if (!container || container === archivedPath) return;
    try {
      if (!(await this.hasFiles(bookSlug, container))) await this.fs.deletePath(bookSlug, container);
    } catch (err) {
      console.error('[FileOrganizer] Could not tidy an empty archive folder:', err);
    }
  }

  private async hasFiles(bookSlug: string, folder: string): Promise<boolean> {
    for (const entry of await this.fs.listDirectory(bookSlug, folder)) {
      if (!entry.isDirectory || (await this.hasFiles(bookSlug, entry.path))) return true;
    }
    return false;
  }

  private async readIndex(bookSlug: string): Promise<ArchiveIndex> {
    let raw: string;
    try {
      raw = await this.fs.readFile(bookSlug, ARCHIVE_INDEX_PATH);
    } catch {
      return { version: 1, items: [] }; // nothing archived yet
    }
    try {
      const parsed = JSON.parse(raw) as Partial<ArchiveIndex>;
      const items = Array.isArray(parsed.items) ? parsed.items : [];
      return {
        version: 1,
        // The index lives in the book folder, where agents can write too —
        // only trust entries that point inside the archive and back out of it.
        items: items.filter(
          (i): i is ArchivedItem =>
            typeof i?.archivedPath === 'string' &&
            typeof i.originalPath === 'string' &&
            typeof i.isDirectory === 'boolean' &&
            typeof i.archivedAt === 'string' &&
            isSafeArchivedPath(i.archivedPath) &&
            isSafeOriginalPath(i.originalPath),
        ),
      };
    } catch (err) {
      throw new Error(`The archive index (${ARCHIVE_INDEX_PATH}) is damaged: ${(err as Error).message}`);
    }
  }

  private async writeIndex(bookSlug: string, index: ArchiveIndex): Promise<void> {
    await this.fs.writeFile(bookSlug, ARCHIVE_INDEX_PATH, JSON.stringify(index, null, 2) + '\n');
  }
}
