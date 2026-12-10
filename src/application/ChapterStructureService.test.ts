import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { IMotifLedgerService, IRevisionQueueService } from '@domain/interfaces';
import { ChapterStructureService } from './ChapterStructureService';
import { FileOrganizerService } from './FileOrganizerService';
import { VersionService } from './VersionService';
import { makeDb } from '../test/db';
import { makeLibrary, seedBook, type Library } from '../test/bookFixtures';
import { cleanupTempDirs, makeTempDir } from '../test/tempDir';

let lib: Library;
let db: ReturnType<typeof makeDb>;
let versions: VersionService;
let organizer: FileOrganizerService;
let busy: boolean;
let revisionQueue: { rewriteChapterReferences: ReturnType<typeof vi.fn> };
let motifLedger: { rewriteChapterReferences: ReturnType<typeof vi.fn> };
let service: ChapterStructureService;

const PROSE = 'Words words words.';

beforeEach(async () => {
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  lib = await makeLibrary(await makeTempDir());
  await seedBook(lib, 'book', {
    chapters: {
      '00-0-copyright': '# Copyright',
      '00-1-dedication': '# Dedication',
      '01-arrival': `# Chapter One: Arrival\n\n${PROSE}`,
      '02-the-map': `## Chapter 2\n\n${PROSE}`,
      '03-the-storm': `# CHAPTER THREE — The Storm\n\n${PROSE}`,
      'z0-afterword': '# Afterword',
    },
  });
  await lib.service.writeFile('book', 'chapters/02-the-map/notes.md', 'Map notes.');
  db = makeDb();
  versions = new VersionService(db, lib.service);
  busy = false;
  organizer = new FileOrganizerService(lib.service, versions, () => busy);
  revisionQueue = { rewriteChapterReferences: vi.fn(async () => undefined) };
  motifLedger = { rewriteChapterReferences: vi.fn(async () => undefined) };
  service = new ChapterStructureService(
    lib.service,
    versions,
    organizer,
    revisionQueue as unknown as IRevisionQueueService,
    motifLedger as unknown as IMotifLedgerService,
  );
});

afterEach(async () => {
  db.close();
  await cleanupTempDirs();
  vi.restoreAllMocks();
});

async function folders(): Promise<string[]> {
  return (await lib.service.listDirectory('book', 'chapters'))
    .filter((e) => e.isDirectory)
    .map((e) => e.name)
    .sort();
}

const draft = (folder: string) => lib.service.readFile('book', `chapters/${folder}/draft.md`);

