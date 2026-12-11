import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DatabaseService } from './DatabaseService';
import { runMigrations } from './migrations';
import { makeConversation, makeDb, makeMessage } from '../../test/db';

let db: DatabaseService;

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  db = makeDb();
});

afterEach(() => {
  db.close();
  vi.restoreAllMocks();
});

function startSession(id: string, conversationId: string): void {
  db.createStreamSession({
    id, conversationId, agentName: 'Verity', model: 'm', bookSlug: 'test-book',
    startedAt: '2026-01-01 00:00:00', endedAt: null, finalStage: 'idle', filesTouched: {}, interrupted: false,
  });
}

describe('chat library', () => {
  it('new conversations start unarchived, unpinned, titled from the first message', () => {
    const c = makeConversation(db, { id: 'c1' });
    expect(c).toMatchObject({ archived: false, pinned: false, titleSource: 'first-message' });
  });

  it('links a chat to the files its turns wrote (absolute paths made book-relative), not to reads', () => {
    makeConversation(db, { id: 'c1', bookSlug: 'test-book' });
    startSession('s1', 'c1');
    db.endStreamSession('s1', 'idle', {
      'chapters/03-y/draft.md': 2,
      '/home/j/.config/Novel Engine/books/test-book/source/story-bible.md': 1,
      '/tmp/outside.md': 1,
    });

    const [entry] = db.listChatEntries('test-book');
    expect(entry.files.map((f) => [f.path, f.source]).sort()).toEqual([
      ['chapters/03-y/draft.md', 'write'],
      ['source/story-bible.md', 'write'],
    ]);
  });

  it('a passage the writer sent links the chat to its chapter', () => {
    makeConversation(db, { id: 'c1' });
    makeMessage(db, 'c1', {
      content: 'look at this',
      attachment: {
        path: 'chapters/02-x/draft.md', chapterTitle: 'Ch 2', startBlock: 1, endBlock: 1, blockCount: 4, selectedText: 't',
        firstParagraph: 2, lastParagraph: 2, paragraphCount: 4, sourceExcerpt: 't',
      },
    });
    expect(db.listChatEntries('test-book')[0].files).toEqual([{ path: 'chapters/02-x/draft.md', source: 'passage' }]);
  });

  it('counts messages, and links follow a chapter folder that is renamed', () => {
    makeConversation(db, { id: 'c1' });
    makeMessage(db, 'c1');
    makeMessage(db, 'c1', { role: 'assistant', content: 'ok' });
    db.linkConversationFiles('c1', ['chapters/03-y/draft.md', 'chapters/03-y/notes.md'], 'write');

    db.renameFileVersionPaths('test-book', 'chapters/03-y', 'chapters/04-y');

    const [entry] = db.listChatEntries('test-book');
    expect(entry.messageCount).toBe(2);
    expect(entry.files.map((f) => f.path).sort()).toEqual(['chapters/04-y/draft.md', 'chapters/04-y/notes.md']);
  });

  it('renames, archives and pins; a rename is the writer\'s title', () => {
    makeConversation(db, { id: 'c1', title: 'first words' });
    const updated = db.updateConversationMeta('c1', { title: '  Dream ending  ', archived: true, pinned: true });
    expect(updated).toMatchObject({ title: 'Dream ending', titleSource: 'user', archived: true, pinned: true });
    const auto = db.updateConversationMeta('c1', { title: 'Auto', titleSource: 'auto' });
    expect(auto?.titleSource).toBe('auto');
  });

  it('book tags: unique per book (case-insensitive), attach several to a chat, delete removes everywhere', () => {
    makeConversation(db, { id: 'c1' });
    const dream = db.createBookTag('test-book', ' Dream  sequences ');
    expect(dream.name).toBe('Dream sequences');
    expect(db.createBookTag('test-book', 'dream SEQUENCES').id).toBe(dream.id);
    const kaori = db.createBookTag('test-book', 'Kaori arc');
    db.createBookTag('other-book', 'Kaori arc');

    db.setConversationTags('c1', [dream.id, kaori.id]);
    expect(db.listChatEntries('test-book')[0].tagIds.sort()).toEqual([dream.id, kaori.id].sort());
    expect(db.listBookTags('test-book').map((t) => t.name)).toEqual(['Dream sequences', 'Kaori arc']);

    db.renameBookTag(kaori.id, 'Kaori');
    db.deleteBookTag(dream.id);
    expect(db.listBookTags('test-book').map((t) => t.name)).toEqual(['Kaori']);
    expect(db.listChatEntries('test-book')[0].tagIds).toEqual([kaori.id]);
    expect(() => db.createBookTag('test-book', '   ')).toThrow();
  });

  it('search finds chats by title or by words anywhere in their messages', () => {
    makeConversation(db, { id: 'c1', title: 'Bath scene' });
    makeConversation(db, { id: 'c2' });
    makeMessage(db, 'c2', { content: 'Move her to the TABLETOP' });
    makeConversation(db, { id: 'c3', bookSlug: 'other-book', title: 'tabletop' });

    expect(db.searchConversations('test-book', 'bath')).toEqual(['c1']);
    expect(db.searchConversations('test-book', 'tabletop')).toEqual(['c2']);
    expect(db.searchConversations('test-book', '  ')).toEqual([]);
    expect(db.searchConversations('test-book', '%')).toEqual([]);
  });

  it('deleting a chat removes its links and tags', () => {
    makeConversation(db, { id: 'c1' });
    db.linkConversationFiles('c1', ['chapters/03-y/draft.md'], 'write');
    db.setConversationTags('c1', [db.createBookTag('test-book', 'x').id]);
    db.deleteConversation('c1');
    expect(db.listChatEntries('test-book')).toEqual([]);
  });
});

