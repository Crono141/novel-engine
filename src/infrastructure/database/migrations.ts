import type Database from 'better-sqlite3';
import { bookRelativePath } from '@domain/chatLibrary';

export type Migration = {
  version: number;
  description: string;
  sql: string;
};

/**
 * Forward-only migration list. Each entry runs exactly once.
 *
 * Rules:
 * - Version numbers are sequential integers starting at 0.
 * - Version 0 is the baseline — it records that the existing schema is in place.
 * - Never edit a migration that has already been released. Add a new one.
 * - Each migration's SQL runs inside a transaction.
 */
export const MIGRATIONS: Migration[] = [
  {
    version: 0,
    description: 'Baseline — existing schema (conversations, messages, token_usage, stream_events, stream_sessions)',
    sql: '', // No-op: already applied by schema.ts CREATE TABLE IF NOT EXISTS
  },
  {
    version: 1,
    description: 'Ensure conversations.purpose column exists (migrated from ad hoc ALTER TABLE check)',
    sql: '', // Handled conditionally below — SQLite ALTER TABLE ADD COLUMN doesn't support IF NOT EXISTS
  },
  {
    version: 2,
    description: 'Create file_versions table for content version control',
    sql: `
      CREATE TABLE IF NOT EXISTS file_versions (
        id            INTEGER PRIMARY KEY AUTOINCREMENT,
        book_slug     TEXT NOT NULL,
        file_path     TEXT NOT NULL,
        content       TEXT NOT NULL,
        content_hash  TEXT NOT NULL,
        byte_size     INTEGER NOT NULL,
        source        TEXT NOT NULL CHECK(source IN ('user', 'agent', 'revert')),
        created_at    TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE INDEX IF NOT EXISTS idx_file_versions_lookup
        ON file_versions(book_slug, file_path, id DESC);

      CREATE INDEX IF NOT EXISTS idx_file_versions_hash
        ON file_versions(book_slug, file_path, content_hash);
    `,
  },
  {
    version: 3,
    description: 'Create word_count_snapshots table for writing statistics',
    sql: `
      CREATE TABLE IF NOT EXISTS word_count_snapshots (
        id            INTEGER PRIMARY KEY AUTOINCREMENT,
        book_slug     TEXT NOT NULL,
        word_count    INTEGER NOT NULL,
        chapter_count INTEGER NOT NULL,
        recorded_at   TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE INDEX IF NOT EXISTS idx_word_count_snapshots_book
        ON word_count_snapshots(book_slug, recorded_at);
    `,
  },
  {
    version: 4,
    description: 'Add token_usage.cost_usd: API-rate cost reported by the provider (Claude CLI)',
    sql: '', // Handled conditionally below — only when token_usage exists and lacks the column
  },
  {
    version: 5,
    description: 'Add messages.model: which model wrote each reply',
    sql: '', // Handled conditionally below — only when messages exists and lacks the column
  },
  {
    version: 6,
    description: 'Add messages.attachment: the passage the writer had selected (JSON)',
    sql: '', // Handled conditionally below — only when messages exists and lacks the column
  },
  {
    version: 7,
    description: 'Add conversation_summaries: compacted summaries of long conversations',
    sql: `
      CREATE TABLE IF NOT EXISTS conversation_summaries (
        id                         TEXT PRIMARY KEY,
        conversation_id            TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
        covers_through_message_id  TEXT NOT NULL,
        messages_covered           INTEGER NOT NULL,
        content                    TEXT NOT NULL,
        model                      TEXT NOT NULL DEFAULT '',
        created_at                 TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE INDEX IF NOT EXISTS idx_conversation_summaries_conversation
        ON conversation_summaries(conversation_id, created_at);
    `,
  },
  {
    version: 8,
    description: 'Chat library: conversations.archived/pinned/title_source, book tags, chat tags, files each chat changed',
    sql: `
      CREATE TABLE IF NOT EXISTS book_tags (
        id         TEXT PRIMARY KEY,
        book_slug  TEXT NOT NULL,
        name       TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE UNIQUE INDEX IF NOT EXISTS idx_book_tags_name ON book_tags(book_slug, name COLLATE NOCASE);

      CREATE TABLE IF NOT EXISTS conversation_tags (
        conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
        tag_id          TEXT NOT NULL REFERENCES book_tags(id) ON DELETE CASCADE,
        PRIMARY KEY (conversation_id, tag_id)
      );

      CREATE TABLE IF NOT EXISTS conversation_files (
        conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
        book_slug       TEXT NOT NULL,
        file_path       TEXT NOT NULL,
        source          TEXT NOT NULL CHECK(source IN ('write', 'passage')),
        last_at         TEXT NOT NULL DEFAULT (datetime('now')),
        PRIMARY KEY (conversation_id, file_path, source)
      );
      CREATE INDEX IF NOT EXISTS idx_conversation_files_book ON conversation_files(book_slug, file_path);
    `,
  },
  {
    version: 9,
    description: 'Chat task lists: one list per chat, kept by the app; entries are crossed out, never deleted',
    sql: `
      CREATE TABLE IF NOT EXISTS chat_tasks (
        id              TEXT PRIMARY KEY,
        conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
        position        INTEGER NOT NULL,
        text            TEXT NOT NULL,
        status          TEXT NOT NULL CHECK(status IN ('open', 'in-progress', 'done', 'dropped')),
        created_by      TEXT NOT NULL CHECK(created_by IN ('agent', 'author')),
        note            TEXT,
        evidence        TEXT,
        created_at      TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at      TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE INDEX IF NOT EXISTS idx_chat_tasks_conversation ON chat_tasks(conversation_id, position);
    `,
  },
  {
    version: 10,
    description: 'Chat task lists: finished entries move to "Earlier" when a new list starts (kept, not deleted)',
    sql: `
      ALTER TABLE chat_tasks ADD COLUMN archived INTEGER NOT NULL DEFAULT 0;
    `,
  },
  {
    version: 11,
    description: 'Message transcripts: a local model\'s reply as it happened (tool calls and results), sent back in later turns',
    sql: `
      CREATE TABLE IF NOT EXISTS message_transcripts (
        message_id TEXT PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
        entries    TEXT NOT NULL
      );
    `,
  },
];

