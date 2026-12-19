import type { MessageAttachment } from '@domain/selectedPassage';
import type { ConversationSummary } from '@domain/compaction';
import { bookRelativePath, type BookTag, type ChatFileLink, type ChatFileSource, type ChatListEntry, type ChatMetaPatch } from '@domain/chatLibrary';
import Database from 'better-sqlite3';
import { nanoid } from 'nanoid';
import type { IDatabaseService } from '@domain/interfaces';
import type {
  Conversation,
  ConversationPurpose,
  ConversationTitleSource,
  AgentName,
  FileTouchMap,
  FileVersion,
  FileVersionSource,
  FileVersionSummary,
  PipelinePhaseId,
  PersistedStreamEvent,
  ProgressStage,
  Message,
  MessageRole,
  StreamSessionRecord,
  UsageRecord,
  UsageSummary,
  UsageCostRow,
  UsageTimePoint,
  WordCountSnapshot,
} from '@domain/types';
import { initializeSchema } from './schema';
import type { ChatTask, ChatTaskEdit } from '@domain/chatTasks';
import { parseTranscript, type TranscriptEntry } from '@domain/transcript';

/** Prefix for version rows set aside because another file moved onto their path. */
const SUPERSEDED_PREFIX = '~superseded-';

export class DatabaseService implements IDatabaseService {
  private db: Database.Database;

  // Prepared statements — initialized once in the constructor
  private stmtInsertConversation: Database.Statement;
  private stmtGetConversation: Database.Statement;
  private stmtListConversations: Database.Statement;
  private stmtDeleteConversation: Database.Statement;
  private stmtInsertMessage: Database.Statement;
  private stmtGetMessages: Database.Statement;
  private stmtUpdateConversationTimestamp: Database.Statement;
  private stmtUpdateConversationTitle: Database.Statement;
  private stmtCountMessages: Database.Statement;
  private stmtInsertUsage: Database.Statement;
  private stmtGetUsageSummaryAll: Database.Statement;
  private stmtGetUsageSummaryByBook: Database.Statement;
  private stmtGetUsageByConversation: Database.Statement;

  // Stream events
  private stmtInsertStreamEvent: Database.Statement;
  private stmtGetStreamEvents: Database.Statement;
  private stmtDeleteStreamEvents: Database.Statement;

  // Stream sessions
  private stmtInsertStreamSession: Database.Statement;
  private stmtEndStreamSession: Database.Statement;
  private stmtGetActiveStreamSessions: Database.Statement;
  private stmtMarkSessionInterrupted: Database.Statement;

  // File versions
  private stmtInsertFileVersion: Database.Statement;
  private stmtGetFileVersion: Database.Statement;
  private stmtGetLatestFileVersion: Database.Statement;
  private stmtGetLatestFileVersionBySource: Database.Statement;
  private stmtListFileVersions: Database.Statement;
  private stmtCountFileVersions: Database.Statement;
  private stmtGetVersionedFilePaths: Database.Statement;

  // Dashboard & Statistics
  private stmtGetLastConversation: Database.Statement;
  private stmtGetUsageOverTimeAll: Database.Statement;
  private stmtGetUsageOverTimeByBook: Database.Statement;
  private stmtGetUsageByAgentAll: Database.Statement;
  private stmtGetUsageByAgentByBook: Database.Statement;
  private stmtGetUsageByPhaseAll: Database.Statement;
  private stmtGetUsageCostAll: Database.Statement;
  private stmtGetUsageCostByBook: Database.Statement;
  private stmtGetUsageByPhaseByBook: Database.Statement;
  private stmtRecordWordCountSnapshot: Database.Statement;
  private stmtGetWordCountHistoryAll: Database.Statement;
  private stmtGetWordCountHistoryByBook: Database.Statement;

