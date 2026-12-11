/**
 * Chat library: finding, grouping and managing a book's conversations.
 *
 * A chat is linked to the book files it changed (its Write/Edit calls) and to
 * the chapters the writer sent passages from — never to files it only read.
 * Those links become tags like "Ch 3" or "Story bible"; the writer's own tags
 * (a per-book list) sit beside them. Pure rules, shared by main and renderer.
 */

import type { AgentName, Conversation, PipelinePhaseId } from './types';
import { normalizeBookPath } from './bookPaths';
import { humanizeSlug, parseChapterFolder } from './chapterLayout';

/** How a chat is linked to a file: it wrote/edited it, or the writer sent a passage from it. */
export type ChatFileSource = 'write' | 'passage';

export type ChatFileLink = { path: string; source: ChatFileSource };

/** A tag from the book's own list. */
export type BookTag = { id: string; bookSlug: string; name: string };

/** One row of the chat library. */
export type ChatListEntry = {
  conversation: Conversation;
  messageCount: number;
  files: ChatFileLink[];
  tagIds: string[];
};

/** What the writer can change about a chat. */
export type ChatMetaPatch = {
  title?: string;
  archived?: boolean;
  pinned?: boolean;
};

// ── Paths → tags ────────────────────────────────────────────────────────────

/**
 * A touched path as the book-relative path the library stores, or null when
 * it isn't a file inside this book. Agent tools sometimes report absolute
 * paths (`/…/books/<slug>/chapters/…`) or Windows separators.
 */
export function bookRelativePath(bookSlug: string, raw: string): string | null {
  const unix = raw.replace(/\\/g, '/');
  const marker = `/books/${bookSlug}/`;
  const at = unix.lastIndexOf(marker);
  const rel = at >= 0 ? unix.slice(at + marker.length) : unix;
  if (/^(\/|[a-z]:\/)/i.test(rel)) return null; // absolute, outside the book
  const n = normalizeBookPath(rel);
  if (!n || n.startsWith('../') || n.includes('/../')) return null;
  return n;
}

/** What a linked file shows as: a chapter (by folder) or another file. */
export type ChatFileTag =
  | { kind: 'chapter'; key: string; label: string; order: number }
  | { kind: 'file'; key: string; label: string; order: number };

/** "chapters/03-saturation" → "Ch 3"; front/back matter by title. */
export function chapterTagLabel(folder: string): string {
  const parsed = parseChapterFolder(folder);
  if (!parsed) return humanizeSlug(folder);
  if (parsed.section === 'body') return `Ch ${parsed.number}`;
  return humanizeSlug(parsed.titleSlug);
}

/** Sort key keeping front matter, then chapters, then back matter, then files. */
function chapterOrder(folder: string): number {
  const parsed = parseChapterFolder(folder);
  if (!parsed) return 5_000;
  if (parsed.section === 'front') return parsed.number;
  if (parsed.section === 'body') return 1_000 + parsed.number;
  return 3_000 + parsed.number;
}

/**
 * The tag a linked file shows as, or null for files that don't get one
 * (archived items, app state files).
 */
export function fileTag(path: string): ChatFileTag | null {
  const p = normalizeBookPath(path);
  if (p.startsWith('_archive/') || p === '_archive') return null;
  const chapter = /^chapters\/([^/]+)(?:\/|$)/.exec(p);
  if (chapter) {
    const key = `chapters/${chapter[1]}`;
    return { kind: 'chapter', key, label: chapterTagLabel(chapter[1]), order: chapterOrder(chapter[1]) };
  }
  const name = p.split('/').pop() ?? p;
  if (name.startsWith('.') || /\.(json)$/i.test(name) && p.split('/').length === 1) return null; // about.json & co.
  const base = name.replace(/\.[^.]+$/, '');
  const label = humanizeSlug(base.replace(/_/g, '-'));
  return { kind: 'file', key: p, label: label.charAt(0) + label.slice(1).toLowerCase(), order: 10_000 };
}

/** A chat's distinct file tags, chapters first (in book order), then other files. */
export function chatFileTags(entry: Pick<ChatListEntry, 'files'>): ChatFileTag[] {
  const byKey = new Map<string, ChatFileTag>();
  for (const f of entry.files) {
    const tag = fileTag(f.path);
    if (tag && !byKey.has(tag.key)) byKey.set(tag.key, tag);
  }
  return [...byKey.values()].sort((a, b) => a.order - b.order || a.label.localeCompare(b.label));
}

/** True when the chat changed, or the writer sent a passage from, this chapter folder. */
export function chatTouchesChapter(entry: Pick<ChatListEntry, 'files'>, chapterKey: string): boolean {
  return entry.files.some((f) => {
    const p = normalizeBookPath(f.path);
    return p === chapterKey || p.startsWith(`${chapterKey}/`);
  });
}

// ── Filtering and sorting ───────────────────────────────────────────────────

export type ChatSort = 'recent' | 'oldest' | 'title';

export type ChatFilters = {
  /** Words to find in titles or messages; matched ids come from the search. */
  query: string;
  /** Chapter folder keys (`chapters/03-x`) or other file paths: a chat must touch every one. */
  fileKeys: string[];
  agent: AgentName | null;
  phase: PipelinePhaseId | null;
  tagIds: string[];
  showArchived: boolean;
  sort: ChatSort;
};