describe('reorder', () => {
  it('renumbers folders, rewrites matching "Chapter N" headings, carries history and references', async () => {
    await versions.snapshotContent('book', 'chapters/03-the-storm/draft.md', await draft('03-the-storm'), 'agent');

    const result = await service.reorder('book', 'body', ['03-the-storm', '01-arrival', '02-the-map']);

    expect(result.label).toBe('Chapters reordered');
    expect(result.renamed).toEqual({
      '03-the-storm': '01-the-storm',
      '01-arrival': '02-arrival',
      '02-the-map': '03-the-map',
    });
    expect(result.canUndo).toBe(true);
    expect(await folders()).toEqual([
      '00-0-copyright', '00-1-dedication', '01-the-storm', '02-arrival', '03-the-map', 'z0-afterword',
    ]);
    expect(await draft('01-the-storm')).toMatch(/^# CHAPTER ONE — The Storm\n/);
    expect(await draft('02-arrival')).toMatch(/^# Chapter Two: Arrival\n/);
    expect(await draft('03-the-map')).toMatch(/^## Chapter 3\n/);
    expect(await lib.service.readFile('book', 'chapters/03-the-map/notes.md')).toBe('Map notes.');

    // History followed the folder. The heading renumber is an app edit: the agent
    // baseline moves with it, so the chapter isn't flagged as author-edited.
    const history = await versions.getHistory('book', 'chapters/01-the-storm/draft.md');
    expect(history.map((v) => v.source)).toEqual(['agent', 'agent']);
    expect(await versions.getUserEditsSinceAgentBaseline('book', 'chapters/01-the-storm/draft.md')).toBeNull();
    expect(await versions.getVersionCount('book', 'chapters/03-the-storm/draft.md')).toBe(0);

    expect(revisionQueue.rewriteChapterReferences).toHaveBeenCalledWith('book', result.renamed);
    expect(motifLedger.rewriteChapterReferences).toHaveBeenCalledWith('book', result.renamed);
  });

  it('undo puts everything back, redo does it again', async () => {
    await service.reorder('book', 'body', ['02-the-map', '01-arrival', '03-the-storm']);
    const undone = await service.undo('book');
    expect(undone?.label).toBe('Undid: Chapters reordered');
    expect(undone?.canRedo).toBe(true);
    expect(await folders()).toContain('01-arrival');
    expect(await draft('01-arrival')).toMatch(/^# Chapter One: Arrival/);
    expect(await draft('02-the-map')).toMatch(/^## Chapter 2/);

    const redone = await service.redo('book');
    expect(redone?.label).toBe('Redid: Chapters reordered');
    expect(await folders()).toContain('01-the-map');
    expect(await draft('01-the-map')).toMatch(/^## Chapter 1/);
    expect(await service.redo('book')).toBeNull();
  });

  it('a new change clears the redo history', async () => {
    await service.reorder('book', 'body', ['02-the-map', '01-arrival', '03-the-storm']);
    await service.undo('book');
    const result = await service.rename('book', '03-the-storm', 'The Gale');
    expect(result.canRedo).toBe(false);
    expect(await service.redo('book')).toBeNull();
  });

  it('refuses a stale order', async () => {
    await expect(service.reorder('book', 'body', ['01-arrival', '02-the-map'])).rejects.toThrow(/changed/);
  });

  it('leaves headings the author changed since alone on undo', async () => {
    await service.reorder('book', 'body', ['02-the-map', '01-arrival', '03-the-storm']);
    await lib.service.writeFile('book', 'chapters/01-the-map/draft.md', '# The Map, rewritten\n');
    await service.undo('book');
    expect(await draft('02-the-map')).toBe('# The Map, rewritten\n');
  });
});

describe('rename', () => {
  it('changes only the title part and keeps the number', async () => {
    const result = await service.rename('book', '02-the-map', 'A Map of Gull Point!');
    expect(result.renamed).toEqual({ '02-the-map': '02-a-map-of-gull-point' });
    expect(result.focus).toBe('02-a-map-of-gull-point');
    expect(await draft('02-a-map-of-gull-point')).toMatch(/^## Chapter 2/);
  });

  it('refuses fixed front matter, empty titles and clashes', async () => {
    await expect(service.rename('book', '00-0-copyright', 'Legal')).rejects.toThrow(/copyright page keeps/);
    await expect(service.rename('book', '00-1-dedication', 'For')).rejects.toThrow(/dedication keeps/);
    await expect(service.rename('book', '02-the-map', '???')).rejects.toThrow(/letters or numbers/);
    await expect(service.rename('book', '09-nope', 'X')).rejects.toThrow(/no longer exists/);
  });

  it('is a no-op change when the title slug is the same', async () => {
    const result = await service.rename('book', '02-the-map', 'The Map');
    expect(result.renamed).toEqual({});
  });
});

describe('insert', () => {
  it('inserts an empty chapter and renumbers the ones after it', async () => {
    const result = await service.insert('book', '01-arrival', 'after', 'The Letter');
    expect(result.focus).toBe('02-the-letter');
    expect(await folders()).toEqual([
      '00-0-copyright', '00-1-dedication', '01-arrival', '02-the-letter', '03-the-map', '04-the-storm', 'z0-afterword',
    ]);
    expect(await lib.service.listDirectory('book', 'chapters/02-the-letter')).toEqual([]);
    expect(await draft('04-the-storm')).toMatch(/^# CHAPTER FOUR — The Storm/);

    await service.undo('book');
    expect(await folders()).toEqual([
      '00-0-copyright', '00-1-dedication', '01-arrival', '02-the-map', '03-the-storm', 'z0-afterword',
    ]);
  });

  it('inserting before the first chapter keeps the book’s starting number', async () => {
    await service.insert('book', '01-arrival', 'before', 'Prologue');
    expect(await folders()).toContain('01-prologue');
    expect(await folders()).toContain('02-arrival');
  });

  it('undo keeps writing done in the inserted chapter by archiving it', async () => {
    await service.insert('book', '03-the-storm', 'after', 'Epilogue');
    await lib.service.writeFile('book', 'chapters/04-epilogue/draft.md', 'Some words.');
    const undone = await service.undo('book');
    expect(undone?.warnings[0]).toMatch(/archived instead of deleted/);
    expect(await folders()).not.toContain('04-epilogue');
    expect((await organizer.listArchive('book')).map((i) => i.originalPath)).toEqual(['chapters/04-epilogue']);
  });

  it('new front matter goes after the dedication', async () => {
    const result = await service.insert('book', '00-1-dedication', 'after', 'Epigraph');
    expect(result.focus).toBe('00-2-epigraph');
    await expect(service.insert('book', '00-1-dedication', 'before', 'X')).rejects.toThrow(/after the dedication/);
    await expect(service.insert('book', '00-0-copyright', 'after', 'X')).rejects.toThrow(/after the dedication/);
    await expect(service.insert('book', '01-arrival', 'after', '')).rejects.toThrow(/letters or numbers/);
  });
});

describe('moveToSection', () => {
  it('moves a story chapter to the end of the back matter and closes the gap', async () => {
    const result = await service.moveToSection('book', '02-the-map', 'back');
    expect(result.label).toBe('Moved to back matter');
    expect(result.focus).toBe('z1-the-map');
    expect(await folders()).toEqual([
      '00-0-copyright', '00-1-dedication', '01-arrival', '02-the-storm', 'z0-afterword', 'z1-the-map',
    ]);
    expect(await draft('02-the-storm')).toMatch(/^# CHAPTER TWO — The Storm/);
    // The moved chapter's own heading isn't a story-chapter number any more — left alone.
    expect(await draft('z1-the-map')).toMatch(/^## Chapter 2/);
  });

  it('moves into front matter after the dedication, and back again', async () => {
    await service.moveToSection('book', '01-arrival', 'front');
    expect(await folders()).toContain('00-2-arrival');
    expect(await folders()).toContain('01-the-map');
    await service.moveToSection('book', '00-2-arrival', 'body');
    expect(await folders()).toContain('03-arrival');
  });

  it('refuses fixed front matter and no-op moves', async () => {
    await expect(service.moveToSection('book', '00-0-copyright', 'back')).rejects.toThrow(/stay in the front matter/);
    await expect(service.moveToSection('book', '01-arrival', 'body')).rejects.toThrow(/already in the story chapters/);
  });
});

describe('archive and restore', () => {
  it('archives a chapter, closes the gap, and undo brings it back in place', async () => {
    await versions.snapshotContent('book', 'chapters/02-the-map/draft.md', await draft('02-the-map'), 'agent');
    const result = await service.archive('book', '02-the-map');
    expect(result.label).toBe('Chapter archived');
    expect(await folders()).toEqual(['00-0-copyright', '00-1-dedication', '01-arrival', '02-the-storm', 'z0-afterword']);
    const [archived] = await organizer.listArchive('book');
    expect(archived.archivedPath).toMatch(/^_archive\/[^/]+\/chapters\/02-the-map$/);
    expect(await lib.service.getPathKind('book', `${archived.archivedPath}/notes.md`)).toBe('file');
    expect(await versions.getVersionCount('book', `${archived.archivedPath}/draft.md`)).toBe(1);

    await service.undo('book');
    expect(await folders()).toEqual([
      '00-0-copyright', '00-1-dedication', '01-arrival', '02-the-map', '03-the-storm', 'z0-afterword',
    ]);
    expect(await versions.getVersionCount('book', 'chapters/02-the-map/draft.md')).toBe(1);
    expect(await organizer.listArchive('book')).toEqual([]);
  });

  it('restores an archived chapter at the end of its section, updating references to its new name', async () => {
    await service.archive('book', '01-arrival');
    const [item] = await organizer.listArchive('book');
    revisionQueue.rewriteChapterReferences.mockClear();
    const result = await service.restoreArchived('book', item.archivedPath);
    expect(result.focus).toBe('03-arrival');
    expect(result.renamed).toEqual({ '01-arrival': '03-arrival' });
    expect(revisionQueue.rewriteChapterReferences).toHaveBeenCalledWith('book', { '01-arrival': '03-arrival' });
    expect(await draft('03-arrival')).toMatch(/^# Chapter One: Arrival/);
  });

  it('refuses fixed chapters and things that are not archived chapters', async () => {
    await expect(service.archive('book', '00-1-dedication')).rejects.toThrow(/can't be archived/);
    await expect(service.restoreArchived('book', '_archive/chapters/99-x')).rejects.toThrow(/isn't in/);
    const notes = await organizer.archive('book', 'chapters/02-the-map/notes.md');
    await expect(service.restoreArchived('book', notes)).rejects.toThrow(/isn't a chapter/);
  });

  it('the Explorer restore refuses chapters (they need a free slot and reference updates)', async () => {
    await service.archive('book', '01-arrival');
    const [item] = await organizer.listArchive('book');
    await expect(organizer.restore('book', item.archivedPath)).rejects.toThrow(/chapters:restore/);
  });
});

describe('safety', () => {
  it('refuses to restructure (or undo) while an agent is working', async () => {
    await service.rename('book', '02-the-map', 'Map');
    busy = true;
    await expect(service.reorder('book', 'body', ['01-arrival', '02-map', '03-the-storm'])).rejects.toThrow(/agent is working/);
    await expect(service.undo('book')).rejects.toThrow(/agent is working/);
    busy = false;
    expect((await service.undo('book'))?.label).toBe('Undid: Chapter renamed'); // still there
  });

  it('rolls everything back when a rename fails part-way', async () => {
    const relocate = organizer.relocate.bind(organizer);
    let calls = 0;
    vi.spyOn(organizer, 'relocate').mockImplementation(async (slug, from, to) => {
      calls += 1;
      if (calls === 5) throw new Error('disk hiccup');
      return relocate(slug, from, to);
    });
    await expect(service.reorder('book', 'body', ['03-the-storm', '01-arrival', '02-the-map'])).rejects.toThrow('disk hiccup');
    expect(await folders()).toEqual([
      '00-0-copyright', '00-1-dedication', '01-arrival', '02-the-map', '03-the-storm', 'z0-afterword',
    ]);
    expect(revisionQueue.rewriteChapterReferences).not.toHaveBeenCalled();
    expect(await service.undo('book')).toBeNull();
  });

  it('turns reference-update failures into warnings', async () => {
    motifLedger.rewriteChapterReferences.mockRejectedValue(new Error('bad json'));
    const result = await service.rename('book', '02-the-map', 'Map');
    expect(result.warnings).toEqual(["Couldn't update chapter names in the motif ledger."]);
  });

  it('refuses an undo that no longer fits the chapters on disk, and clears the history', async () => {
    await service.rename('book', '02-the-map', 'Map');
    await lib.service.movePath('book', 'chapters/02-map', 'chapters/02-moved-by-hand');
    await expect(service.undo('book')).rejects.toThrow(/changed since then/);
    expect(await service.undo('book')).toBeNull();
  });

  it('copes with a book that has no chapters folder', async () => {
    await lib.service.deletePath('book', 'chapters');
    await expect(service.rename('book', '01-arrival', 'X')).rejects.toThrow(/no longer exists/);
  });
});

describe('heading renumbers keep real author edits visible', () => {
  it('still reports the author\'s own edits, but not the app\'s heading change', async () => {
    const original = await draft('03-the-storm');
    await versions.snapshotContent('book', 'chapters/03-the-storm/draft.md', original, 'agent');
    await lib.service.writeFile('book', 'chapters/03-the-storm/draft.md', `${original}\nThe author added this.`);
    await versions.snapshotContent('book', 'chapters/03-the-storm/draft.md', `${original}\nThe author added this.`, 'user');

    await service.reorder('book', 'body', ['03-the-storm', '01-arrival', '02-the-map']);

    const diff = await versions.getUserEditsSinceAgentBaseline('book', 'chapters/01-the-storm/draft.md');
    const changed = diff?.hunks.flatMap((h) => h.lines.filter((l) => l.type !== 'context').map((l) => l.content));
    expect(changed).toContain('The author added this.');
    expect(changed?.some((l) => /CHAPTER/.test(l))).toBe(false); // the renumbered heading isn't an author edit
  });
});

describe('interrupted moves (journal + recovery)', () => {
  const lockedFolder = () => {
    throw Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' });
  };

  it('says where a chapter is when it can\'t be put back, and recovers it later with its history', async () => {
    await versions.snapshotContent('book', 'chapters/01-arrival/draft.md', await draft('01-arrival'), 'agent');
    const stuck = new ChapterStructureService(
      lib.service, versions, organizer,
      revisionQueue as unknown as IRevisionQueueService, motifLedger as unknown as IMotifLedgerService,
      { injectFault: lockedFolder },
    );
    const err = await stuck.reorder('book', 'body', ['02-the-map', '01-arrival', '03-the-storm']).catch((e: Error) => e);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toMatch(/"01-arrival" is in chapters\/\.restructure-/);
    expect((err as Error).message).toMatch(/Nothing is lost/);
    const stranded = (await folders()).filter((f) => f.startsWith('.restructure-'));
    expect(stranded).toHaveLength(2);
    expect(await lib.service.fileExists('book', '_archive/.restructure-journal.json')).toBe(true);

    // Recovery (startup, "Fix now", or the next change) puts everything back.
    const notes = await service.recover('book');
    expect(notes[0]).toMatch(/Put back 2 chapter folder/);
    expect(await folders()).toEqual([
      '00-0-copyright', '00-1-dedication', '01-arrival', '02-the-map', '03-the-storm', 'z0-afterword',
    ]);
    expect(await versions.getVersionCount('book', 'chapters/01-arrival/draft.md')).toBe(1);
    expect(await lib.service.fileExists('book', '_archive/.restructure-journal.json')).toBe(false);
    expect(await service.recover('book')).toEqual([]);
  });

  it('recovers after a crash between a move and its journal update', async () => {
    await lib.service.movePath('book', 'chapters/01-arrival', 'chapters/.restructure-x-1-0-02-arrival');
    await lib.service.writeFile(
      'book',
      '_archive/.restructure-journal.json',
      JSON.stringify({
        version: 1, startedAt: 'x', phase: 1,
        moves: [{ from: '01-arrival', temp: '.restructure-x-1-0-02-arrival', to: '02-arrival', at: 'from' }],
      }),
    );
    await service.rename('book', '03-the-storm', 'The Gale'); // recovery runs first
    expect(await folders()).toContain('01-arrival');
    expect(await folders()).toContain('03-the-gale');
  });

  it('finishes putting back moves that had reached their new names', async () => {
    await lib.service.movePath('book', 'chapters/01-arrival', 'chapters/04-arrival');
    await lib.service.writeFile(
      'book',
      '_archive/.restructure-journal.json',
      JSON.stringify({
        version: 1, startedAt: 'x', phase: 2,
        moves: [{ from: '01-arrival', temp: '.restructure-y-1-0-04-arrival', to: '04-arrival', at: 'to' }],
      }),
    );
    await service.recover('book');
    expect(await folders()).toContain('01-arrival');
    expect(await folders()).not.toContain('04-arrival');
  });

  it('puts a leftover folder with no journal back under its chapter name (current format), keeping its history', async () => {
    await lib.service.movePath('book', 'chapters/03-the-storm', 'chapters/.restructure-z-9-0-03-the-storm');
    await versions.snapshotContent('book', 'chapters/.restructure-z-9-0-03-the-storm/draft.md', 'storm', 'agent');
    const notes = await service.recover('book');
    expect(notes).toEqual(['Put chapter "03-the-storm" back from a leftover folder.']);
    expect(await folders()).toContain('03-the-storm');
    expect(await versions.getVersionCount('book', 'chapters/03-the-storm/draft.md')).toBe(1);
    expect(await organizer.listArchive('book')).toEqual([]);
  });

  it('understands the early "<stamp>-<n>-<to>" leftover format, and uses the end of the section when the name is taken', async () => {
    // Early builds named the temp folder after where the chapter was going.
    await lib.service.makeDirectory('book', 'chapters/.restructure-mxh4nixc-1-03-the-storm');
    await lib.service.writeFile('book', 'chapters/.restructure-mxh4nixc-1-03-the-storm/draft.md', 'second storm');
    await lib.service.makeDirectory('book', 'chapters/.restructure-mxh4nixc-2-z1-notes');
    const notes = await service.recover('book');
    expect(notes).toEqual([
      'Put chapter "04-the-storm" back from a leftover folder.', // 03-the-storm already exists
      'Put chapter "z1-notes" back from a leftover folder.',
    ]);
    expect(await draft('04-the-storm')).toBe('second storm');
  });

  it('leaves an unrecognisable leftover where it is and says so (never archives it)', async () => {
    await lib.service.makeDirectory('book', 'chapters/.restructure-what-is-this');
    const notes = await service.recover('book');
    expect(notes[0]).toMatch(/Couldn't tell which chapter "chapters\/\.restructure-what-is-this" holds/);
    expect(await folders()).toContain('.restructure-what-is-this');
    expect(await organizer.listArchive('book')).toEqual([]);
    // It doesn't block other changes.
    expect((await service.rename('book', '02-the-map', 'Map')).label).toBe('Chapter renamed');
  });

  it('a chapter archived as a leftover by an earlier build can still be restored as a chapter', async () => {
    await lib.service.movePath('book', 'chapters/03-the-storm', 'chapters/.restructure-mxh4nixc-1-03-the-storm');
    const archived = await organizer.archiveUnchecked('book', 'chapters/.restructure-mxh4nixc-1-03-the-storm', true);
    const result = await service.restoreArchived('book', archived);
    expect(result.focus).toBe('03-the-storm');
    expect(await folders()).toContain('03-the-storm');
  });

  it('refuses to run "Fix now" while an agent is working', async () => {
    busy = true;
    await expect(service.recover('book')).rejects.toThrow(/agent is working/);
    busy = false;
  });

  it('undo after a journal recovery explains that the history was cleared', async () => {
    await service.rename('book', '02-the-map', 'Map');
    await lib.service.writeFile(
      'book',
      '_archive/.restructure-journal.json',
      JSON.stringify({ version: 1, startedAt: 'x', phase: 1, moves: [] }),
    );
    await expect(service.undo('book')).rejects.toThrow(/Undo history was cleared/);
  });

  it('a damaged (e.g. empty) journal is set aside and recovery falls back to the folder names', async () => {
    await lib.service.movePath('book', 'chapters/01-arrival', 'chapters/.restructure-k-1-0-01-arrival');
    await lib.service.writeFile('book', '_archive/.restructure-journal.json', '');
    const notes = await service.recover('book');
    expect(notes[0]).toMatch(/was damaged, so the chapters were put back using their folder names — please check the chapter order/);
    expect(notes[0]).toMatch(/kept as _archive\/\.restructure-journal\.damaged-\d+\.json/);
    expect(notes[1]).toBe('Put chapter "01-arrival" back from a leftover folder.');
    expect(await lib.service.fileExists('book', '_archive/.restructure-journal.json')).toBe(false);
    // Unsafe names count as damage too, and changes keep working afterwards.
    await lib.service.writeFile('book', '_archive/.restructure-journal.json', '{"moves":[{"from":"../x","temp":"t","to":"y"}]}');
    expect((await service.rename('book', '02-the-map', 'Map')).label).toBe('Chapter renamed');
  });

  it('a journal marked completed is just cleared', async () => {
    await lib.service.writeFile(
      'book',
      '_archive/.restructure-journal.json',
      JSON.stringify({ version: 1, startedAt: 'x', phase: 2, completed: true, moves: [{ from: '09-gone', temp: '.restructure-a-1-0-09-gone', to: '10-gone', at: 'to' }] }),
    );
    expect(await service.recover('book')).toEqual([]);
    expect(await lib.service.fileExists('book', '_archive/.restructure-journal.json')).toBe(false);
  });

  it('a journal that can\'t be deleted after a finished move doesn\'t turn it into a failure', async () => {
    const deleteFile = lib.service.deleteFile.bind(lib.service);
    vi.spyOn(lib.service, 'deleteFile').mockImplementation(async (slug, p) => {
      if (p === '_archive/.restructure-journal.json') throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' });
      return deleteFile(slug, p);
    });
    const result = await service.reorder('book', 'body', ['02-the-map', '01-arrival', '03-the-storm']);
    expect(result.label).toBe('Chapters reordered');
    expect(revisionQueue.rewriteChapterReferences).toHaveBeenCalled();
    const marker = JSON.parse(await lib.service.readFile('book', '_archive/.restructure-journal.json')) as { completed?: boolean };
    expect(marker.completed).toBe(true);
    vi.mocked(lib.service.deleteFile).mockRestore();
    // The next change sees the completed marker and leaves the chapters alone.
    await service.rename('book', '03-the-storm', 'Gale');
    expect(await folders()).toEqual(['00-0-copyright', '00-1-dedication', '01-the-map', '02-arrival', '03-gale', 'z0-afterword']);
  });

  it('if a later step fails after the folders moved, the move is rolled back too', async () => {
    vi.spyOn(lib.service, 'makeDirectory').mockRejectedValueOnce(new Error('EIO'));
    await expect(service.insert('book', '01-arrival', 'after', 'New')).rejects.toThrow('EIO');
    expect(await folders()).toEqual(['00-0-copyright', '00-1-dedication', '01-arrival', '02-the-map', '03-the-storm', 'z0-afterword']);
  });

  it('recoverAll logs instead of throwing, ignores the busy check (startup), and keeps its notes for the chapter list once', async () => {
    busy = true;
    await lib.service.movePath('book', 'chapters/01-arrival', 'chapters/.restructure-k-1-0-01-arrival');
    await expect(service.recoverAll(['book', 'missing'])).resolves.toBeUndefined();
    expect(await folders()).toContain('01-arrival');
    busy = false;
    expect(await service.takeStartupNotes('book')).toEqual(['Put chapter "01-arrival" back from a leftover folder.']);
    expect(await service.takeStartupNotes('book')).toEqual([]);
  });
});

describe('archived chapter files follow their chapter', () => {
  it('restores a file archived from a chapter into the chapter\'s new folder', async () => {
    const archived = await organizer.archive('book', 'chapters/02-the-map/notes.md');
    await service.reorder('book', 'body', ['02-the-map', '01-arrival', '03-the-storm']);
    expect(await organizer.restore('book', archived)).toBe('chapters/01-the-map/notes.md');
    expect(await folders()).not.toContain('02-the-map');
  });
});

describe('older books', () => {
  it('treats 00-copyright / 01-dedication as fixed front matter and keeps story chapters starting at 02', async () => {
    const legacyLib = await makeLibrary(await makeTempDir());
    await seedBook(legacyLib, 'old', {
      chapters: { '00-copyright': '# Copyright', '01-dedication': '# Dedication', '02-start': '# Chapter One', '03-end': '# Chapter Two' },
    });
    const legacyVersions = new VersionService(db, legacyLib.service);
    const legacyOrganizer = new FileOrganizerService(legacyLib.service, legacyVersions, () => false);
    const legacy = new ChapterStructureService(
      legacyLib.service, legacyVersions, legacyOrganizer,
      revisionQueue as unknown as IRevisionQueueService, motifLedger as unknown as IMotifLedgerService,
    );
    await legacy.reorder('old', 'body', ['03-end', '02-start']);
    const names = (await legacyLib.service.listDirectory('old', 'chapters')).map((e) => e.name).sort();
    expect(names).toEqual(['00-copyright', '01-dedication', '02-end', '03-start']);
    expect(await legacyLib.service.readFile('old', 'chapters/02-end/draft.md')).toBe('# Chapter One');
    await expect(legacy.rename('old', '01-dedication', 'For You')).rejects.toThrow(/dedication keeps/);
  });
});

