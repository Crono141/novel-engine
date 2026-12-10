import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeLibrary, seedBook, type Library } from '../../test/bookFixtures';
import { cleanupTempDirs, makeTempDir } from '../../test/tempDir';

let lib: Library;
let bookRoot: string;

beforeEach(async () => {
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  lib = await makeLibrary(await makeTempDir());
  await seedBook(lib, 'book', { title: 'Book' });
  bookRoot = path.join(lib.booksDir, 'book');
});

afterEach(async () => {
  await cleanupTempDirs();
  vi.restoreAllMocks();
});

describe('movePath', () => {
  it('moves a file into a new folder, creating parents', async () => {
    await lib.service.writeFile('book', 'notes/idea.md', 'idea');
    await lib.service.movePath('book', 'notes/idea.md', 'ideas/old/idea.md');
    expect(await lib.service.readFile('book', 'ideas/old/idea.md')).toBe('idea');
    expect(await lib.service.fileExists('book', 'notes/idea.md')).toBe(false);
  });

  it('moves whole folders', async () => {
    await lib.service.writeFile('book', 'research/a.md', 'a');
    await lib.service.writeFile('book', 'research/deep/b.md', 'b');
    await lib.service.movePath('book', 'research', 'archive-me/research');
    expect(await lib.service.readFile('book', 'archive-me/research/deep/b.md')).toBe('b');
  });

  it('is a no-op when source and destination are the same', async () => {
    await lib.service.writeFile('book', 'a.md', 'a');
    await lib.service.movePath('book', 'a.md', './a.md');
    expect(await lib.service.readFile('book', 'a.md')).toBe('a');
  });

  it('refuses to overwrite, to move a missing path, or to move a folder into itself', async () => {
    await lib.service.writeFile('book', 'a.md', 'a');
    await lib.service.writeFile('book', 'b.md', 'b');
    await expect(lib.service.movePath('book', 'a.md', 'b.md')).rejects.toThrow(/already exists/);
    await expect(lib.service.movePath('book', 'missing.md', 'c.md')).rejects.toThrow(/does not exist/);
    await lib.service.writeFile('book', 'dir/x.md', 'x');
    await expect(lib.service.movePath('book', 'dir', 'dir/inner/dir')).rejects.toThrow(/inside itself/);
    expect(await lib.service.readFile('book', 'b.md')).toBe('b');
  });

  it('never overwrites a different file that differs only in case (case-sensitive disks)', async () => {
    await lib.service.writeFile('book', 'research/Ideas.md', 'upper');
    await lib.service.writeFile('book', 'research/ideas.md', 'lower');
    const sameFile = (await lib.service.listDirectory('book', 'research')).length === 1; // case-insensitive disk
    if (sameFile) return;
    await expect(lib.service.movePath('book', 'research/Ideas.md', 'research/ideas.md')).rejects.toThrow(/already exists/);
    expect(await lib.service.readFile('book', 'research/ideas.md')).toBe('lower');
  });

  it('never treats two different names as the same file, even when they share an inode (hard link)', async () => {
    const { link } = await import('node:fs/promises');
    await lib.service.writeFile('book', 'a.md', 'shared');
    await link(path.join(bookRoot, 'a.md'), path.join(bookRoot, 'b.md'));
    await expect(lib.service.movePath('book', 'a.md', 'b.md')).rejects.toThrow(/already exists/);
    expect(await lib.service.fileExists('book', 'a.md')).toBe(true);
  });

  it('lists book paths with forward slashes', async () => {
    await lib.service.writeFile('book', 'research/deep/x.md', 'x');
    const tree = await lib.service.listDirectory('book', 'research');
    expect(tree[0].path).toBe('research/deep');
    expect(tree[0].children?.[0].path).toBe('research/deep/x.md');
  });

  it('allows case-only renames', async () => {
    await lib.service.writeFile('book', 'notes.md', 'n');
    await lib.service.movePath('book', 'notes.md', 'Notes.md');
    expect(await lib.service.readFile('book', 'Notes.md')).toBe('n');
  });

  it('rejects paths escaping the book', async () => {
    await lib.service.writeFile('book', 'a.md', 'a');
    await expect(lib.service.movePath('book', 'a.md', '../other/a.md')).rejects.toThrow(/escapes/);
  });
});

describe('rename retries', () => {
  it('retries a move while the folder is briefly locked, then gives up', async () => {
    const { FileSystemService } = await import('./FileSystemService');
    const { rename } = await import('node:fs/promises');
    let failures = 2;
    const flaky = new FileSystemService(lib.booksDir, lib.userDataDir, {
      renameRetryDelaysMs: [1, 1, 1],
      rename: async (a, b) => {
        if (failures-- > 0) throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' });
        await rename(a, b);
      },
    });
    await lib.service.writeFile('book', 'notes/a.md', 'a');
    await flaky.movePath('book', 'notes/a.md', 'notes/b.md');
    expect(await lib.service.readFile('book', 'notes/b.md')).toBe('a');

    const locked = new FileSystemService(lib.booksDir, lib.userDataDir, {
      renameRetryDelaysMs: [1, 1],
      rename: async () => {
        throw Object.assign(new Error('EPERM'), { code: 'EPERM' });
      },
    });
    await expect(locked.movePath('book', 'notes/b.md', 'notes/c.md')).rejects.toThrow('EPERM');
    const other = new FileSystemService(lib.booksDir, lib.userDataDir, {
      rename: async () => {
        throw Object.assign(new Error('ENOSPC'), { code: 'ENOSPC' });
      },
    });
    await expect(other.movePath('book', 'notes/b.md', 'notes/c.md')).rejects.toThrow('ENOSPC');
  });
});