export const EMPTY_CHAT_FILTERS: ChatFilters = {
  query: '',
  fileKeys: [],
  agent: null,
  phase: null,
  tagIds: [],
  showArchived: false,
  sort: 'recent',
};

function touchesKey(entry: ChatListEntry, key: string): boolean {
  return key.startsWith('chapters/') && !key.endsWith('.md')
    ? chatTouchesChapter(entry, key)
    : entry.files.some((f) => normalizeBookPath(f.path) === key);
}

/**
 * The chats to list, pinned first. `matchedIds` is the result of searching
 * titles and messages for `filters.query` (ignored when the query is empty).
 */
export function filterChats(entries: ChatListEntry[], filters: ChatFilters, matchedIds: ReadonlySet<string> | null): ChatListEntry[] {
  const query = filters.query.trim();
  const kept = entries.filter((e) => {
    const c = e.conversation;
    if (!filters.showArchived && c.archived) return false;
    if (filters.agent && c.agentName !== filters.agent) return false;
    if (filters.phase && c.pipelinePhase !== filters.phase) return false;
    if (filters.tagIds.some((t) => !e.tagIds.includes(t))) return false;
    if (filters.fileKeys.some((k) => !touchesKey(e, k))) return false;
    if (query && matchedIds && !matchedIds.has(c.id)) return false;
    return true;
  });
  const by = (a: ChatListEntry, b: ChatListEntry): number => {
    if (filters.sort === 'title') return displayTitle(a.conversation).localeCompare(displayTitle(b.conversation));
    if (filters.sort === 'oldest') return a.conversation.updatedAt.localeCompare(b.conversation.updatedAt);
    return b.conversation.updatedAt.localeCompare(a.conversation.updatedAt);
  };
  return [...kept].sort((a, b) => Number(Boolean(b.conversation.pinned)) - Number(Boolean(a.conversation.pinned)) || by(a, b));
}

/** The title shown for a chat. */
export function displayTitle(conversation: Pick<Conversation, 'title' | 'purpose'>): string {
  if (conversation.title) return conversation.title;
  return conversation.purpose === 'story-planning' ? 'New planning session' : 'Untitled';
}

// ── The conversation dropdown ───────────────────────────────────────────────

export const DROPDOWN_RECENT = 3;
export const DROPDOWN_CHAPTER = 5;

/**
 * The dropdown's two lists: the most recent chats, then the most recent ones
 * linked to the chapter open in the workspace (a chat may appear in both).
 * Archived chats are left out; `entries` is the list to choose from (e.g. the
 * phase's conversations).
 */
export function dropdownSections(
  entries: ChatListEntry[],
  chapterKey: string | null,
): { recent: ChatListEntry[]; chapter: ChatListEntry[] } {
  const live = entries
    .filter((e) => !e.conversation.archived)
    .sort((a, b) => b.conversation.updatedAt.localeCompare(a.conversation.updatedAt));
  return {
    recent: live.slice(0, DROPDOWN_RECENT),
    chapter: chapterKey ? live.filter((e) => chatTouchesChapter(e, chapterKey)).slice(0, DROPDOWN_CHAPTER) : [],
  };
}

// ── Automatic short titles ──────────────────────────────────────────────────

/** System prompt for naming a chat from its opening exchange. */
export const TITLE_SYSTEM_PROMPT =
  'You name conversations between a novelist and their writing assistant. ' +
  'Reply with a short title for the conversation — 3 to 7 words, no quotes, no punctuation at the end, ' +
  'nothing else. Name the task or topic (e.g. "Rewrite chapter 1 opening", "Dream sequence ending, ch 3"). ' +
  'Do not use any tools.';

/** The opening exchange to name, trimmed to keep the request small. */
export function titleRequest(firstUserMessage: string, firstReply: string): string {
  const clip = (s: string, n: number): string => (s.length > n ? `${s.slice(0, n)}…` : s);
  return `Writer:\n${clip(firstUserMessage.trim(), 1500)}\n\nAssistant:\n${clip(firstReply.trim(), 1500)}\n\nTitle:`;
}

export const TITLE_MAX_CHARS = 60;

/** A model's answer as a clean one-line title, or null when unusable. */
export function cleanTitle(raw: string): string | null {
  const line = raw
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .split('\n')
    .map((l) => l.trim())
    .find((l) => l.length > 0);
  if (!line) return null;
  let title = line
    .replace(/^(title|conversation title)\s*:\s*/i, '')
    .replace(/^[#*_`>\s-]+|[*_`]+$/g, '')
    .replace(/^["'“”‘’]+|["'“”‘’]+$/g, '')
    .replace(/[.。!]+$/, '')
    .trim();
  if (!title) return null;
  if (title.length > TITLE_MAX_CHARS) {
    const cut = title.slice(0, TITLE_MAX_CHARS);
    const space = cut.lastIndexOf(' ');
    title = `${(space > 30 ? cut.slice(0, space) : cut).trim()}…`;
  }
  return title;
}
