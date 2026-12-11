import { describe, expect, it } from 'vitest';
import type { Conversation } from './types';
import {
  EMPTY_CHAT_FILTERS,
  bookRelativePath,
  chatFileTags,
  cleanTitle,
  dropdownSections,
  fileTag,
  filterChats,
  titleRequest,
  type ChatListEntry,
} from './chatLibrary';

function conv(id: string, updatedAt: string, extra: Partial<Conversation> = {}): Conversation {
  return {
    id,
    bookSlug: 'book',
    agentName: 'Verity',
    pipelinePhase: 'first-draft',
    purpose: 'pipeline',
    title: `Chat ${id}`,
    createdAt: updatedAt,
    updatedAt,
    ...extra,
  };
}

function entry(id: string, updatedAt: string, files: string[] = [], extra: Partial<Conversation> = {}, tagIds: string[] = []): ChatListEntry {
  return { conversation: conv(id, updatedAt, extra), messageCount: 2, files: files.map((path) => ({ path, source: 'write' as const })), tagIds };
}

describe('bookRelativePath', () => {
  it('keeps book-relative paths and strips the book folder from absolute ones', () => {
    expect(bookRelativePath('book', 'chapters/03-x/draft.md')).toBe('chapters/03-x/draft.md');
    expect(bookRelativePath('book', '/home/j/.config/Novel Engine/books/book/source/story-bible.md')).toBe('source/story-bible.md');
    expect(bookRelativePath('book', 'C:\\Users\\j\\books\\book\\chapters\\01-a\\draft.md')).toBe('chapters/01-a/draft.md');
    expect(bookRelativePath('book', './source/pitch.md')).toBe('source/pitch.md');
  });

  it('rejects paths outside the book', () => {
    expect(bookRelativePath('book', '/tmp/elsewhere.md')).toBeNull();
    expect(bookRelativePath('book', '/home/j/books/other-book/a.md')).toBeNull();
    expect(bookRelativePath('book', '../escape.md')).toBeNull();
  });
});

describe('fileTag / chatFileTags', () => {
  it('labels chapters by number and front/back matter by title', () => {
    expect(fileTag('chapters/03-saturation/draft.md')).toMatchObject({ kind: 'chapter', key: 'chapters/03-saturation', label: 'Ch 3' });
    expect(fileTag('chapters/00-1-dedication/draft.md')).toMatchObject({ kind: 'chapter', label: 'Dedication' });
    expect(fileTag('chapters/z1-afterword/notes.md')).toMatchObject({ kind: 'chapter', key: 'chapters/z1-afterword', label: 'Afterword' });
  });

  it('labels other files by name, and skips archived items and app files', () => {
    expect(fileTag('source/story-bible.md')).toMatchObject({ kind: 'file', label: 'Story bible' });
    expect(fileTag('source/motif-ledger.json')).toMatchObject({ kind: 'file', label: 'Motif ledger' });
    expect(fileTag('_archive/chapters/02-a/draft.md')).toBeNull();
    expect(fileTag('about.json')).toBeNull();
  });

  it('lists each chapter once, in book order, before other files', () => {
    const e = entry('a', '2026-01-01', ['source/story-bible.md', 'chapters/10-x/draft.md', 'chapters/03-y/draft.md', 'chapters/03-y/notes.md']);
    expect(chatFileTags(e).map((t) => t.label)).toEqual(['Ch 3', 'Ch 10', 'Story bible']);
  });
});