describe('migration v8 backfill', () => {
  it('links existing chats to the files their sessions wrote and the passages sent', () => {
    const raw = new Database(':memory:');
    raw.exec(`
      CREATE TABLE conversations (id TEXT PRIMARY KEY, book_slug TEXT NOT NULL, agent_name TEXT NOT NULL, pipeline_phase TEXT,
        purpose TEXT NOT NULL DEFAULT 'pipeline', title TEXT NOT NULL DEFAULT '', created_at TEXT, updated_at TEXT);
      CREATE TABLE messages (id TEXT PRIMARY KEY, conversation_id TEXT, role TEXT, content TEXT, thinking TEXT, model TEXT, attachment TEXT, timestamp TEXT);
      CREATE TABLE stream_sessions (id TEXT PRIMARY KEY, conversation_id TEXT, agent_name TEXT, model TEXT, book_slug TEXT,
        started_at TEXT, ended_at TEXT, final_stage TEXT, files_touched TEXT, interrupted INTEGER);
      CREATE TABLE schema_version (version INTEGER NOT NULL, applied_at TEXT NOT NULL DEFAULT (datetime('now')), description TEXT NOT NULL DEFAULT '');
      INSERT INTO schema_version (version) VALUES (7);
      INSERT INTO conversations (id, book_slug, agent_name) VALUES ('c1', 'bk', 'Verity');
      INSERT INTO stream_sessions VALUES ('s1', 'c1', 'Verity', 'm', 'bk', '2026-01-01', '2026-01-01', 'idle',
        '{"chapters/03-y/draft.md":1,"/x/books/bk/source/story-bible.md":2}', 0);
      INSERT INTO stream_sessions VALUES ('s2', 'gone', 'Verity', 'm', 'bk', '2026-01-01', '2026-01-01', 'idle', '{"a.md":1}', 0);
      INSERT INTO messages VALUES ('m1', 'c1', 'user', 'hi', '', NULL, '{"path":"chapters/02-x/draft.md"}', '2026-01-02');
    `);

    runMigrations(raw);

    const rows = raw.prepare('SELECT conversation_id, file_path, source FROM conversation_files ORDER BY file_path').all();
    expect(rows).toEqual([
      { conversation_id: 'c1', file_path: 'chapters/02-x/draft.md', source: 'passage' },
      { conversation_id: 'c1', file_path: 'chapters/03-y/draft.md', source: 'write' },
      { conversation_id: 'c1', file_path: 'source/story-bible.md', source: 'write' },
    ]);
    const cols = (raw.pragma('table_info(conversations)') as { name: string }[]).map((c) => c.name);
    expect(cols).toEqual(expect.arrayContaining(['archived', 'pinned', 'title_source']));
    raw.close();
  });
});
