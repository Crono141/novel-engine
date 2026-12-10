import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import type { IKeptTextStore, KeptTextRecord } from '@domain/interfaces';

/** Folder and file names may only contain these characters (no separators, no `..`). */
function safeName(name: string): string {
  return name.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^\.+/, '').slice(0, 120) || 'item';
}

/**
 * Kept editor text on disk: `<userData>/unsaved-text/<book>/<id>.md` with a
 * `<id>.json` record beside it (book, path, base hash, time). Plain files the
 * writer can open themselves if the app ever can't.
 */
export class KeptTextStore implements IKeptTextStore {
  private readonly root: string;

  constructor(userDataDir: string) {
    this.root = path.join(userDataDir, 'unsaved-text');
  }

  private filesFor(record: Pick<KeptTextRecord, 'id' | 'bookSlug'>): { text: string; meta: string } {
    const dir = path.join(this.root, safeName(record.bookSlug));
    return { text: path.join(dir, `${safeName(record.id)}.md`), meta: path.join(dir, `${safeName(record.id)}.json`) };
  }

  async save(record: KeptTextRecord, text: string): Promise<string> {
    const files = this.filesFor(record);
    await fs.mkdir(path.dirname(files.text), { recursive: true });
    await fs.writeFile(files.text, text, 'utf-8');
    await fs.writeFile(files.meta, JSON.stringify(record, null, 2), 'utf-8');
    return files.text;
  }

  async list(): Promise<{ record: KeptTextRecord; text: string; file: string }[]> {
    let books: string[];
    try {
      books = await fs.readdir(this.root);
    } catch {
      return []; // nothing kept yet
    }
    const out: { record: KeptTextRecord; text: string; file: string }[] = [];
    for (const book of books) {
      let names: string[];
      try {
        names = await fs.readdir(path.join(this.root, book));
      } catch {
        continue; // not a folder
      }
      for (const name of names.filter((n) => n.endsWith('.json'))) {
        try {
          const record = JSON.parse(await fs.readFile(path.join(this.root, book, name), 'utf-8')) as KeptTextRecord;
          if (typeof record.id !== 'string' || typeof record.bookSlug !== 'string' || typeof record.path !== 'string') continue;
          const files = this.filesFor(record);
          out.push({ record, text: await fs.readFile(files.text, 'utf-8'), file: files.text });
        } catch (err) {
          console.error(`[KeptTextStore] Skipping unreadable kept text ${name}:`, err);
        }
      }
    }
    return out.sort((a, b) => a.record.keptAt.localeCompare(b.record.keptAt));
  }

  async remove(id: string): Promise<void> {
    for (const { record } of await this.list()) {
      if (record.id !== id) continue;
      const files = this.filesFor(record);
      await fs.rm(files.text, { force: true });
      await fs.rm(files.meta, { force: true });
    }
  }
}
