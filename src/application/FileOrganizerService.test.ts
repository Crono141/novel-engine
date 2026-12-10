import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BOOK_BUSY_MESSAGE, FileOrganizerService } from './FileOrganizerService';
import { VersionService } from './VersionService';
import { makeDb } from '../test/db';
import { makeLibrary, seedBook, type Library } from '../test/bookFixtures';
import { cleanupTempDirs, makeTempDir } from '../test/tempDir';

let lib: Library;
let db: ReturnType<typeof makeDb>;
let versions: VersionService;
let busy: boolean;
let service: FileOrganizerService;

beforeEach(async () => {
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  lib = await makeLibrary(await makeTempDir());
  await seedBook(lib, 'book', {
    title: 'Book',
    chapters: { '02-one': 'Chapter one.' },
    files: {
      'source/pitch.md': 'The pitch.',
      'source/ideas.md': 'Some ideas.',
      'research/places.md': 'Places.',
      'research/deep/people.md': 'People.',
    },
  });
  db = makeDb();
  versions = new VersionService(db, lib.service);
  busy = false;
  service = new FileOrganizerService(lib.service, versions, () => busy);
});

afterEach(async () => {
  db.close();
  await cleanupTempDirs();
  vi.restoreAllMocks();
});

const exists = (p: string) => lib.service.fileExists('book', p);

