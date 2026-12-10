import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { UnsavedTextService } from './UnsavedTextService';
import { VersionService } from './VersionService';
import { ChapterValidator } from './ChapterValidator';
import { KeptTextStore } from '@infra/filesystem/KeptTextStore';
import { makeDb } from '../test/db';
import { makeLibrary, seedBook, type Library } from '../test/bookFixtures';
import { cleanupTempDirs, makeTempDir } from '../test/tempDir';

let lib: Library;
let db: ReturnType<typeof makeDb>;
let versions: VersionService;
let busy: boolean;
let service: UnsavedTextService;

beforeEach(async () => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  lib = await makeLibrary(await makeTempDir());
  await seedBook(lib, 'book', {
    chapters: { '02-the-map': 'Map draft.' },
    files: { 'source/ideas.md': 'Ideas.' },
  });
  db = makeDb();
  versions = new VersionService(db, lib.service);
  busy = false;
  service = new UnsavedTextService(new KeptTextStore(lib.userDataDir), lib.service, versions, () => busy);
});

afterEach(async () => {
  db.close();
  await cleanupTempDirs();
  vi.restoreAllMocks();
});

describe('UnsavedTextService', () => {
  it('writes kept text to a recovery file at once, and lists it again later (e.g. after a restart)', async () => {
    const kept = await service.keep('book', 'chapters\\02-the-map\\draft.md', 'Map draft. Edited.', 'Map draft.');
    expect(kept.path).toBe('chapters/02-the-map/draft.md');
    expect(kept.recoveryFile).toContain(path.join(lib.userDataDir, 'unsaved-text', 'book') + path.sep);
    const fresh = new UnsavedTextService(new KeptTextStore(lib.userDataDir), lib.service, versions, () => false);
    expect(await fresh.list()).toEqual([kept]);
    expect(await fresh.recoveryFile(kept.id)).toBe(kept.recoveryFile);
  });

  it('Save again overwrites the original only when it still matches what the text was based on', async () => {
    const kept = await service.keep('book', 'chapters/02-the-map/draft.md', 'Map draft. Edited.', 'Map draft.');
    expect(await service.saveAgain(kept.id)).toEqual({ saved: true, path: 'chapters/02-the-map/draft.md' });
    expect(await lib.service.readFile('book', 'chapters/02-the-map/draft.md')).toBe('Map draft. Edited.');
    expect(await versions.getHistory('book', 'chapters/02-the-map/draft.md')).toHaveLength(1);
    expect(await service.list()).toEqual([]);
  });

  it('won\'t overwrite a file that changed since (an agent revised it) — offers a copy instead', async () => {
    const kept = await service.keep('book', 'chapters/02-the-map/draft.md', 'Old draft + my edit.', 'Map draft.');
    await lib.service.writeFile('book', 'chapters/02-the-map/draft.md', "Verity's newer revision.");
    const result = await service.saveAgain(kept.id);
    expect(result).toMatchObject({ saved: false, canSaveCopy: true });
    expect(result.saved === false && result.reason).toMatch(/has changed since you were editing it/);
    expect(await lib.service.readFile('book', 'chapters/02-the-map/draft.md')).toBe("Verity's newer revision.");

    const copy = await service.saveAsCopy(kept.id);
    expect(copy).toMatch(/^chapters\/02-the-map\/draft-unsaved-[\d-]+\.md$/);
    expect(await lib.service.readFile('book', copy)).toBe('Old draft + my edit.');
    expect(await service.list()).toEqual([]);

    // The automatic chapter tidy-up leaves the copy alone.
    expect(await new ChapterValidator(lib.booksDir).validateAndCorrect('book')).toEqual([]);
    expect(await lib.service.fileExists('book', copy)).toBe(true);
  });

  it('won\'t overwrite while an agent is working on the book', async () => {
    const kept = await service.keep('book', 'source/ideas.md', 'Ideas, edited.', 'Ideas.');
    busy = true;
    const result = await service.saveAgain(kept.id);
    expect(result).toMatchObject({ saved: false, canSaveCopy: true });
    expect(result.saved === false && result.reason).toMatch(/agent is working/);
    expect(await lib.service.readFile('book', 'source/ideas.md')).toBe('Ideas.');
  });

  it('never recreates a chapter folder that moved away (no save, no copy)', async () => {
    const kept = await service.keep('book', 'chapters/02-the-map/notes.md', 'Notes.', '');
    await lib.service.deletePath('book', 'chapters/02-the-map');
    expect(await service.saveAgain(kept.id)).toMatchObject({ saved: false, canSaveCopy: false });
    await expect(service.saveAsCopy(kept.id)).rejects.toThrow(/isn't in the book any more/);
    expect(await lib.service.getPathKind('book', 'chapters/02-the-map')).toBeNull();
  });

  it('saves a brand-new file whose base was empty, and names copies so the tidy-up and clashes are avoided', async () => {
    const created = await service.keep('book', 'chapters/02-the-map/notes.md', 'New notes.', '');
    expect(await service.saveAgain(created.id)).toMatchObject({ saved: true });

    const odd = await service.keep('book', 'chapters/02-the-map/chapter-two.md', 'Odd.', 'x');
    const copy = await service.saveAsCopy(odd.id);
    expect(copy).toMatch(/^chapters\/02-the-map\/notes-unsaved-[\d-]+-chapter-two\.md$/);

    const a = await service.keep('book', 'source/ideas.md', 'A', 'x');
    const b = await service.keep('book', 'source/ideas.md', 'B', 'x');
    const first = await service.saveAsCopy(a.id);
    const second = await service.saveAsCopy(b.id);
    expect(first).not.toBe(second);
    expect(second).toMatch(/^source\/ideas-unsaved-[\d-]+(-2)?\.md$/);
  });

  it('discards, and reports unknown items plainly', async () => {
    const kept = await service.keep('book', 'source/ideas.md', 'x', 'Ideas.');
    await service.discard(kept.id);
    expect(await service.list()).toEqual([]);
    await expect(service.saveAgain('nope')).rejects.toThrow(/no longer there/);
  });
});
