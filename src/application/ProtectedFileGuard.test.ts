import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FileEntry } from '@domain/types';
import { STORY_PLANNING_PROTECTED_DIRS, STORY_PLANNING_PROTECTED_FILES } from '@domain/constants';
import { makeFakeFs } from '../test/fakes';
import type { FakeFileSystem } from '../test/fakes';
import { ProtectedFileGuard, describeGuardReport, hasGuardFindings } from './ProtectedFileGuard';

afterEach(() => {
  vi.restoreAllMocks();
});

const BOOK_ROOT = '/fake/books/test-book';

function makeBook(extra: Record<string, string> = {}): FakeFileSystem {
  return makeFakeFs({
    'source/pitch.md': 'original pitch',
    'source/scene-outline.md': 'outline',
    'about.json': '{"status":"first-draft"}',
    'chapters/01-start/draft.md': 'chapter one',
    'chapters/01-start/notes.md': 'note one',
    'chapters/02-next/draft.md': 'chapter two',
    ...extra,
  });
}

function capture(fs: FakeFileSystem) {
  return ProtectedFileGuard.capture(fs, 'test-book', STORY_PLANNING_PROTECTED_FILES, STORY_PLANNING_PROTECTED_DIRS);
}

const content = (fs: FakeFileSystem, rel: string) => fs.files.get(`test-book/${rel}`);