  constructor(dbPath: string) {
    this.db = new Database(dbPath);
    initializeSchema(this.db);

    this.stmtInsertConversation = this.db.prepare(`
      INSERT INTO conversations (id, book_slug, agent_name, pipeline_phase, purpose, title, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'))
    `);

    this.stmtGetConversation = this.db.prepare(`
      SELECT id, book_slug, agent_name, pipeline_phase, purpose, title, created_at, updated_at, archived, pinned, title_source
      FROM conversations WHERE id = ?
    `);

    this.stmtListConversations = this.db.prepare(`
      SELECT id, book_slug, agent_name, pipeline_phase, purpose, title, created_at, updated_at, archived, pinned, title_source
      FROM conversations WHERE book_slug = ? ORDER BY updated_at DESC
    `);

    this.stmtDeleteConversation = this.db.prepare(`
      DELETE FROM conversations WHERE id = ?
    `);

    this.stmtInsertMessage = this.db.prepare(`
      INSERT INTO messages (id, conversation_id, role, content, thinking, model, attachment, timestamp)
      VALUES (?, ?, ?, ?, ?, ?, ?, datetime('now'))
    `);

    this.stmtGetMessages = this.db.prepare(`
      SELECT id, conversation_id, role, content, thinking, model, attachment, timestamp
      FROM messages WHERE conversation_id = ? ORDER BY timestamp ASC, rowid ASC
    `);

    this.stmtUpdateConversationTimestamp = this.db.prepare(`
      UPDATE conversations SET updated_at = datetime('now') WHERE id = ?
    `);

    this.stmtUpdateConversationTitle = this.db.prepare(`
      UPDATE conversations SET title = ?, updated_at = datetime('now') WHERE id = ?
    `);

    this.stmtCountMessages = this.db.prepare(`
      SELECT COUNT(*) AS count FROM messages WHERE conversation_id = ? AND role = 'user'
    `);

    this.stmtInsertUsage = this.db.prepare(`
      INSERT INTO token_usage (conversation_id, input_tokens, output_tokens, thinking_tokens, model, cost_usd, timestamp)
      VALUES (?, ?, ?, ?, ?, ?, datetime('now'))
    `);

    // Cost per (agent, phase, model): the provider-reported cost where there is
    // one, plus the tokens of calls without one so they can be priced per model.
    const usageCostColumns = `
        c.agent_name                          AS agent_name,
        COALESCE(c.pipeline_phase, 'adhoc')   AS phase,
        tu.model                              AS model,
        COALESCE(SUM(tu.cost_usd), 0)         AS reported_cost_usd,
        COALESCE(SUM(CASE WHEN tu.cost_usd IS NULL THEN tu.input_tokens END), 0)    AS unpriced_input_tokens,
        COALESCE(SUM(CASE WHEN tu.cost_usd IS NULL THEN tu.output_tokens END), 0)   AS unpriced_output_tokens,
        COALESCE(SUM(CASE WHEN tu.cost_usd IS NULL THEN tu.thinking_tokens END), 0) AS unpriced_thinking_tokens`;
    this.stmtGetUsageCostAll = this.db.prepare(`
      SELECT ${usageCostColumns}
      FROM token_usage tu
      JOIN conversations c ON c.id = tu.conversation_id
      GROUP BY c.agent_name, COALESCE(c.pipeline_phase, 'adhoc'), tu.model
    `);
    this.stmtGetUsageCostByBook = this.db.prepare(`
      SELECT ${usageCostColumns}
      FROM token_usage tu
      JOIN conversations c ON c.id = tu.conversation_id
      WHERE c.book_slug = ?
      GROUP BY c.agent_name, COALESCE(c.pipeline_phase, 'adhoc'), tu.model
    `);

    this.stmtGetUsageSummaryAll = this.db.prepare(`
      SELECT
        COALESCE(SUM(input_tokens), 0)    AS total_input_tokens,
        COALESCE(SUM(output_tokens), 0)   AS total_output_tokens,
        COALESCE(SUM(thinking_tokens), 0) AS total_thinking_tokens,
        COUNT(DISTINCT conversation_id)    AS conversation_count
      FROM token_usage
    `);

    this.stmtGetUsageSummaryByBook = this.db.prepare(`
      SELECT
        COALESCE(SUM(tu.input_tokens), 0)    AS total_input_tokens,
        COALESCE(SUM(tu.output_tokens), 0)   AS total_output_tokens,
        COALESCE(SUM(tu.thinking_tokens), 0) AS total_thinking_tokens,
        COUNT(DISTINCT tu.conversation_id)    AS conversation_count
      FROM token_usage tu
      JOIN conversations c ON c.id = tu.conversation_id
      WHERE c.book_slug = ?
    `);

    this.stmtGetUsageByConversation = this.db.prepare(`
      SELECT conversation_id, input_tokens, output_tokens, thinking_tokens, model, timestamp
      FROM token_usage WHERE conversation_id = ? ORDER BY timestamp ASC
    `);

    // Stream events
    this.stmtInsertStreamEvent = this.db.prepare(`
      INSERT INTO stream_events (session_id, conversation_id, sequence_number, event_type, payload, timestamp)
      VALUES (?, ?, ?, ?, ?, ?)
    `);

    this.stmtGetStreamEvents = this.db.prepare(`
      SELECT id, session_id, conversation_id, sequence_number, event_type, payload, timestamp
      FROM stream_events WHERE session_id = ? ORDER BY sequence_number ASC
    `);

    this.stmtDeleteStreamEvents = this.db.prepare(`
      DELETE FROM stream_events WHERE session_id = ?
    `);

    // Stream sessions
    this.stmtInsertStreamSession = this.db.prepare(`
      INSERT INTO stream_sessions (id, conversation_id, agent_name, model, book_slug, started_at, ended_at, final_stage, files_touched, interrupted)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    this.stmtEndStreamSession = this.db.prepare(`
      UPDATE stream_sessions SET ended_at = datetime('now'), final_stage = ?, files_touched = ? WHERE id = ?
    `);

    this.stmtGetActiveStreamSessions = this.db.prepare(`
      SELECT id, conversation_id, agent_name, model, book_slug, started_at, ended_at, final_stage, files_touched, interrupted
      FROM stream_sessions WHERE ended_at IS NULL
    `);

    this.stmtMarkSessionInterrupted = this.db.prepare(`
      UPDATE stream_sessions SET interrupted = 1, final_stage = ?, ended_at = datetime('now') WHERE id = ?
    `);

    // File versions
    this.stmtInsertFileVersion = this.db.prepare(`
      INSERT INTO file_versions (book_slug, file_path, content, content_hash, byte_size, source, created_at)
      VALUES (?, ?, ?, ?, ?, ?, datetime('now'))
    `);

    this.stmtGetFileVersion = this.db.prepare(`
      SELECT id, book_slug, file_path, content, content_hash, byte_size, source, created_at
      FROM file_versions WHERE id = ?
    `);

    this.stmtGetLatestFileVersion = this.db.prepare(`
      SELECT id, book_slug, file_path, content_hash, byte_size, source, created_at
      FROM file_versions
      WHERE book_slug = ? AND file_path = ?
      ORDER BY id DESC LIMIT 1
    `);

    this.stmtGetLatestFileVersionBySource = this.db.prepare(`
      SELECT id, book_slug, file_path, content, content_hash, byte_size, source, created_at
      FROM file_versions
      WHERE book_slug = ? AND file_path = ? AND source = ?
      ORDER BY id DESC LIMIT 1
    `);

    this.stmtListFileVersions = this.db.prepare(`
      SELECT id, book_slug, file_path, content_hash, byte_size, source, created_at
      FROM file_versions
      WHERE book_slug = ? AND file_path = ?
      ORDER BY id DESC
      LIMIT ? OFFSET ?
    `);

    this.stmtCountFileVersions = this.db.prepare(`
      SELECT COUNT(*) AS count FROM file_versions
      WHERE book_slug = ? AND file_path = ?
    `);

    this.stmtGetVersionedFilePaths = this.db.prepare(`
      SELECT DISTINCT file_path FROM file_versions
      WHERE book_slug = ?
      ORDER BY file_path
    `);

    // Dashboard & Statistics
    this.stmtGetLastConversation = this.db.prepare(`
      SELECT c.agent_name, c.title, c.updated_at
      FROM conversations c
      WHERE c.book_slug = ?
      ORDER BY c.updated_at DESC
      LIMIT 1
    `);

    this.stmtGetUsageOverTimeAll = this.db.prepare(`
      SELECT
        date(tu.timestamp) AS date,
        COALESCE(SUM(tu.input_tokens), 0)    AS input_tokens,
        COALESCE(SUM(tu.output_tokens), 0)   AS output_tokens,
        COALESCE(SUM(tu.thinking_tokens), 0) AS thinking_tokens
      FROM token_usage tu
      GROUP BY date(tu.timestamp)
      ORDER BY date ASC
    `);

    this.stmtGetUsageOverTimeByBook = this.db.prepare(`
      SELECT
        date(tu.timestamp) AS date,
        COALESCE(SUM(tu.input_tokens), 0)    AS input_tokens,
        COALESCE(SUM(tu.output_tokens), 0)   AS output_tokens,
        COALESCE(SUM(tu.thinking_tokens), 0) AS thinking_tokens
      FROM token_usage tu
      JOIN conversations c ON c.id = tu.conversation_id
      WHERE c.book_slug = ?
      GROUP BY date(tu.timestamp)
      ORDER BY date ASC
    `);

    this.stmtGetUsageByAgentAll = this.db.prepare(`
      SELECT
        c.agent_name,
        COALESCE(SUM(tu.input_tokens), 0)    AS input_tokens,
        COALESCE(SUM(tu.output_tokens), 0)   AS output_tokens,
        COALESCE(SUM(tu.thinking_tokens), 0) AS thinking_tokens,
        COUNT(DISTINCT c.id)                  AS conversation_count
      FROM token_usage tu
      JOIN conversations c ON c.id = tu.conversation_id
      GROUP BY c.agent_name
      ORDER BY SUM(tu.input_tokens + tu.output_tokens + tu.thinking_tokens) DESC
    `);

    this.stmtGetUsageByAgentByBook = this.db.prepare(`
      SELECT
        c.agent_name,
        COALESCE(SUM(tu.input_tokens), 0)    AS input_tokens,
        COALESCE(SUM(tu.output_tokens), 0)   AS output_tokens,
        COALESCE(SUM(tu.thinking_tokens), 0) AS thinking_tokens,
        COUNT(DISTINCT c.id)                  AS conversation_count
      FROM token_usage tu
      JOIN conversations c ON c.id = tu.conversation_id
      WHERE c.book_slug = ?
      GROUP BY c.agent_name
      ORDER BY SUM(tu.input_tokens + tu.output_tokens + tu.thinking_tokens) DESC
    `);

    this.stmtGetUsageByPhaseAll = this.db.prepare(`
      SELECT
        COALESCE(c.pipeline_phase, 'adhoc') AS phase,
        COALESCE(SUM(tu.input_tokens), 0)    AS input_tokens,
        COALESCE(SUM(tu.output_tokens), 0)   AS output_tokens,
        COALESCE(SUM(tu.thinking_tokens), 0) AS thinking_tokens,
        COUNT(DISTINCT c.id)                  AS conversation_count
      FROM token_usage tu
      JOIN conversations c ON c.id = tu.conversation_id
      GROUP BY COALESCE(c.pipeline_phase, 'adhoc')
      ORDER BY SUM(tu.input_tokens + tu.output_tokens + tu.thinking_tokens) DESC
    `);

    this.stmtGetUsageByPhaseByBook = this.db.prepare(`
      SELECT
        COALESCE(c.pipeline_phase, 'adhoc') AS phase,
        COALESCE(SUM(tu.input_tokens), 0)    AS input_tokens,
        COALESCE(SUM(tu.output_tokens), 0)   AS output_tokens,
        COALESCE(SUM(tu.thinking_tokens), 0) AS thinking_tokens,
        COUNT(DISTINCT c.id)                  AS conversation_count
      FROM token_usage tu
      JOIN conversations c ON c.id = tu.conversation_id
      WHERE c.book_slug = ?
      GROUP BY COALESCE(c.pipeline_phase, 'adhoc')
      ORDER BY SUM(tu.input_tokens + tu.output_tokens + tu.thinking_tokens) DESC
    `);

    this.stmtRecordWordCountSnapshot = this.db.prepare(`
      INSERT INTO word_count_snapshots (book_slug, word_count, chapter_count, recorded_at)
      VALUES (?, ?, ?, datetime('now'))
    `);

    this.stmtGetWordCountHistoryAll = this.db.prepare(`
      SELECT book_slug, word_count, chapter_count, recorded_at
      FROM word_count_snapshots
      ORDER BY recorded_at ASC
      LIMIT ?
    `);

    this.stmtGetWordCountHistoryByBook = this.db.prepare(`
      SELECT book_slug, word_count, chapter_count, recorded_at
      FROM word_count_snapshots
      WHERE book_slug = ?
      ORDER BY recorded_at ASC
      LIMIT ?
    `);
  }

  // === Conversations ===

  createConversation(conv: Omit<Conversation, 'createdAt' | 'updatedAt'>): Conversation {
    this.stmtInsertConversation.run(
      conv.id,
      conv.bookSlug,
      conv.agentName,
      conv.pipelinePhase,
      conv.purpose,
      conv.title,
    );

    const row = this.stmtGetConversation.get(conv.id) as ConversationRow;
    return mapConversationRow(row);
  }

  getConversation(id: string): Conversation | null {
    const row = this.stmtGetConversation.get(id) as ConversationRow | undefined;
    return row ? mapConversationRow(row) : null;
  }

  listConversations(bookSlug: string): Conversation[] {
    const rows = this.stmtListConversations.all(bookSlug) as ConversationRow[];
    return rows.map(mapConversationRow);
  }

  deleteConversation(id: string): void {
    this.stmtDeleteConversation.run(id);
  }

  // === Chat library ===

  /** Link a chat to book files (paths may be absolute or use backslashes; outside the book is ignored). */
  linkConversationFiles(conversationId: string, paths: string[], source: ChatFileSource): void {
    const conv = this.stmtGetConversation.get(conversationId) as ConversationRow | undefined;
    if (!conv) return;
    const insert = this.db.prepare(`
      INSERT INTO conversation_files (conversation_id, book_slug, file_path, source, last_at)
      VALUES (?, ?, ?, ?, datetime('now'))
      ON CONFLICT(conversation_id, file_path, source) DO UPDATE SET last_at = excluded.last_at
    `);
    for (const raw of paths) {
      const path = bookRelativePath(conv.book_slug, raw);
      if (path) insert.run(conversationId, conv.book_slug, path, source);
    }
  }

  /** A file or folder moved: chat links to it (or inside it) follow. */
  private moveConversationFilePaths(bookSlug: string, oldPath: string, newPath: string): void {
    if (!oldPath || oldPath === newPath) return;
    // Rows that would collide with one already at the destination are merged into it.
    this.db.prepare(`
      UPDATE OR REPLACE conversation_files
      SET file_path = CASE WHEN file_path = @old THEN @new ELSE @new || substr(file_path, length(@old) + 1) END
      WHERE book_slug = @slug AND (file_path = @old OR substr(file_path, 1, length(@old) + 1) = @old || '/')
    `).run({ slug: bookSlug, old: oldPath, new: newPath });
  }

  /** Every chat of a book with its message count, linked files and tags. */
  listChatEntries(bookSlug: string): ChatListEntry[] {
    const conversations = this.listConversations(bookSlug);
    const counts = new Map(
      (this.db.prepare(`
        SELECT m.conversation_id AS id, COUNT(*) AS n FROM messages m
        JOIN conversations c ON c.id = m.conversation_id WHERE c.book_slug = ? GROUP BY m.conversation_id
      `).all(bookSlug) as { id: string; n: number }[]).map((r) => [r.id, r.n]),
    );
    const files = new Map<string, ChatFileLink[]>();
    for (const r of this.db.prepare('SELECT conversation_id, file_path, source FROM conversation_files WHERE book_slug = ? ORDER BY last_at DESC').all(bookSlug) as { conversation_id: string; file_path: string; source: ChatFileSource }[]) {
      const list = files.get(r.conversation_id) ?? [];
      list.push({ path: r.file_path, source: r.source });
      files.set(r.conversation_id, list);
    }
    const tags = new Map<string, string[]>();
    for (const r of this.db.prepare(`
      SELECT ct.conversation_id, ct.tag_id FROM conversation_tags ct JOIN book_tags t ON t.id = ct.tag_id WHERE t.book_slug = ? ORDER BY t.name COLLATE NOCASE
    `).all(bookSlug) as { conversation_id: string; tag_id: string }[]) {
      const list = tags.get(r.conversation_id) ?? [];
      list.push(r.tag_id);
      tags.set(r.conversation_id, list);
    }
    return conversations.map((conversation) => ({
      conversation,
      messageCount: counts.get(conversation.id) ?? 0,
      files: files.get(conversation.id) ?? [],
      tagIds: tags.get(conversation.id) ?? [],
    }));
  }

  /** Ids of the book's chats whose title or any message contains `query` (case-insensitive). */
  searchConversations(bookSlug: string, query: string): string[] {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    const rows = this.db.prepare(`
      SELECT c.id FROM conversations c WHERE c.book_slug = @slug AND (
        instr(lower(c.title), @q) > 0
        OR EXISTS (SELECT 1 FROM messages m WHERE m.conversation_id = c.id AND instr(lower(m.content), @q) > 0)
      )
    `).all({ slug: bookSlug, q }) as { id: string }[];
    return rows.map((r) => r.id);
  }

  /** Rename, archive or pin a chat. A rename by the writer is never replaced by an automatic title. */
  updateConversationMeta(id: string, patch: ChatMetaPatch & { titleSource?: ConversationTitleSource }): Conversation | null {
    const sets: string[] = [];
    const values: Record<string, unknown> = { id };
    if (patch.title !== undefined) {
      sets.push('title = @title', 'title_source = @titleSource');
      values.title = patch.title.trim().slice(0, 200);
      values.titleSource = patch.titleSource ?? 'user';
    }
    if (patch.archived !== undefined) {
      sets.push('archived = @archived');
      values.archived = patch.archived ? 1 : 0;
    }
    if (patch.pinned !== undefined) {
      sets.push('pinned = @pinned');
      values.pinned = patch.pinned ? 1 : 0;
    }
    if (sets.length > 0) this.db.prepare(`UPDATE conversations SET ${sets.join(', ')} WHERE id = @id`).run(values);
    return this.getConversation(id);
  }

  listBookTags(bookSlug: string): BookTag[] {
    return (this.db.prepare('SELECT id, book_slug, name FROM book_tags WHERE book_slug = ? ORDER BY name COLLATE NOCASE').all(bookSlug) as { id: string; book_slug: string; name: string }[])
      .map((r) => ({ id: r.id, bookSlug: r.book_slug, name: r.name }));
  }

  /** Add a tag to the book's list (or return the existing one with that name). */
  createBookTag(bookSlug: string, name: string): BookTag {
    const clean = name.trim().replace(/\s+/g, ' ').slice(0, 40);
    if (!clean) throw new Error('A tag needs a name.');
    const existing = this.db.prepare('SELECT id, book_slug, name FROM book_tags WHERE book_slug = ? AND name = ? COLLATE NOCASE').get(bookSlug, clean) as { id: string; book_slug: string; name: string } | undefined;
    if (existing) return { id: existing.id, bookSlug: existing.book_slug, name: existing.name };
    const id = nanoid();
    this.db.prepare('INSERT INTO book_tags (id, book_slug, name) VALUES (?, ?, ?)').run(id, bookSlug, clean);
    return { id, bookSlug, name: clean };
  }

  renameBookTag(tagId: string, name: string): void {
    const clean = name.trim().replace(/\s+/g, ' ').slice(0, 40);
    if (!clean) throw new Error('A tag needs a name.');
    this.db.prepare('UPDATE book_tags SET name = ? WHERE id = ?').run(clean, tagId);
  }

  /** Remove a tag from the book's list (and from every chat). */
  deleteBookTag(tagId: string): void {
    this.db.prepare('DELETE FROM book_tags WHERE id = ?').run(tagId);
  }

  /** The tags on a chat, replaced as a whole. */
  setConversationTags(conversationId: string, tagIds: string[]): void {
    const run = this.db.transaction(() => {
      this.db.prepare('DELETE FROM conversation_tags WHERE conversation_id = ?').run(conversationId);
      const insert = this.db.prepare('INSERT OR IGNORE INTO conversation_tags (conversation_id, tag_id) VALUES (?, ?)');
      for (const tagId of new Set(tagIds)) insert.run(conversationId, tagId);
    });
    run();
  }

  // === Messages ===

  saveMessage(msg: Omit<Message, 'id' | 'timestamp'>): Message {
    const id = nanoid();

    this.stmtInsertMessage.run(
      id,
      msg.conversationId,
      msg.role,
      msg.content,
      msg.thinking,
      msg.model ?? null,
      msg.attachment ? JSON.stringify(msg.attachment) : null,
    );

    // A local model's reply as it happened, for later turns.
    if (msg.transcript?.length) {
      this.db.prepare('INSERT INTO message_transcripts (message_id, entries) VALUES (?, ?)').run(id, JSON.stringify(msg.transcript));
    }

    // Update parent conversation's updated_at
    this.stmtUpdateConversationTimestamp.run(msg.conversationId);

    // A passage the writer sent links the chat to its chapter (chat library).
    if (msg.attachment?.path) this.linkConversationFiles(msg.conversationId, [msg.attachment.path], 'passage');

    // If this is the first user message, set the conversation title
    if (msg.role === 'user') {
      const countRow = this.stmtCountMessages.get(msg.conversationId) as { count: number };
      if (countRow.count === 1) {
        const title = msg.content.slice(0, 80);
        this.stmtUpdateConversationTitle.run(title, msg.conversationId);
      }
    }

    const row = this.db.prepare(
      'SELECT id, conversation_id, role, content, thinking, model, attachment, timestamp FROM messages WHERE id = ?',
    ).get(id) as MessageRow;

    return mapMessageRow(row);
  }

  getMessages(conversationId: string): Message[] {
    const rows = this.stmtGetMessages.all(conversationId) as MessageRow[];
    return rows.map(mapMessageRow);
  }

  getTranscripts(conversationId: string): Map<string, TranscriptEntry[]> {
    const rows = this.db.prepare(
      'SELECT t.message_id, t.entries FROM message_transcripts t JOIN messages m ON m.id = t.message_id WHERE m.conversation_id = ?',
    ).all(conversationId) as { message_id: string; entries: string }[];
    const out = new Map<string, TranscriptEntry[]>();
    for (const row of rows) {
      const entries = parseTranscript(row.entries);
      if (entries) out.set(row.message_id, entries);
    }
    return out;
  }

  // === Conversation summaries (compaction) ===

  saveConversationSummary(summary: Omit<ConversationSummary, 'id' | 'createdAt'>): ConversationSummary {
    const id = nanoid();
    this.db
      .prepare(
        `INSERT INTO conversation_summaries (id, conversation_id, covers_through_message_id, messages_covered, content, model, created_at)
         VALUES (?, ?, ?, ?, ?, ?, strftime('%Y-%m-%d %H:%M:%f', 'now'))`,
      )
      .run(id, summary.conversationId, summary.coversThroughMessageId, summary.messagesCovered, summary.content, summary.model);
    return this.getConversationSummary(summary.conversationId) as ConversationSummary;
  }

  getConversationSummary(conversationId: string): ConversationSummary | null {
    const row = this.db
      .prepare(
        `SELECT id, conversation_id, covers_through_message_id, messages_covered, content, model, created_at
         FROM conversation_summaries WHERE conversation_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1`,
      )
      .get(conversationId) as
      | { id: string; conversation_id: string; covers_through_message_id: string; messages_covered: number; content: string; model: string; created_at: string }
      | undefined;
    if (!row) return null;
    return {
      id: row.id,
      conversationId: row.conversation_id,
      coversThroughMessageId: row.covers_through_message_id,
      messagesCovered: row.messages_covered,
      content: row.content,
      model: row.model,
      createdAt: row.created_at,
    };
  }

  // === Chat task lists ===

  getChatTasks(conversationId: string): ChatTask[] {
    const rows = this.db
      .prepare(
        `SELECT id, conversation_id, position, text, status, created_by, note, evidence, archived, created_at, updated_at
         FROM chat_tasks WHERE conversation_id = ? ORDER BY position, rowid`,
      )
      .all(conversationId) as ChatTaskRow[];
    return rows.map(toChatTask);
  }

  addChatTasks(conversationId: string, texts: string[], createdBy: ChatTask['createdBy']): ChatTask[] {
    const cleaned = texts.map((t) => t.trim()).filter(Boolean);
    if (cleaned.length === 0) return [];
    const last = this.db.prepare('SELECT MAX(position) AS p FROM chat_tasks WHERE conversation_id = ?').get(conversationId) as { p: number | null };
    let position = (last.p ?? 0) + 1;
    const insert = this.db.prepare(
      `INSERT INTO chat_tasks (id, conversation_id, position, text, status, created_by) VALUES (?, ?, ?, ?, 'open', ?)`,
    );
    const ids: string[] = [];
    this.db.transaction(() => {
      for (const text of cleaned) {
        const id = nanoid();
        insert.run(id, conversationId, position++, text, createdBy);
        ids.push(id);
      }
    })();
    const added = new Set(ids);
    return this.getChatTasks(conversationId).filter((t) => added.has(t.id));
  }

  updateChatTask(id: string, change: ChatTaskEdit & { evidence?: string[] }): ChatTask | null {
    const sets: string[] = [];
    const values: unknown[] = [];
    if (change.text !== undefined && change.text.trim()) { sets.push('text = ?'); values.push(change.text.trim()); }
    if (change.status !== undefined) { sets.push('status = ?'); values.push(change.status); }
    if (change.note !== undefined) { sets.push('note = ?'); values.push(change.note); }
    if (change.evidence !== undefined) { sets.push('evidence = ?'); values.push(JSON.stringify(change.evidence)); }
    if (sets.length > 0) {
      this.db.prepare(`UPDATE chat_tasks SET ${sets.join(', ')}, updated_at = datetime('now') WHERE id = ?`).run(...values, id);
    }
    const row = this.db
      .prepare(
        `SELECT id, conversation_id, position, text, status, created_by, note, evidence, archived, created_at, updated_at FROM chat_tasks WHERE id = ?`,
      )
      .get(id) as ChatTaskRow | undefined;
    return row ? toChatTask(row) : null;
  }

  archiveFinishedChatTasks(conversationId: string): number {
    return this.db
      .prepare(
        `UPDATE chat_tasks SET archived = 1, updated_at = datetime('now')
         WHERE conversation_id = ? AND archived = 0 AND status IN ('done', 'dropped')`,
      )
      .run(conversationId).changes;
  }

  moveChatTasksToEnd(conversationId: string, ids: string[]): void {
    if (ids.length === 0) return;
    const last = this.db.prepare('SELECT MAX(position) AS p FROM chat_tasks WHERE conversation_id = ?').get(conversationId) as { p: number | null };
    let position = (last.p ?? 0) + 1;
    const move = this.db.prepare('UPDATE chat_tasks SET position = ? WHERE id = ? AND conversation_id = ?');
    this.db.transaction(() => {
      for (const id of ids) move.run(position++, id, conversationId);
    })();
  }

  // === Usage ===

  recordUsage(record: Omit<UsageRecord, 'timestamp'>): void {
    this.stmtInsertUsage.run(
      record.conversationId,
      record.inputTokens,
      record.outputTokens,
      record.thinkingTokens,
      record.model,
      record.costUsd ?? null,
    );
  }

  getUsageCostBreakdown(bookSlug?: string): UsageCostRow[] {
    const rows = bookSlug
      ? (this.stmtGetUsageCostByBook.all(bookSlug) as UsageCostDbRow[])
      : (this.stmtGetUsageCostAll.all() as UsageCostDbRow[]);
    return rows.map((r) => ({
      agentName: r.agent_name,
      phase: r.phase,
      model: r.model,
      reportedCostUsd: r.reported_cost_usd,
      unpricedInputTokens: r.unpriced_input_tokens,
      unpricedOutputTokens: r.unpriced_output_tokens,
      unpricedThinkingTokens: r.unpriced_thinking_tokens,
    }));
  }

  getUsageSummary(bookSlug?: string): UsageSummary {
    const row = bookSlug
      ? (this.stmtGetUsageSummaryByBook.get(bookSlug) as UsageSummaryRow)
      : (this.stmtGetUsageSummaryAll.get() as UsageSummaryRow);

    return {
      totalInputTokens: row.total_input_tokens,
      totalOutputTokens: row.total_output_tokens,
      totalThinkingTokens: row.total_thinking_tokens,
      conversationCount: row.conversation_count,
    };
  }

  getUsageByConversation(conversationId: string): UsageRecord[] {
    const rows = this.stmtGetUsageByConversation.all(conversationId) as UsageRow[];
    return rows.map(mapUsageRow);
  }

  // === Book slug migration ===

  updateBookSlug(oldSlug: string, newSlug: string): void {
    this.db.prepare('UPDATE conversations SET book_slug = ? WHERE book_slug = ?').run(newSlug, oldSlug);
  }

  // === Stream Events ===

  persistStreamEvent(event: Omit<PersistedStreamEvent, 'id'>): void {
    this.stmtInsertStreamEvent.run(
      event.sessionId,
      event.conversationId,
      event.sequenceNumber,
      event.eventType,
      event.payload,
      event.timestamp,
    );
  }

  persistStreamEventBatch(events: Omit<PersistedStreamEvent, 'id'>[]): void {
    if (events.length === 0) return;
    const insertMany = this.db.transaction((rows: Omit<PersistedStreamEvent, 'id'>[]) => {
      for (const row of rows) {
        this.stmtInsertStreamEvent.run(
          row.sessionId,
          row.conversationId,
          row.sequenceNumber,
          row.eventType,
          row.payload,
          row.timestamp,
        );
      }
    });
    insertMany(events);
  }

  getStreamEvents(sessionId: string): PersistedStreamEvent[] {
    const rows = this.stmtGetStreamEvents.all(sessionId) as StreamEventRow[];
    return rows.map(mapStreamEventRow);
  }

  deleteStreamEvents(sessionId: string): void {
    this.stmtDeleteStreamEvents.run(sessionId);
  }

  pruneStreamEvents(olderThanDays: number): void {
    this.db.prepare(
      `DELETE FROM stream_events WHERE timestamp < datetime('now', '-' || ? || ' days')`,
    ).run(olderThanDays);
  }

  // === Stream Sessions ===

  createStreamSession(session: StreamSessionRecord): void {
    this.stmtInsertStreamSession.run(
      session.id,
      session.conversationId,
      session.agentName,
      session.model,
      session.bookSlug,
      session.startedAt,
      session.endedAt,
      session.finalStage,
      JSON.stringify(session.filesTouched),
      session.interrupted ? 1 : 0,
    );
  }

  endStreamSession(sessionId: string, finalStage: ProgressStage, filesTouched: FileTouchMap): void {
    this.stmtEndStreamSession.run(finalStage, JSON.stringify(filesTouched), sessionId);
    // The files this turn wrote or edited link its chat to them (chat library).
    const paths = Object.keys(filesTouched);
    if (paths.length > 0) {
      const session = this.db.prepare('SELECT conversation_id FROM stream_sessions WHERE id = ?').get(sessionId) as { conversation_id: string } | undefined;
      if (session) this.linkConversationFiles(session.conversation_id, paths, 'write');
    }
  }

  getActiveStreamSessions(): StreamSessionRecord[] {
    const rows = this.stmtGetActiveStreamSessions.all() as StreamSessionRow[];
    return rows.map(mapStreamSessionRow);
  }

  markSessionInterrupted(sessionId: string, lastStage: ProgressStage): void {
    this.stmtMarkSessionInterrupted.run(lastStage, sessionId);
  }

  // === File Versions ===

  insertFileVersion(params: {
    bookSlug: string;
    filePath: string;
    content: string;
    contentHash: string;
    byteSize: number;
    source: FileVersionSource;
  }): FileVersion {
    const info = this.stmtInsertFileVersion.run(
      params.bookSlug, params.filePath, params.content,
      params.contentHash, params.byteSize, params.source,
    );
    const id = Number(info.lastInsertRowid);
    const row = this.stmtGetFileVersion.get(id) as Record<string, unknown>;
    return this.mapFileVersion(row);
  }

  getFileVersion(id: number): FileVersion | null {
    const row = this.stmtGetFileVersion.get(id) as Record<string, unknown> | undefined;
    return row ? this.mapFileVersion(row) : null;
  }

  getLatestFileVersion(bookSlug: string, filePath: string): FileVersionSummary | null {
    const row = this.stmtGetLatestFileVersion.get(bookSlug, filePath) as Record<string, unknown> | undefined;
    return row ? this.mapFileVersionSummary(row) : null;
  }

  getLatestFileVersionBySource(
    bookSlug: string,
    filePath: string,
    source: FileVersionSource,
  ): FileVersion | null {
    const row = this.stmtGetLatestFileVersionBySource.get(bookSlug, filePath, source) as
      | Record<string, unknown>
      | undefined;
    return row ? this.mapFileVersion(row) : null;
  }

  listFileVersions(bookSlug: string, filePath: string, limit: number, offset: number): FileVersionSummary[] {
    const rows = this.stmtListFileVersions.all(bookSlug, filePath, limit, offset) as Record<string, unknown>[];
    return rows.map((r) => this.mapFileVersionSummary(r));
  }

  countFileVersions(bookSlug: string, filePath: string): number {
    const row = this.stmtCountFileVersions.get(bookSlug, filePath) as { count: number };
    return row.count;
  }

  deleteFileVersionsBeyondLimit(bookSlug: string, filePath: string, keepCount: number): number {
    // The latest 'agent' snapshot is pinned: it is the baseline that user edits
    // are diffed against, so it must survive pruning even beyond the keep limit.
    const stmt = this.db.prepare(`
      DELETE FROM file_versions
      WHERE book_slug = ? AND file_path = ?
        AND id NOT IN (
          SELECT id FROM file_versions
          WHERE book_slug = ? AND file_path = ?
          ORDER BY id DESC LIMIT ?
        )
        AND id != COALESCE((
          SELECT id FROM file_versions
          WHERE book_slug = ? AND file_path = ? AND source = 'agent'
          ORDER BY id DESC LIMIT 1
        ), -1)
    `);
    const info = stmt.run(bookSlug, filePath, bookSlug, filePath, keepCount, bookSlug, filePath);
    return info.changes;
  }

  getVersionedFilePaths(bookSlug: string): string[] {
    const rows = this.stmtGetVersionedFilePaths.all(bookSlug) as { file_path: string }[];
    return rows.map((r) => r.file_path);
  }

  renameFileVersionPaths(bookSlug: string, oldPath: string, newPath: string, separator = '/'): number {
    if (!oldPath || oldPath === newPath) return 0;
    // Exact match moves to newPath; `oldPath/…` keeps its tail under newPath.
    // substr() comparisons avoid LIKE wildcards in user-chosen names (`_`, `%`).
    const move = this.db.prepare(`
      UPDATE file_versions
      SET file_path = CASE
        WHEN file_path = @old THEN @new
        ELSE @new || substr(file_path, length(@old) + 1)
      END
      WHERE book_slug = @slug
        AND (file_path = @old OR substr(file_path, 1, length(@old) + 1) = @old || @sep)
    `);
    const run = this.db.transaction((): number => {
      // Rows already stored at the destination belong to a file that no longer
      // exists there (deleted or renamed outside the app). Set them aside so
      // they don't merge into the history of the file moving in.
      if (!(newPath.startsWith(oldPath + separator) || oldPath.startsWith(newPath + separator))) {
        move.run({ slug: bookSlug, old: newPath, new: `${SUPERSEDED_PREFIX}${Date.now()}${separator}${newPath}`, sep: separator });
      }
      const moved = move.run({ slug: bookSlug, old: oldPath, new: newPath, sep: separator }).changes;
      // Chat-library links follow the file too (stored book-relative with '/').
      if (separator === '/') this.moveConversationFilePaths(bookSlug, oldPath, newPath);
      return moved;
    });
    return run();
  }

  deleteFileVersionsUnder(bookSlug: string, filePath: string, separator = '/'): number {
    if (!filePath) return 0;
    const info = this.db
      .prepare(`
        DELETE FROM file_versions
        WHERE book_slug = @slug
          AND (file_path = @path OR substr(file_path, 1, length(@path) + 1) = @path || @sep)
      `)
      .run({ slug: bookSlug, path: filePath, sep: separator });
    return info.changes;
  }

  private mapFileVersion(row: Record<string, unknown>): FileVersion {
    return {
      id: row.id as number,
      bookSlug: row.book_slug as string,
      filePath: row.file_path as string,
      content: row.content as string,
      contentHash: row.content_hash as string,
      byteSize: row.byte_size as number,
      source: row.source as FileVersionSource,
      createdAt: row.created_at as string,
    };
  }

  private mapFileVersionSummary(row: Record<string, unknown>): FileVersionSummary {
    return {
      id: row.id as number,
      bookSlug: row.book_slug as string,
      filePath: row.file_path as string,
      contentHash: row.content_hash as string,
      byteSize: row.byte_size as number,
      source: row.source as FileVersionSource,
      createdAt: row.created_at as string,
    };
  }

  // === Dashboard & Statistics Queries ===

  getLastConversation(bookSlug: string): { agentName: string; title: string; updatedAt: string } | null {
    const row = this.stmtGetLastConversation.get(bookSlug) as
      | { agent_name: string; title: string; updated_at: string }
      | undefined;
    if (!row) return null;
    return {
      agentName: row.agent_name,
      title: row.title,
      updatedAt: row.updated_at,
    };
  }

  getUsageOverTime(bookSlug?: string): UsageTimePoint[] {
    const rows = bookSlug
      ? (this.stmtGetUsageOverTimeByBook.all(bookSlug) as UsageOverTimeRow[])
      : (this.stmtGetUsageOverTimeAll.all() as UsageOverTimeRow[]);
    return rows.map((r) => ({
      date: r.date,
      inputTokens: r.input_tokens,
      outputTokens: r.output_tokens,
      thinkingTokens: r.thinking_tokens,
    }));
  }

  getUsageByAgent(bookSlug?: string): { agentName: string; inputTokens: number; outputTokens: number; thinkingTokens: number; conversationCount: number }[] {
    const rows = bookSlug
      ? (this.stmtGetUsageByAgentByBook.all(bookSlug) as UsageByAgentRow[])
      : (this.stmtGetUsageByAgentAll.all() as UsageByAgentRow[]);
    return rows.map((r) => ({
      agentName: r.agent_name,
      inputTokens: r.input_tokens,
      outputTokens: r.output_tokens,
      thinkingTokens: r.thinking_tokens,
      conversationCount: r.conversation_count,
    }));
  }

  getUsageByPhase(bookSlug?: string): { phase: string; inputTokens: number; outputTokens: number; thinkingTokens: number; conversationCount: number }[] {
    const rows = bookSlug
      ? (this.stmtGetUsageByPhaseByBook.all(bookSlug) as UsageByPhaseRow[])
      : (this.stmtGetUsageByPhaseAll.all() as UsageByPhaseRow[]);
    return rows.map((r) => ({
      phase: r.phase,
      inputTokens: r.input_tokens,
      outputTokens: r.output_tokens,
      thinkingTokens: r.thinking_tokens,
      conversationCount: r.conversation_count,
    }));
  }

  recordWordCountSnapshot(bookSlug: string, wordCount: number, chapterCount: number): void {
    this.stmtRecordWordCountSnapshot.run(bookSlug, wordCount, chapterCount);
  }

  getWordCountHistory(bookSlug?: string, limit?: number): WordCountSnapshot[] {
    const maxRows = limit ?? 1000;
    const rows = bookSlug
      ? (this.stmtGetWordCountHistoryByBook.all(bookSlug, maxRows) as WordCountSnapshotRow[])
      : (this.stmtGetWordCountHistoryAll.all(maxRows) as WordCountSnapshotRow[]);
    return rows.map((r) => ({
      bookSlug: r.book_slug,
      wordCount: r.word_count,
      chapterCount: r.chapter_count,
      recordedAt: r.recorded_at,
    }));
  }

  // === Lifecycle ===

  close(): void {
    this.db.close();
  }
}

// === Row types (snake_case from SQLite) ===

type ConversationRow = {
  id: string;
  book_slug: string;
  agent_name: string;
  pipeline_phase: string | null;
  purpose: string;
  title: string;
  created_at: string;
  updated_at: string;
  archived?: number;
  pinned?: number;
  title_source?: string;
};

type MessageRow = {
  id: string;
  conversation_id: string;
  role: string;
  content: string;
  thinking: string;
  model: string | null;
  attachment: string | null;
  timestamp: string;
};

type UsageCostDbRow = {
  agent_name: string;
  phase: string;
  model: string;
  reported_cost_usd: number;
  unpriced_input_tokens: number;
  unpriced_output_tokens: number;
  unpriced_thinking_tokens: number;
};

type UsageSummaryRow = {
  total_input_tokens: number;
  total_output_tokens: number;
  total_thinking_tokens: number;
  conversation_count: number;
};

type UsageRow = {
  conversation_id: string;
  input_tokens: number;
  output_tokens: number;
  thinking_tokens: number;
  model: string;
  timestamp: string;
};

type StreamEventRow = {
  id: number;
  session_id: string;
  conversation_id: string;
  sequence_number: number;
  event_type: string;
  payload: string;
  timestamp: string;
};

type UsageOverTimeRow = {
  date: string;
  input_tokens: number;
  output_tokens: number;
  thinking_tokens: number;
};

type UsageByAgentRow = {
  agent_name: string;
  input_tokens: number;
  output_tokens: number;
  thinking_tokens: number;
  conversation_count: number;
};

type UsageByPhaseRow = {
  phase: string;
  input_tokens: number;
  output_tokens: number;
  thinking_tokens: number;
  conversation_count: number;
};

type WordCountSnapshotRow = {
  book_slug: string;
  word_count: number;
  chapter_count: number;
  recorded_at: string;
};

type StreamSessionRow = {
  id: string;
  conversation_id: string;
  agent_name: string;
  model: string;
  book_slug: string;
  started_at: string;
  ended_at: string | null;
  final_stage: string;
  files_touched: string;
  interrupted: number;
};

// === Row mappers (snake_case → camelCase) ===

function mapConversationRow(row: ConversationRow): Conversation {
  return {
    id: row.id,
    bookSlug: row.book_slug,
    agentName: row.agent_name as AgentName,
    pipelinePhase: row.pipeline_phase as PipelinePhaseId | null,
    purpose: row.purpose as ConversationPurpose,
    title: row.title,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    archived: Boolean(row.archived),
    pinned: Boolean(row.pinned),
    titleSource: (row.title_source ?? 'first-message') as ConversationTitleSource,
  };
}

function mapMessageRow(row: MessageRow): Message {
  return {
    id: row.id,
    conversationId: row.conversation_id,
    role: row.role as MessageRole,
    content: row.content,
    thinking: row.thinking,
    timestamp: row.timestamp,
    ...(row.model ? { model: row.model } : {}),
    ...(row.attachment ? { attachment: parseAttachment(row.attachment) } : {}),
  };
}

function parseAttachment(json: string): MessageAttachment | null {
  try {
    return JSON.parse(json) as MessageAttachment;
  } catch {
    return null;
  }
}

function mapUsageRow(row: UsageRow): UsageRecord {
  return {
    conversationId: row.conversation_id,
    inputTokens: row.input_tokens,
    outputTokens: row.output_tokens,
    thinkingTokens: row.thinking_tokens,
    model: row.model,
    timestamp: row.timestamp,
  };
}

function mapStreamEventRow(row: StreamEventRow): PersistedStreamEvent {
  return {
    id: row.id,
    sessionId: row.session_id,
    conversationId: row.conversation_id,
    sequenceNumber: row.sequence_number,
    eventType: row.event_type,
    payload: row.payload,
    timestamp: row.timestamp,
  };
}

function mapStreamSessionRow(row: StreamSessionRow): StreamSessionRecord {
  let filesTouched: FileTouchMap = {};
  try {
    filesTouched = JSON.parse(row.files_touched) as FileTouchMap;
  } catch {
    // Defensive — corrupted JSON defaults to empty map
  }

  return {
    id: row.id,
    conversationId: row.conversation_id,
    agentName: row.agent_name as AgentName,
    model: row.model,
    bookSlug: row.book_slug,
    startedAt: row.started_at,
    endedAt: row.ended_at,
    finalStage: row.final_stage as ProgressStage,
    filesTouched,
    interrupted: row.interrupted === 1,
  };
}

type ChatTaskRow = {
  id: string;
  conversation_id: string;
  position: number;
  text: string;
  status: ChatTask['status'];
  created_by: ChatTask['createdBy'];
  note: string | null;
  evidence: string | null;
  archived: number;
  created_at: string;
  updated_at: string;
};

function toChatTask(row: ChatTaskRow): ChatTask {
  let evidence: string[] = [];
  try {
    const parsed: unknown = row.evidence ? JSON.parse(row.evidence) : [];
    if (Array.isArray(parsed)) evidence = parsed.filter((e): e is string => typeof e === 'string');
  } catch {
    // Unreadable evidence counts as none.
  }
  return {
    id: row.id,
    conversationId: row.conversation_id,
    position: row.position,
    text: row.text,
    status: row.status,
    createdBy: row.created_by,
    note: row.note,
    evidence,
    archived: row.archived === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}