/**
 * Version 8 backfill: link existing chats to the files their turns changed
 * (stream_sessions.files_touched) and to the chapters the writer sent
 * passages from (messages.attachment). Reads never count.
 */
function backfillConversationFiles(db: Database.Database): void {
  const tables = new Set((db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map((t) => t.name));
  if (!tables.has('conversations')) return;
  const conversationColumns = db.pragma('table_info(conversations)') as { name: string }[];
  if (!conversationColumns.some((c) => c.name === 'book_slug')) return;
  const insert = db.prepare(`
    INSERT INTO conversation_files (conversation_id, book_slug, file_path, source, last_at)
    SELECT c.id, c.book_slug, @path, @source, @at FROM conversations c WHERE c.id = @conversationId
    ON CONFLICT(conversation_id, file_path, source) DO UPDATE SET last_at = max(last_at, excluded.last_at)
  `);
  if (tables.has('stream_sessions')) {
    const sessions = db.prepare(
      "SELECT conversation_id, book_slug, files_touched, coalesce(ended_at, started_at) AS at FROM stream_sessions WHERE files_touched IS NOT NULL AND files_touched != '{}'",
    ).all() as { conversation_id: string; book_slug: string; files_touched: string; at: string }[];
    for (const s of sessions) {
      let touched: Record<string, unknown>;
      try {
        touched = JSON.parse(s.files_touched) as Record<string, unknown>;
      } catch {
        continue;
      }
      for (const raw of Object.keys(touched)) {
        const path = bookRelativePath(s.book_slug, raw);
        if (path) insert.run({ conversationId: s.conversation_id, path, source: 'write', at: s.at });
      }
    }
  }
  const messageColumns = db.pragma('table_info(messages)') as { name: string }[];
  if (messageColumns.some((c) => c.name === 'attachment')) {
    const rows = db.prepare(
      'SELECT m.conversation_id, c.book_slug, m.attachment, m.timestamp FROM messages m JOIN conversations c ON c.id = m.conversation_id WHERE m.attachment IS NOT NULL',
    ).all() as { conversation_id: string; book_slug: string; attachment: string; timestamp: string }[];
    for (const r of rows) {
      try {
        const raw = (JSON.parse(r.attachment) as { path?: unknown }).path;
        const path = typeof raw === 'string' ? bookRelativePath(r.book_slug, raw) : null;
        if (path) insert.run({ conversationId: r.conversation_id, path, source: 'passage', at: r.timestamp });
      } catch {
        // A malformed attachment links nothing.
      }
    }
  }
}

/**
 * Run all pending migrations. Called after schema.ts creates the base tables.
 *
 * Flow:
 * 1. Ensure schema_version table exists
 * 2. Read the highest applied version (defaults to -1)
 * 3. Apply each pending migration in its own transaction
 * 4. Record the version in schema_version
 */
export function runMigrations(db: Database.Database): void {
  // Ensure the version tracking table exists
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_version (
      version     INTEGER NOT NULL,
      applied_at  TEXT NOT NULL DEFAULT (datetime('now')),
      description TEXT NOT NULL DEFAULT ''
    );
  `);

  // Read the current schema version
  const row = db.prepare('SELECT MAX(version) AS max_version FROM schema_version').get() as
    | { max_version: number | null }
    | undefined;
  const currentVersion = row?.max_version ?? -1;

  // Apply pending migrations
  const pending = MIGRATIONS.filter((m) => m.version > currentVersion);
  if (pending.length === 0) return;

  const insertVersion = db.prepare(
    'INSERT INTO schema_version (version, description) VALUES (?, ?)',
  );

  for (const migration of pending) {
    const run = db.transaction(() => {
      // Version 1: conditional ALTER TABLE (SQLite doesn't support ADD COLUMN IF NOT EXISTS)
      if (migration.version === 1) {
        const columns = db.pragma('table_info(conversations)') as { name: string }[];
        if (!columns.some((c) => c.name === 'purpose')) {
          db.exec(`ALTER TABLE conversations ADD COLUMN purpose TEXT NOT NULL DEFAULT 'pipeline'`);
        }
      } else if (migration.version === 6) {
        const columns = db.pragma('table_info(messages)') as { name: string }[];
        if (columns.length > 0 && !columns.some((c) => c.name === 'attachment')) {
          db.exec('ALTER TABLE messages ADD COLUMN attachment TEXT');
        }
      } else if (migration.version === 5) {
        const columns = db.pragma('table_info(messages)') as { name: string }[];
        if (columns.length > 0 && !columns.some((c) => c.name === 'model')) {
          db.exec('ALTER TABLE messages ADD COLUMN model TEXT');
        }
      } else if (migration.version === 4) {
        const columns = db.pragma('table_info(token_usage)') as { name: string }[];
        if (columns.length > 0 && !columns.some((c) => c.name === 'cost_usd')) {
          db.exec('ALTER TABLE token_usage ADD COLUMN cost_usd REAL');
        }
      } else if (migration.version === 8) {
        db.exec(migration.sql);
        const columns = db.pragma('table_info(conversations)') as { name: string }[];
        if (columns.length > 0) {
          const has = (name: string): boolean => columns.some((c) => c.name === name);
          if (!has('archived')) db.exec('ALTER TABLE conversations ADD COLUMN archived INTEGER NOT NULL DEFAULT 0');
          if (!has('pinned')) db.exec('ALTER TABLE conversations ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0');
          if (!has('title_source')) db.exec("ALTER TABLE conversations ADD COLUMN title_source TEXT NOT NULL DEFAULT 'first-message'");
        }
        backfillConversationFiles(db);
      } else if (migration.sql.trim()) {
        db.exec(migration.sql);
      }

      insertVersion.run(migration.version, migration.description);
    });

    run();
    console.log(`[migrations] Applied v${migration.version}: ${migration.description}`);
  }
}