describe('ProtectedFileGuard', () => {
  it('puts back a changed chapter reported by absolute path (Claude CLI) or relative path (llama-server)', async () => {
    const fs = makeBook();
    const guard = await capture(fs);
    await fs.writeFile('test-book', 'chapters/01-start/draft.md', 'REWRITTEN');
    await fs.writeFile('test-book', 'source/pitch.md', 'NEW PITCH');

    const report = await guard.enforce([`${BOOK_ROOT}/chapters/01-start/draft.md`, './source/pitch.md']);

    expect(report.restored).toEqual(['chapters/01-start/draft.md', 'source/pitch.md']);
    expect(content(fs, 'chapters/01-start/draft.md')).toBe('chapter one');
    expect(content(fs, 'source/pitch.md')).toBe('original pitch');
    expect(hasGuardFindings(report)).toBe(true);
  });

  it('leaves allowed files alone — the story plan and the scene outline', async () => {
    const fs = makeBook();
    const guard = await capture(fs);
    await fs.writeFile('test-book', 'source/story-plan.md', '# Story Plan');
    await fs.writeFile('test-book', 'source/scene-outline.md', 'outline v2');

    const report = await guard.enforce(['source/story-plan.md', `${BOOK_ROOT}/source/scene-outline.md`]);

    expect(hasGuardFindings(report)).toBe(false);
    expect(content(fs, 'source/story-plan.md')).toBe('# Story Plan');
    expect(content(fs, 'source/scene-outline.md')).toBe('outline v2');
  });

  it('removes a new file the agent created inside the chapters', async () => {
    const fs = makeBook();
    const guard = await capture(fs);
    await fs.writeFile('test-book', 'chapters/03-new/draft.md', 'prose Spark should not write');

    const report = await guard.enforce(['chapters/03-new/draft.md']);

    expect(report.removed).toEqual(['chapters/03-new/draft.md']);
    expect(fs.files.has('test-book/chapters/03-new/draft.md')).toBe(false);
  });

  it('reports nothing for an unchanged file (e.g. a rejected write)', async () => {
    const fs = makeBook();
    const guard = await capture(fs);

    expect(hasGuardFindings(await guard.enforce(['chapters/02-next/draft.md']))).toBe(false);
  });

  it('catches a second write to the same file after putting it back', async () => {
    const fs = makeBook();
    const guard = await capture(fs);

    await fs.writeFile('test-book', 'about.json', '{"status":"final"}');
    expect((await guard.enforce(['about.json'])).restored).toEqual(['about.json']);
    await fs.writeFile('test-book', 'about.json', '{"status":"final"}');
    expect((await guard.enforce(['about.json'])).restored).toEqual(['about.json']);
    expect(content(fs, 'about.json')).toBe('{"status":"first-draft"}');
  });

  it('ignores paths outside the book and paths that escape it', async () => {
    const fs = makeBook();
    const guard = await capture(fs);

    const report = await guard.enforce([
      '/fake/books/other-book/chapters/01-start/draft.md',
      '/fake/userdata/author-profile.md',
      '../other-book/source/pitch.md',
      '',
    ]);

    expect(hasGuardFindings(report)).toBe(false);
    expect(guard.toBookRelative('chapters/../source/pitch.md')).toBe('source/pitch.md');
    expect(guard.toBookRelative('..')).toBeNull();
  });

  it('matches Windows paths case-insensitively', async () => {
    const fs = makeBook();
    fs.getAbsolutePath = (slug: string, rel: string) => `C:\\Users\\Me\\Novel Engine\\books\\${slug}${rel ? `\\${rel}` : ''}`;
    const guard = await capture(fs);

    expect(guard.toBookRelative('c:\\users\\me\\novel engine\\books\\test-book\\chapters\\01-start\\draft.md'))
      .toBe('chapters/01-start/draft.md');
    expect(guard.toBookRelative('D:\\elsewhere\\draft.md')).toBeNull();
  });

  it('sweepDeleted restores protected files that disappeared, without touching edited ones', async () => {
    const fs = makeBook();
    const guard = await capture(fs);
    await fs.deleteFile('test-book', 'chapters/02-next/draft.md');
    await fs.writeFile('test-book', 'chapters/01-start/draft.md', 'author edited this in the editor');

    const report = await guard.sweepDeleted();

    expect(report.restored).toEqual(['chapters/02-next/draft.md']);
    expect(content(fs, 'chapters/02-next/draft.md')).toBe('chapter two');
    expect(content(fs, 'chapters/01-start/draft.md')).toBe('author edited this in the editor');
  });

  it('reports a protected non-text file it could not snapshot, once', async () => {
    const fs = makeBook({ 'chapters/01-start/map.png': 'binary' });
    const guard = await capture(fs);

    expect((await guard.enforce(['chapters/01-start/map.png'])).failed).toEqual(['chapters/01-start/map.png']);
    expect(hasGuardFindings(await guard.enforce(['chapters/01-start/map.png']))).toBe(false);
  });

  it('reports a restore that fails and logs the error', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const fs = makeBook();
    const guard = await capture(fs);
    await fs.writeFile('test-book', 'source/pitch.md', 'changed');
    fs.writeFile = async () => {
      throw new Error('EROFS');
    };

    const report = await guard.enforce(['source/pitch.md']);

    expect(report.failed).toEqual(['source/pitch.md']);
    expect(error).toHaveBeenCalledWith(expect.stringContaining('Could not restore source/pitch.md'), expect.any(Error));
  });

  it('walks nested directory trees returned with children (real FileSystemService shape)', async () => {
    const fs = makeBook();
    const tree: FileEntry[] = [
      {
        name: '01-start',
        path: 'chapters/01-start',
        isDirectory: true,
        children: [{ name: 'draft.md', path: 'chapters\\01-start\\draft.md', isDirectory: false }],
      },
    ];
    fs.listDirectory = async () => tree;
    const guard = await capture(fs);
    await fs.writeFile('test-book', 'chapters/01-start/draft.md', 'changed');

    expect((await guard.enforce(['chapters/01-start/draft.md'])).restored).toEqual(['chapters/01-start/draft.md']);
  });

  it('survives a book without a chapters folder or with an unlistable one', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const empty = makeFakeFs({ 'source/pitch.md': 'p' });
    const guard = await capture(empty);
    expect(guard.isProtected('chapters/01/draft.md')).toBe(true);

    const broken = makeBook();
    broken.listDirectory = async () => {
      throw new Error('EIO');
    };
    await capture(broken);
    expect(error).toHaveBeenCalledWith(expect.stringContaining('Could not list chapters'), expect.any(Error));
  });
});

describe('describeGuardReport', () => {
  it('explains each kind of finding in plain language', () => {
    const text = describeGuardReport(
      { restored: ['source/pitch.md'], removed: ['chapters/09-x/draft.md'], failed: ['chapters/01/map.png'] },
      'Spark',
    );
    expect(text).toContain('Spark changed `source/pitch.md`, which a planning session must not touch. The earlier version has been put back.');
    expect(text).toContain('Spark created `chapters/09-x/draft.md` inside your written chapters. It has been removed.');
    expect(text).toContain('Use Version History to restore it.');
  });
});
