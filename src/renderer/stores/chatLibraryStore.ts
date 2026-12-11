import { create } from 'zustand';
import type { Conversation } from '@domain/types';
import { EMPTY_CHAT_FILTERS, type BookTag, type ChatFilters, type ChatListEntry, type ChatMetaPatch } from '@domain/chatLibrary';
import { useBookStore } from './bookStore';
import { useChatStore } from './chatStore';
import { useWorkspaceStore, openConversationInWorkspace } from './workspaceStore';
import { openStoryPlanningSession } from '../actions/agentActions';

type ChatLibraryState = {
  bookSlug: string | null;
  entries: ChatListEntry[];
  tags: BookTag[];
  /** The Chats tab's filters (kept here so the Chapter tab can open it filtered). */
  filters: ChatFilters;
  /** Ids matching `filters.query` in titles or messages (null while there's no query). */
  matchedIds: Set<string> | null;

  load: (bookSlug: string | null) => Promise<void>;
  refresh: () => Promise<void>;
  setFilters: (patch: Partial<ChatFilters>) => void;
  update: (conversationId: string, patch: ChatMetaPatch) => Promise<void>;
  remove: (conversationId: string) => Promise<void>;
  setTags: (conversationId: string, tagIds: string[]) => Promise<void>;
  createTag: (name: string) => Promise<BookTag | null>;
  renameTag: (tagId: string, name: string) => Promise<void>;
  deleteTag: (tagId: string) => Promise<void>;
};

let searchSeq = 0;

export const useChatLibraryStore = create<ChatLibraryState>((set, get) => ({
  bookSlug: null,
  entries: [],
  tags: [],
  filters: EMPTY_CHAT_FILTERS,
  matchedIds: null,

  load: async (bookSlug) => {
    if (bookSlug !== get().bookSlug) set({ bookSlug, entries: [], tags: [], filters: EMPTY_CHAT_FILTERS, matchedIds: null });
    if (!bookSlug) return;
    try {
      const [entries, tags] = await Promise.all([
        window.novelEngine.chats.list(bookSlug),
        window.novelEngine.chats.listTags(bookSlug),
      ]);
      if (get().bookSlug === bookSlug) set({ entries, tags });
    } catch (error) {
      console.error('Failed to load the chat library:', error);
    }
  },

  refresh: () => get().load(get().bookSlug),

  setFilters: (patch) => {
    const filters = { ...get().filters, ...patch };
    set({ filters });
    if (patch.query === undefined) return;
    const query = filters.query.trim();
    const bookSlug = get().bookSlug;
    if (!query || !bookSlug) {
      set({ matchedIds: null });
      return;
    }
    const seq = ++searchSeq;
    void window.novelEngine.chats.search(bookSlug, query).then((ids) => {
      if (seq === searchSeq) set({ matchedIds: new Set(ids) });
    }).catch((error: unknown) => console.error('Chat search failed:', error));
  },

  update: async (conversationId, patch) => {
    await window.novelEngine.chats.update(conversationId, patch);
    await get().refresh();
    // The chat pane and dropdown read titles and archived/pinned from the chat store too.
    const slug = get().bookSlug;
    if (slug) await refreshChatStoreConversations(slug);
  },

  remove: async (conversationId) => {
    await window.novelEngine.chats.delete(conversationId);
    await get().refresh();
    const slug = get().bookSlug;
    if (slug) await refreshChatStoreConversations(slug);
  },

  setTags: async (conversationId, tagIds) => {
    await window.novelEngine.chats.setTags(conversationId, tagIds);
    await get().refresh();
  },

  createTag: async (name) => {
    const slug = get().bookSlug;
    if (!slug || !name.trim()) return null;
    const tag = await window.novelEngine.chats.createTag(slug, name);
    await get().refresh();
    return tag;
  },

  renameTag: async (tagId, name) => {
    await window.novelEngine.chats.renameTag(tagId, name);
    await get().refresh();
  },

  deleteTag: async (tagId) => {
    await window.novelEngine.chats.deleteTag(tagId);
    set({ filters: { ...get().filters, tagIds: get().filters.tagIds.filter((t) => t !== tagId) } });
    await get().refresh();
  },
}));

/** Reload the chat store's conversation list (titles, deletions) without changing the open chat. */
async function refreshChatStoreConversations(bookSlug: string): Promise<void> {
  const conversations = await window.novelEngine.chat.getConversations(bookSlug);
  const chat = useChatStore.getState();
  const active = chat.activeConversation ? conversations.find((c) => c.id === chat.activeConversation!.id) ?? null : null;
  useChatStore.setState({
    conversations,
    ...(chat.activeConversation ? { activeConversation: active ?? chat.activeConversation } : {}),
  });
}

/** Open a chat in the workspace chat pane, wherever it belongs (its phase, a planning session, an ad-hoc chat). */
export async function openChatInWorkspace(conversation: Conversation): Promise<void> {
  if (conversation.purpose === 'story-planning') {
    await openStoryPlanningSession(conversation.id);
    return;
  }
  await useChatStore.getState().setActiveConversation(conversation.id);
  if (conversation.pipelinePhase) useWorkspaceStore.getState().selectPhase(conversation.pipelinePhase);
  else openConversationInWorkspace(conversation.id);
}

// ── Keep the library current ────────────────────────────────────────────────

// The active book changes → load its chats.
useBookStore.subscribe((state, prev) => {
  if (state.activeSlug !== prev.activeSlug) void useChatLibraryStore.getState().load(state.activeSlug);
});

// A new chat, a title, or the end of a turn (its files are linked then) → reload.
useChatStore.subscribe((state, prev) => {
  const ended = prev.isStreaming && !state.isStreaming;
  if (ended || state.conversations !== prev.conversations) void useChatLibraryStore.getState().refresh();
});

// Changes made in the main process (a chat got its short title).
let unsubscribeChanged: (() => void) | null = null;
export function initChatLibraryListener(): void {
  if (unsubscribeChanged || typeof window === 'undefined' || !window.novelEngine?.chats) return;
  unsubscribeChanged = window.novelEngine.chats.onChanged((bookSlug) => {
    if (bookSlug !== useChatLibraryStore.getState().bookSlug) return;
    void useChatLibraryStore.getState().refresh();
    void refreshChatStoreConversations(bookSlug);
  });
}