describe('filterChats', () => {
  const entries = [
    entry('old', '2026-01-01', ['chapters/03-y/draft.md']),
    entry('new', '2026-01-05', ['chapters/03-y/draft.md', 'chapters/04-z/draft.md'], {}, ['t1']),
    entry('mid', '2026-01-03', ['source/story-bible.md'], { agentName: 'Ghostlight', pipelinePhase: 'first-read' }),
    entry('arch', '2026-01-06', ['chapters/03-y/draft.md'], { archived: true }),
    entry('pin', '2026-01-02', [], { pinned: true }),
  ];
  const ids = (list: ChatListEntry[]): string[] => list.map((e) => e.conversation.id);

  it('newest first, pinned on top, archived hidden', () => {
    expect(ids(filterChats(entries, EMPTY_CHAT_FILTERS, null))).toEqual(['pin', 'new', 'mid', 'old']);
  });

  it('shows archived when asked', () => {
    expect(ids(filterChats(entries, { ...EMPTY_CHAT_FILTERS, showArchived: true }, null))).toContain('arch');
  });

  it('filters by chapter (any file in it), several chapters at once, tags, agent and phase', () => {
    expect(ids(filterChats(entries, { ...EMPTY_CHAT_FILTERS, fileKeys: ['chapters/03-y'] }, null))).toEqual(['new', 'old']);
    expect(ids(filterChats(entries, { ...EMPTY_CHAT_FILTERS, fileKeys: ['chapters/03-y', 'chapters/04-z'] }, null))).toEqual(['new']);
    expect(ids(filterChats(entries, { ...EMPTY_CHAT_FILTERS, fileKeys: ['source/story-bible.md'] }, null))).toEqual(['mid']);
    expect(ids(filterChats(entries, { ...EMPTY_CHAT_FILTERS, tagIds: ['t1'] }, null))).toEqual(['new']);
    expect(ids(filterChats(entries, { ...EMPTY_CHAT_FILTERS, agent: 'Ghostlight' }, null))).toEqual(['mid']);
    expect(ids(filterChats(entries, { ...EMPTY_CHAT_FILTERS, phase: 'first-draft' }, null))).toEqual(['pin', 'new', 'old']);
  });

  it('a search keeps only the matched chats; sorts by title or oldest', () => {
    expect(ids(filterChats(entries, { ...EMPTY_CHAT_FILTERS, query: 'bath' }, new Set(['old'])))).toEqual(['old']);
    expect(ids(filterChats(entries, { ...EMPTY_CHAT_FILTERS, sort: 'oldest' }, null))).toEqual(['pin', 'old', 'mid', 'new']);
    expect(ids(filterChats(entries, { ...EMPTY_CHAT_FILTERS, sort: 'title' }, null))).toEqual(['pin', 'mid', 'new', 'old']);
  });
});

describe('dropdownSections', () => {
  it('3 most recent, then up to 5 for the open chapter (duplicates allowed), archived left out', () => {
    const entries = [
      entry('a', '2026-01-09', ['chapters/03-y/draft.md']),
      entry('b', '2026-01-08'),
      entry('c', '2026-01-07', ['chapters/03-y/draft.md']),
      entry('d', '2026-01-06', ['chapters/03-y/draft.md']),
      entry('e', '2026-01-05', ['chapters/03-y/draft.md']),
      entry('f', '2026-01-04', ['chapters/03-y/draft.md']),
      entry('g', '2026-01-03', ['chapters/03-y/draft.md']),
      entry('x', '2026-01-10', ['chapters/03-y/draft.md'], { archived: true }),
    ];
    const { recent, chapter } = dropdownSections(entries, 'chapters/03-y');
    expect(recent.map((e) => e.conversation.id)).toEqual(['a', 'b', 'c']);
    expect(chapter.map((e) => e.conversation.id)).toEqual(['a', 'c', 'd', 'e', 'f']);
    expect(dropdownSections(entries, null).chapter).toEqual([]);
  });
});

describe('titles', () => {
  it('cleans a model answer to one short line', () => {
    expect(cleanTitle('Title: "Rewrite chapter 1 opening."')).toBe('Rewrite chapter 1 opening');
    expect(cleanTitle('\n\n**Dream sequence ending, ch 3**\nExtra words')).toBe('Dream sequence ending, ch 3');
    expect(cleanTitle('<think>hmm</think>Kaori moves to the tabletop')).toBe('Kaori moves to the tabletop');
    expect(cleanTitle('   ')).toBeNull();
    const long = cleanTitle('A very long title that goes on and on about many different things in the chapter');
    expect(long!.length).toBeLessThanOrEqual(61);
    expect(long!.endsWith('…')).toBe(true);
  });

  it('builds a small request from the opening exchange', () => {
    const req = titleRequest('x'.repeat(5000), 'Sure.');
    expect(req.length).toBeLessThan(1600 + 100);
    expect(req).toContain('Assistant:\nSure.');
  });
});