describe('writeFileAtomic', () => {
  it('replaces a file in one step and leaves no temp file behind', async () => {
    await lib.service.writeFile('book', '_archive/j.json', 'old');
    await lib.service.writeFileAtomic('book', '_archive/j.json', 'new');
    expect(await lib.service.readFile('book', '_archive/j.json')).toBe('new');
    expect((await lib.service.listDirectory('book', '_archive')).map((e) => e.name)).toEqual(['j.json']);
  });

  it('cleans up its temp file when the final rename fails', async () => {
    const { FileSystemService } = await import('./FileSystemService');
    const failing = new FileSystemService(lib.booksDir, lib.userDataDir, {
      rename: async () => {
        throw Object.assign(new Error('ENOSPC'), { code: 'ENOSPC' });
      },
    });
    await expect(failing.writeFileAtomic('book', 'x/j.json', 'new')).rejects.toThrow('ENOSPC');
    expect(await lib.service.listDirectory('book', 'x')).toEqual([]);
  });
});

describe('older books: front matter order', () => {
  it('sorts a 00-2-… page after 00-copyright and 01-dedication', async () => {
    for (const dir of ['00-copyright', '01-dedication', '00-2-epigraph', '02-start']) {
      await lib.service.writeFile('book', `chapters/${dir}/draft.md`, 'x');
    }
    expect((await lib.service.countWordsPerChapter('book')).map((c) => c.slug)).toEqual([
      '00-copyright', '01-dedication', '00-2-epigraph', '02-start',
    ]);
  });
});

describe('copyPath', () => {
  it('copies files and folders recursively', async () => {
    await lib.service.writeFile('book', 'research/a.md', 'a');
    await lib.service.writeFile('book', 'research/deep/b.md', 'b');
    await lib.service.copyPath('book', 'research', 'research (copy)');
    expect(await lib.service.readFile('book', 'research (copy)/deep/b.md')).toBe('b');
    expect(await lib.service.readFile('book', 'research/deep/b.md')).toBe('b');
  });

  it('refuses to overwrite, to copy a missing path, or to copy into itself', async () => {
    await lib.service.writeFile('book', 'a.md', 'a');
    await lib.service.writeFile('book', 'b.md', 'b');
    await expect(lib.service.copyPath('book', 'a.md', 'b.md')).rejects.toThrow(/already exists/);
    await expect(lib.service.copyPath('book', 'nope.md', 'c.md')).rejects.toThrow(/does not exist/);
    await lib.service.writeFile('book', 'dir/x.md', 'x');
    await expect(lib.service.copyPath('book', 'dir', 'dir/copy')).rejects.toThrow(/inside itself/);
  });
});

describe('getPathKind', () => {
  it('reports files, folders and missing paths', async () => {
    await lib.service.writeFile('book', 'source/pitch.md', 'p');
    expect(await lib.service.getPathKind('book', 'source/pitch.md')).toBe('file');
    expect(await lib.service.getPathKind('book', 'source')).toBe('directory');
    expect(await lib.service.getPathKind('book', 'nope')).toBeNull();
  });
});

describe('the book archive folder stays out of normal listings', () => {
  beforeEach(async () => {
    await mkdir(path.join(bookRoot, '_archive', 'source'), { recursive: true });
    await writeFile(path.join(bookRoot, '_archive', 'source', 'old.md'), 'old words here', 'utf-8');
    await mkdir(path.join(bookRoot, '_archive', 'chapters', '03-gone'), { recursive: true });
    await writeFile(path.join(bookRoot, '_archive', 'chapters', '03-gone', 'draft.md'), 'gone', 'utf-8');
    await lib.service.writeFile('book', 'source/pitch.md', 'a pitch');
  });

  it('listDirectory hides _archive at the root but can still list inside it', async () => {
    const root = await lib.service.listDirectory('book');
    expect(root.map((e) => e.name)).not.toContain('_archive');
    const inside = await lib.service.listDirectory('book', '_archive');
    expect(inside.map((e) => e.name).sort()).toEqual(['chapters', 'source']);
  });

  it('getRecentFiles skips archived files', async () => {
    const recent = await lib.service.getRecentFiles('book', 50);
    expect(recent.map((r) => r.path)).toContain('source/pitch.md');
    expect(recent.some((r) => r.path.startsWith('_archive'))).toBe(false);
  });

  it('word counts and the manifest never treat a .restructure-… folder as a chapter', async () => {
    await mkdir(path.join(bookRoot, 'chapters', '.restructure-x-1-0-02-a'), { recursive: true });
    await writeFile(path.join(bookRoot, 'chapters', '.restructure-x-1-0-02-a', 'draft.md'), 'stranded words', 'utf-8');
    expect((await lib.service.countWordsPerChapter('book')).map((c) => c.slug)).toEqual([]);
    expect(await lib.service.countWords('book')).toBe(0);
    expect((await lib.service.getProjectManifest('book')).chapterCount).toBe(0);
    expect((await lib.service.assembleManuscript('book')).chapterCount).toBe(0);
  });

  it('word counts and the manifest ignore archived chapters', async () => {
    expect((await lib.service.countWordsPerChapter('book')).map((c) => c.slug)).toEqual([]);
    const manifest = await lib.service.getProjectManifest('book');
    expect(manifest.files.some((f) => f.path.includes('_archive'))).toBe(false);
    expect(manifest.chapterCount).toBe(0);
  });

  it('the raw archive file is untouched by listing', async () => {
    expect(await readFile(path.join(bookRoot, '_archive', 'source', 'old.md'), 'utf-8')).toBe('old words here');
  });
});
