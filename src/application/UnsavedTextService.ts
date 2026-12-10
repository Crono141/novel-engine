import { createHash } from 'node:crypto';
import type { IFileSystemService, IKeptTextStore, IUnsavedTextService, IVersionService } from '@domain/interfaces';
import type { KeptText, SaveKeptTextResult } from '@domain/types';
import { isTidiedChapterFileName, normalizeBookPath, splitExtension } from '@domain/bookPaths';

function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf-8').digest('hex');
}

function stamp(date = new Date()): string {
  return date.toISOString().replace(/\.\d+Z$/, '').replace(/[:T]/g, '-');
}

/** See IUnsavedTextService. */
export class UnsavedTextService implements IUnsavedTextService {
  private counter = 0;

  constructor(
    private store: IKeptTextStore,
    private fs: IFileSystemService,
    private versions: IVersionService,
    private isBookBusy: (bookSlug: string) => boolean,
  ) {}

  async keep(bookSlug: string, path: string, text: string, baseContent: string): Promise<KeptText> {
    const normalized = normalizeBookPath(path);
    const keptAt = new Date().toISOString();
    const fileName = normalized.slice(normalized.lastIndexOf('/') + 1);
    const id = `${stamp()}-${++this.counter}-${splitExtension(fileName).base}`;
    const recoveryFile = await this.store.save(
      { id, bookSlug, path: normalized, baseHash: sha256(baseContent), keptAt },
      text,
    );
    return { id, bookSlug, path: normalized, text, keptAt, recoveryFile };
  }

  async list(): Promise<KeptText[]> {
    return (await this.store.list()).map(({ record, text, file }) => ({
      id: record.id,
      bookSlug: record.bookSlug,
      path: record.path,
      text,
      keptAt: record.keptAt,
      recoveryFile: file,
    }));
  }

  async discard(id: string): Promise<void> {
    await this.store.remove(id);
  }

  async recoveryFile(id: string): Promise<string> {
    return (await this.find(id)).file;
  }

  async saveAgain(id: string): Promise<SaveKeptTextResult> {
    const { record, text } = await this.find(id);
    const folderProblem = await this.missingChapterFolder(record.bookSlug, record.path);
    if (folderProblem) return { saved: false, reason: folderProblem, canSaveCopy: false };
    if (this.isBookBusy(record.bookSlug)) {
      return {
        saved: false,
        reason: "An agent is working on this book right now, so your text wasn't saved over the file — save it as a copy, or try again when the agent is finished.",
        canSaveCopy: true,
      };
    }
    let current = '';
    try {
      current = await this.fs.readFile(record.bookSlug, record.path);
    } catch {
      current = ''; // the file is gone; only safe if the text was based on an empty/new file
    }
    if (sha256(current) !== record.baseHash) {
      return {
        saved: false,
        reason: "The file has changed since you were editing it (an agent may have revised it), so your text wasn't saved over it.",
        canSaveCopy: true,
      };
    }
    await this.fs.writeFile(record.bookSlug, record.path, text);
    await this.versions.snapshotContent(record.bookSlug, record.path, text, 'user');
    await this.store.remove(id);
    return { saved: true, path: record.path };
  }

  async saveAsCopy(id: string): Promise<string> {
    const { record, text } = await this.find(id);
    const folderProblem = await this.missingChapterFolder(record.bookSlug, record.path);
    if (folderProblem) throw new Error(folderProblem);
    const slash = record.path.lastIndexOf('/');
    const folder = slash < 0 ? '' : record.path.slice(0, slash);
    const { base, ext } = splitExtension(record.path.slice(slash + 1));
    const when = stamp();
    const nameFor = (n: number): string => {
      const suffix = n > 1 ? `-${n}` : '';
      const plain = `${folder ? `${folder}/` : ''}${base}-unsaved-${when}${suffix}${ext}`;
      // Inside chapter folders, only draft-… / notes-… names survive the automatic tidy-up.
      return isTidiedChapterFileName(plain) ? `${folder}/notes-unsaved-${when}${suffix}-${base}${ext}` : plain;
    };
    let copy = nameFor(1);
    for (let n = 2; await this.fs.fileExists(record.bookSlug, copy); n++) copy = nameFor(n);
    await this.fs.writeFile(record.bookSlug, copy, text);
    await this.versions.snapshotContent(record.bookSlug, copy, text, 'user');
    await this.store.remove(id);
    return copy;
  }

  private async find(id: string): Promise<{ record: { bookSlug: string; path: string; baseHash: string }; text: string; file: string }> {
    const item = (await this.store.list()).find((i) => i.record.id === id);
    if (!item) throw new Error('That kept text is no longer there.');
    return item;
  }

  /** Plain reason when the text's chapter folder is gone (writing would recreate it), else null. */
  private async missingChapterFolder(bookSlug: string, path: string): Promise<string | null> {
    const chapter = /^chapters\/([^/]+)\//.exec(path)?.[1];
    if (!chapter) return null;
    if ((await this.fs.getPathKind(bookSlug, `chapters/${chapter}`)) === 'directory') return null;
    return `Its chapter folder "${chapter}" isn't in the book any more, so it can't be saved there — copy the text, or open the kept file.`;
  }
}
