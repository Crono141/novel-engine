import { describe, expect, it } from 'vitest';
import {
  AGENT_CRITICAL_FILES,
  AGENT_FILE_ARCHIVE_WARNING,
  getFileActionPolicy,
  isAgentCriticalPath,
  isArchivePath,
  isChapterFolderPath,
  isProtectedFolder,
  isTidiedChapterFileName,
  variantName,
  isSameOrInside,
  isValidMoveDestination,
  normalizeBookPath,
  splitExtension,
  validateEntryName,
} from './bookPaths';
import { PHASE_OUTPUT_FILES } from './constants';

describe('path helpers', () => {
  it('normalises separators, ./ prefixes and trailing slashes', () => {
    expect(normalizeBookPath('./source\\pitch.md/')).toBe('source/pitch.md');
  });

  it('recognises the archive, chapter folders and containment', () => {
    expect(isArchivePath('_archive')).toBe(true);
    expect(isArchivePath('_archive/source/a.md')).toBe(true);
    expect(isArchivePath('_archived/x')).toBe(false);
    expect(isChapterFolderPath('chapters/03-x')).toBe(true);
    expect(isChapterFolderPath('chapters/03-x/draft.md')).toBe(false);
    expect(isSameOrInside('a/b/c', 'a/b')).toBe(true);
    expect(isSameOrInside('a/bc', 'a/b')).toBe(false);
  });

  it('splits extensions, leaving dotfiles and extensionless names whole', () => {
    expect(splitExtension('pitch.md')).toEqual({ base: 'pitch', ext: '.md' });
    expect(splitExtension('.env')).toEqual({ base: '.env', ext: '' });
    expect(splitExtension('README')).toEqual({ base: 'README', ext: '' });
  });
});

describe('agent-critical paths', () => {
  it('include every phase output file', () => {
    for (const files of Object.values(PHASE_OUTPUT_FILES)) {
      for (const file of files ?? []) expect(AGENT_CRITICAL_FILES.has(file)).toBe(true);
    }
  });

  it('cover manifest sources, chapter draft/notes, the built book and agent folders', () => {
    for (const p of [
      'source/story-bible.md',
      'source/voice-profile.md',
      'about.json',
      'source/reader-report-v1.md',
      'source/motif-ledger.json',
      'chapters/03-x/draft.md',
      'chapters/03-x/notes.md',
      'dist/my-book.md',
      'source/.scratch/batch-1.md',
      'source/query-letters/agent.md',
    ]) {
      expect(isAgentCriticalPath(p, 'my-book'), p).toBe(true);
    }
    for (const p of ['source/ideas.md', 'chapters/03-x/extra.md', 'dist/other.md', 'research/a.md']) {
      expect(isAgentCriticalPath(p, 'my-book'), p).toBe(false);
    }
  });

  it('protect structural, chapter and agent folders', () => {
    for (const p of ['source', 'chapters', 'dist', 'assets', '_archive', 'chapters/02-a', 'source/.scratch']) {
      expect(isProtectedFolder(p), p).toBe(true);
    }
    expect(isProtectedFolder('research')).toBe(false);
  });
});

describe('getFileActionPolicy', () => {
  it('offers everything for ordinary files and folders', () => {
    const full = { canRename: true, canMove: true, canDuplicate: true, canArchive: true, archiveWarning: null };
    expect(getFileActionPolicy('source/ideas.md', false, 'b')).toEqual(full);
    expect(getFileActionPolicy('research', true, 'b')).toEqual(full);
  });

  it('lets agent files be duplicated or archived (with a warning) but not renamed or moved', () => {
    expect(getFileActionPolicy('source/pitch.md', false, 'b')).toEqual({
      canRename: false,
      canMove: false,
      canDuplicate: true,
      canArchive: true,
      archiveWarning: AGENT_FILE_ARCHIVE_WARNING,
    });
  });

  it('offers nothing beyond show/copy path for protected folders, the archive and the root', () => {
    const none = { canRename: false, canMove: false, canDuplicate: false, canArchive: false, archiveWarning: null };
    for (const [p, dir] of [
      ['chapters/02-a', true],
      ['source', true],
      ['_archive/source/a.md', false],
      ['', true],
    ] as const) {
      expect(getFileActionPolicy(p, dir, 'b'), p).toEqual(none);
    }
  });

  it('protects user folders that happen to contain agent folders', () => {
    // e.g. moving "source" is blocked above; a nested holder of .scratch is too
    expect(getFileActionPolicy('source/.scratch', true, 'b').canMove).toBe(false);
  });
});

describe('isValidMoveDestination', () => {
  it('allows ordinary folders and the root, but not chapters/, the archive or agent folders', () => {
    expect(isValidMoveDestination('')).toBe(true);
    expect(isValidMoveDestination('research')).toBe(true);
    expect(isValidMoveDestination('chapters/03-x')).toBe(false);
    expect(isValidMoveDestination('chapters')).toBe(false);
    expect(isValidMoveDestination('_archive/source')).toBe(false);
    expect(isValidMoveDestination('source/query-letters')).toBe(false);
  });
});

describe('validateEntryName', () => {
  it('accepts ordinary names and explains problems in plain words', () => {
    expect(validateEntryName('My notes.md')).toBeNull();
    expect(validateEntryName('')).toMatch(/Type a name/);
    expect(validateEntryName('..')).toMatch(/reserved/);
    expect(validateEntryName('a/b')).toMatch(/can't contain/);
    expect(validateEntryName('what?')).toMatch(/character/);
    expect(validateEntryName('_archive-old')).toMatch(/reserved/);
    expect(validateEntryName('x'.repeat(201))).toMatch(/too long/);
  });
});

describe('chapter tidy-up safe names', () => {
  it('spots names the chapter tidy-up would rename or delete', () => {
    expect(isTidiedChapterFileName('chapters/02-a/draft (copy).md')).toBe(true);
    expect(isTidiedChapterFileName('chapters/02-a/chapter-two.md')).toBe(true);
    expect(isTidiedChapterFileName('chapters/02-a/sub/notes2.md')).toBe(true);
    expect(isTidiedChapterFileName('chapters/02-a/draft-copy.md')).toBe(false);
    expect(isTidiedChapterFileName('chapters/02-a/notes.md')).toBe(false);
    expect(isTidiedChapterFileName('chapters/02-a/ideas.md')).toBe(false);
    expect(isTidiedChapterFileName('chapters/02-a/draft.txt')).toBe(false);
    expect(isTidiedChapterFileName('source/draft (copy).md')).toBe(false);
    expect(isTidiedChapterFileName('_archive/chapters/02-a/draft (2).md')).toBe(false);
  });

  it('builds copy and numbered names that survive the tidy-up', () => {
    expect(variantName('chapters/02-a', 'draft.md', false, { kind: 'copy', n: 1 })).toBe('draft-copy.md');
    expect(variantName('chapters/02-a', 'notes.md', false, { kind: 'copy', n: 3 })).toBe('notes-copy-3.md');
    expect(variantName('chapters/02-a', 'draft.md', false, { kind: 'numbered', n: 2 })).toBe('draft-2.md');
    expect(variantName('chapters/02-a', 'ideas.md', false, { kind: 'copy', n: 1 })).toBe('ideas (copy).md');
    expect(variantName('source', 'pitch.md', false, { kind: 'copy', n: 2 })).toBe('pitch (copy 2).md');
    expect(variantName('source', 'pitch.md', false, { kind: 'numbered', n: 2 })).toBe('pitch (2).md');
    expect(variantName('', 'research', true, { kind: 'copy', n: 1 })).toBe('research (copy)');
  });
});