describe('rename', () => {
  it('renames a file in place and carries its history along', async () => {
    await versions.snapshotContent('book', 'source/ideas.md', 'Some ideas.', 'user');
    expect(await service.rename('book', 'source/ideas.md', ' brainstorm.md ')).toBe('source/brainstorm.md');
    expect(await exists('source/brainstorm.md')).toBe(true);
    expect(await versions.getVersionCount('book', 'source/brainstorm.md')).toBe(1);
    expect(await versions.getVersionCount('book', 'source/ideas.md')).toBe(0);
  });

  it('renames folders, re-keying history for everything inside', async () => {
    await versions.snapshotContent('book', 'research/deep/people.md', 'People.', 'user');
    expect(await service.rename('book', 'research', 'notes')).toBe('notes');
    expect(await versions.getVersionCount('book', 'notes/deep/people.md')).toBe(1);
  });

  it('returns the same path when the name is unchanged', async () => {
    expect(await service.rename('book', 'source/ideas.md', 'ideas.md')).toBe('source/ideas.md');
  });

  it('refuses agent-critical files, chapter folders, structural folders and the book root', async () => {
    await expect(service.rename('book', 'source/pitch.md', 'x.md')).rejects.toThrow(/can't be renamed/);
    await expect(service.rename('book', 'chapters/02-one/draft.md', 'x.md')).rejects.toThrow(/can't be renamed/);
    await expect(service.rename('book', 'chapters/02-one', '02-two')).rejects.toThrow(/can't be renamed/);
    await expect(service.rename('book', 'source', 'src')).rejects.toThrow(/can't be renamed/);
    await expect(service.rename('book', '', 'x')).rejects.toThrow(/book folder itself/);
  });

  it('refuses names the app reserves, bad names, clashes and missing files', async () => {
    await expect(service.rename('book', 'source/ideas.md', 'pitch.md')).rejects.toThrow(/already exists|name the app uses/);
    await expect(service.rename('book', 'source/ideas.md', 'story-bible.md')).rejects.toThrow(/name the app uses/);
    await expect(service.rename('book', 'source/ideas.md', 'a/b.md')).rejects.toThrow(/can't contain/);
    await expect(service.rename('book', 'source/ideas.md', '   ')).rejects.toThrow(/Type a name/);
    await expect(service.rename('book', 'research', '_archive')).rejects.toThrow(/reserved/);
    await expect(service.rename('book', 'source/gone.md', 'x.md')).rejects.toThrow(/no longer exists/);
  });

  it('is blocked while an agent writes to the book', async () => {
    busy = true;
    await expect(service.rename('book', 'source/ideas.md', 'x.md')).rejects.toThrow(BOOK_BUSY_MESSAGE);
    expect(await exists('source/ideas.md')).toBe(true);
  });

  it('puts the file back when history cannot follow', async () => {
    vi.spyOn(versions, 'moveHistory').mockRejectedValueOnce(new Error('db locked'));
    await expect(service.rename('book', 'source/ideas.md', 'x.md')).rejects.toThrow('db locked');
    expect(await exists('source/ideas.md')).toBe(true);
    expect(await exists('source/x.md')).toBe(false);
  });
});

describe('move', () => {
  it('moves a file into another folder and to the book root', async () => {
    expect(await service.move('book', 'source/ideas.md', 'research')).toBe('research/ideas.md');
    expect(await service.move('book', 'research/ideas.md', '')).toBe('ideas.md');
    expect(await exists('ideas.md')).toBe(true);
  });

  it('is a no-op into the current folder', async () => {
    expect(await service.move('book', 'research/places.md', 'research')).toBe('research/places.md');
  });

  it('refuses bad destinations and protected items', async () => {
    await expect(service.move('book', 'research', 'research/deep')).rejects.toThrow(/inside itself/);
    await expect(service.move('book', 'research/places.md', 'nowhere')).rejects.toThrow(/doesn't exist/);
    await expect(service.move('book', 'research/places.md', '_archive')).rejects.toThrow(/Use Archive/);
    await expect(service.move('book', 'research/places.md', 'chapters')).rejects.toThrow(/can't be moved into/);
    await expect(service.move('book', 'source/pitch.md', 'research')).rejects.toThrow(/can't be moved/);
    busy = true;
    await expect(service.move('book', 'research/places.md', 'source')).rejects.toThrow(BOOK_BUSY_MESSAGE);
  });
});

describe('duplicate', () => {
  it('copies next to the original with (copy), (copy 2), …', async () => {
    expect(await service.duplicate('book', 'source/ideas.md')).toBe('source/ideas (copy).md');
    expect(await service.duplicate('book', 'source/ideas.md')).toBe('source/ideas (copy 2).md');
    expect(await service.duplicate('book', 'research')).toBe('research (copy)');
    expect(await lib.service.readFile('book', 'research (copy)/deep/people.md')).toBe('People.');
  });

  it('may duplicate agent-critical files (even while busy) but not chapter folders', async () => {
    busy = true;
    expect(await service.duplicate('book', 'source/pitch.md')).toBe('source/pitch (copy).md');
    await expect(service.duplicate('book', 'chapters/02-one')).rejects.toThrow(/can't be duplicated/);
  });
});

describe('archive, restore and delete permanently', () => {
  it('archives under _archive/<container>/<original path>, lists it, and restores it with its history', async () => {
    await versions.snapshotContent('book', 'source/ideas.md', 'Some ideas.', 'user');
    const archived = await service.archive('book', 'source/ideas.md');
    expect(archived).toMatch(/^_archive\/[^/]+\/source\/ideas\.md$/);
    expect(await exists('source/ideas.md')).toBe(false);
    expect(await versions.getVersionCount('book', archived)).toBe(1);

    const listed = await service.listArchive('book');
    expect(listed).toEqual([
      expect.objectContaining({ archivedPath: archived, originalPath: 'source/ideas.md', isDirectory: false }),
    ]);
    // The archive is hidden from the normal tree.
    expect((await lib.service.listDirectory('book')).some((e) => e.name === '_archive')).toBe(false);

    expect(await service.restore('book', archived)).toBe('source/ideas.md');
    expect(await versions.getVersionCount('book', 'source/ideas.md')).toBe(1);
    expect(await service.listArchive('book')).toEqual([]);
    // The emptied container folder is tidied away.
    expect(await lib.service.getPathKind('book', archived.split('/').slice(0, 2).join('/'))).toBeNull();
  });

  it('gives each archived item its own container, and suffixes only when restoring onto a clash', async () => {
    const first = await service.archive('book', 'source/ideas.md');
    await lib.service.writeFile('book', 'source/ideas.md', 'New ideas.');
    const second = await service.archive('book', 'source/ideas.md');
    expect(second).toMatch(/\/source\/ideas\.md$/);
    expect(second.split('/')[1]).not.toBe(first.split('/')[1]);

    await lib.service.writeFile('book', 'source/ideas.md', 'Newest ideas.');
    expect(await service.restore('book', first)).toBe('source/ideas (2).md');
    expect(await lib.service.readFile('book', 'source/ideas.md')).toBe('Newest ideas.');
  });

  it('archives folders and agent-critical files, but not structural or chapter folders', async () => {
    expect(await service.archive('book', 'research')).toMatch(/^_archive\/[^/]+\/research$/);
    expect(await service.archive('book', 'source/pitch.md')).toMatch(/^_archive\/[^/]+\/source\/pitch\.md$/);
    await expect(service.archive('book', 'chapters/02-one')).rejects.toThrow(/can't be archived/);
    await expect(service.archive('book', 'source')).rejects.toThrow(/can't be archived/);
    const listed = await service.listArchive('book');
    expect(listed.map((i) => i.originalPath).sort()).toEqual(['research', 'source/pitch.md']);
  });

  it('archive and restore are blocked while busy', async () => {
    const archived = await service.archive('book', 'source/ideas.md');
    busy = true;
    await expect(service.archive('book', 'research')).rejects.toThrow(BOOK_BUSY_MESSAGE);
    await expect(service.restore('book', archived)).rejects.toThrow(BOOK_BUSY_MESSAGE);
  });

  it('deletes archived items permanently along with their history', async () => {
    await versions.snapshotContent('book', 'research/places.md', 'Places.', 'user');
    const archived = await service.archive('book', 'research');
    await service.deleteArchived('book', archived);
    expect(await lib.service.getPathKind('book', archived)).toBeNull();
    expect(await versions.getVersionCount('book', `${archived}/places.md`)).toBe(0);
    expect(await service.listArchive('book')).toEqual([]);
  });

  it('deleting an archived folder never takes a later-archived item with it', async () => {
    const folder = await service.archive('book', 'research');
    await lib.service.writeFile('book', 'research/places.md', 'Places, again.');
    await versions.snapshotContent('book', 'research/places.md', 'Places, again.', 'user');
    const file = await service.archive('book', 'research/places.md');
    expect(file.startsWith(`${folder}/`)).toBe(false);

    await service.deleteArchived('book', folder);
    expect(await lib.service.readFile('book', file)).toBe('Places, again.');
    expect(await versions.getVersionCount('book', file)).toBe(1);
  });

  it('refuses to delete an archived item that has other archived items inside it (hand-edited index)', async () => {
    await lib.service.writeFile('book', '_archive/old/research/a.md', 'a');
    await lib.service.writeFile(
      'book',
      '_archive/.archive-index.json',
      JSON.stringify({
        version: 1,
        items: [
          { archivedPath: '_archive/old/research', originalPath: 'research', isDirectory: true, archivedAt: '1' },
          { archivedPath: '_archive/old/research/a.md', originalPath: 'research/a.md', isDirectory: false, archivedAt: '2' },
        ],
      }),
    );
    await expect(service.deleteArchived('book', '_archive/old/research')).rejects.toThrow(/contains other archived items \(a\.md\)/);
  });

  it('only trusts index entries that point into the archive and back into the book', async () => {
    await lib.service.writeFile('book', 'source/secret.md', 'x');
    await lib.service.writeFile(
      'book',
      '_archive/.archive-index.json',
      JSON.stringify({
        version: 1,
        items: [
          { archivedPath: 'source/secret.md', originalPath: 'source/elsewhere.md', isDirectory: false, archivedAt: '1' },
          { archivedPath: '_archive/../source/secret.md', originalPath: 'x.md', isDirectory: false, archivedAt: '1' },
          { archivedPath: '_archive/c/x.md', originalPath: '../outside.md', isDirectory: false, archivedAt: '1' },
          { archivedPath: '_archive/.archive-index.json', originalPath: 'x.md', isDirectory: false, archivedAt: '1' },
        ],
      }),
    );
    expect(await service.listArchive('book')).toEqual([]);
    await expect(service.restore('book', 'source/secret.md')).rejects.toThrow(/Only archived items can be restored/);
    await expect(service.restore('book', '_archive/../source/secret.md')).rejects.toThrow(/Only archived|isn't in/);
  });

  it('won\'t restore a file into a chapter folder that is no longer in the book', async () => {
    const archived = await service.archive('book', 'chapters/02-one/draft.md');
    await lib.service.deletePath('book', 'chapters/02-one');
    await expect(service.restore('book', archived)).rejects.toThrow(/came from chapter folder "02-one".*Restore that chapter first/);
  });

  it('only deletes things that are in the archive index', async () => {
    await expect(service.deleteArchived('book', 'source/ideas.md')).rejects.toThrow(/Only archived/);
    await expect(service.deleteArchived('book', '_archive')).rejects.toThrow(/Only archived/);
    await expect(service.deleteArchived('book', '_archive/.archive-index.json')).rejects.toThrow(/Only archived/);
    await expect(service.deleteArchived('book', '_archive/source/nothing.md')).rejects.toThrow(/isn't in/);
    await expect(service.restore('book', '_archive/source/nothing.md')).rejects.toThrow(/isn't in/);
  });

  it('drops index entries whose files were removed by hand, and reports them on restore', async () => {
    const archived = await service.archive('book', 'source/ideas.md');
    await lib.service.deletePath('book', archived);
    expect(await service.listArchive('book')).toEqual([]);
    await expect(service.restore('book', archived)).rejects.toThrow(/no longer in the archive/);
  });

  it('reports a damaged archive index instead of guessing', async () => {
    await lib.service.writeFile('book', '_archive/.archive-index.json', '{not json');
    await expect(service.listArchive('book')).rejects.toThrow(/damaged/);
  });

  it('ignores malformed entries in the index', async () => {
    await lib.service.writeFile(
      'book',
      '_archive/.archive-index.json',
      JSON.stringify({ version: 1, items: [{ archivedPath: 5 }, null] }),
    );
    expect(await service.listArchive('book')).toEqual([]);
  });

  it('rolls the move back when the archive index cannot be written', async () => {
    vi.spyOn(lib.service, 'writeFile').mockRejectedValueOnce(new Error('disk full'));
    await expect(service.archive('book', 'source/ideas.md')).rejects.toThrow('disk full');
    expect(await exists('source/ideas.md')).toBe(true);
  });
});

describe('chapter folder contents survive the automatic chapter tidy-up', () => {
  it('duplicates and restores drafts/notes under draft-… / notes-… names', async () => {
    expect(await service.duplicate('book', 'chapters/02-one/draft.md')).toBe('chapters/02-one/draft-copy.md');
    expect(await service.duplicate('book', 'chapters/02-one/draft.md')).toBe('chapters/02-one/draft-copy-2.md');
    const archived = await service.archive('book', 'chapters/02-one/draft.md');
    await lib.service.writeFile('book', 'chapters/02-one/draft.md', 'A new draft.');
    expect(await service.restore('book', archived)).toBe('chapters/02-one/draft-2.md');
  });

  it('refuses renames the tidy-up would undo', async () => {
    await lib.service.writeFile('book', 'chapters/02-one/ideas.md', 'x');
    await expect(service.rename('book', 'chapters/02-one/ideas.md', 'draft2.md')).rejects.toThrow(/tidied up automatically/);
    expect(await service.rename('book', 'chapters/02-one/ideas.md', 'draft-ideas.md')).toBe('chapters/02-one/draft-ideas.md');
  });
});

describe('serialization', () => {
  it('runs operations on one book one after another', async () => {
    const results = await Promise.all([
      service.duplicate('book', 'source/ideas.md'),
      service.duplicate('book', 'source/ideas.md'),
      service.duplicate('book', 'source/ideas.md'),
    ]);
    expect(results).toEqual(['source/ideas (copy).md', 'source/ideas (copy 2).md', 'source/ideas (copy 3).md']);
  });

  it('a failed operation does not block the next one', async () => {
    await expect(service.rename('book', 'nope.md', 'x.md')).rejects.toThrow();
    expect(await service.rename('book', 'source/ideas.md', 'y.md')).toBe('source/y.md');
  });
});
