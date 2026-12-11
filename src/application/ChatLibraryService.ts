import { nanoid } from 'nanoid';
import type { IChatLibraryService, IDatabaseService, IProviderRegistry, ISettingsService, IUsageService } from '@domain/interfaces';
import type { Conversation, StreamEvent } from '@domain/types';
import {
  TITLE_SYSTEM_PROMPT,
  cleanTitle,
  titleRequest,
  type BookTag,
  type ChatListEntry,
  type ChatMetaPatch,
} from '@domain/chatLibrary';

/**
 * The chat library: listing, searching, tagging and managing a book's chats,
 * and naming new chats with a short title from the model.
 */
export class ChatLibraryService implements IChatLibraryService {
  /** Chats a title was already asked for this run (a failing model isn't asked every turn). */
  private titleAttempted = new Set<string>();

  constructor(
    private db: IDatabaseService,
    private providers: IProviderRegistry,
    private settings: ISettingsService,
    /** Called when a book's chat list changed (e.g. a chat got its short title). */
    private onChanged: (bookSlug: string) => void = () => undefined,
    private onUsage: (record: Parameters<IUsageService['recordUsage']>[0]) => void = () => undefined,
  ) {}

  list(bookSlug: string): ChatListEntry[] {
    return this.db.listChatEntries(bookSlug);
  }

  search(bookSlug: string, query: string): string[] {
    return this.db.searchConversations(bookSlug, query);
  }

  update(conversationId: string, patch: ChatMetaPatch): Conversation | null {
    const title = patch.title?.trim();
    if (patch.title !== undefined && !title) throw new Error('A chat needs a name.');
    return this.db.updateConversationMeta(conversationId, { ...patch, ...(title !== undefined ? { title } : {}) });
  }

  /** Delete a chat for good — only one that was archived first. */
  delete(conversationId: string): void {
    const conversation = this.db.getConversation(conversationId);
    if (!conversation) return;
    if (!conversation.archived) throw new Error('Archive a chat before deleting it.');
    this.db.deleteConversation(conversationId);
  }

  listTags(bookSlug: string): BookTag[] {
    return this.db.listBookTags(bookSlug);
  }

  createTag(bookSlug: string, name: string): BookTag {
    return this.db.createBookTag(bookSlug, name);
  }

  renameTag(tagId: string, name: string): void {
    this.db.renameBookTag(tagId, name);
  }

  deleteTag(tagId: string): void {
    this.db.deleteBookTag(tagId);
  }

  setTags(conversationId: string, tagIds: string[]): void {
    this.db.setConversationTags(conversationId, tagIds);
  }

  /**
   * Give a chat a short title once it has its first reply — unless titles
   * are turned off, or the chat already has one from the model or the writer.
   * Runs after the turn; never throws.
   */
  async autoTitle(conversationId: string, model: string): Promise<void> {
    try {
      const settings = await this.settings.load();
      if (settings.autoTitleChats === false) return;
      const conversation = this.db.getConversation(conversationId);
      if (!conversation || (conversation.titleSource ?? 'first-message') !== 'first-message') return;
      if (this.titleAttempted.has(conversationId)) return;

      const messages = this.db.getMessages(conversationId);
      const firstUser = messages.find((m) => m.role === 'user');
      const firstReply = messages.find((m) => m.role === 'assistant' && !m.content.startsWith('> **Novel Engine:**'));
      if (!firstUser || !firstReply) return;
      this.titleAttempted.add(conversationId);

      let text = '';
      let failed = false;
      await this.providers.sendMessage({
        model,
        systemPrompt: TITLE_SYSTEM_PROMPT,
        messages: [{ role: 'user', content: titleRequest(firstUser.content, firstReply.content) }],
        maxTokens: 64,
        thinkingBudget: 0,
        maxTurns: 1,
        bookSlug: conversation.bookSlug,
        sessionId: nanoid(),
        conversationId: `${conversationId}:title`,
        onEvent: (event: StreamEvent) => {
          if (event.type === 'textDelta') text += event.text;
          else if (event.type === 'error') failed = true;
          else if (event.type === 'done') {
            this.onUsage({
              conversationId,
              inputTokens: event.inputTokens,
              outputTokens: event.outputTokens,
              thinkingTokens: event.thinkingTokens,
              costUsd: event.costUsd ?? undefined,
              model,
            });
          }
        },
      });
      const title = failed ? null : cleanTitle(text);
      if (!title) return;
      // The writer may have renamed it meanwhile — theirs wins.
      const now = this.db.getConversation(conversationId);
      if (!now || (now.titleSource ?? 'first-message') !== 'first-message') return;
      this.db.updateConversationMeta(conversationId, { title, titleSource: 'auto' });
      this.onChanged(conversation.bookSlug);
    } catch (err) {
      console.error('[ChatLibrary] Could not title the chat:', err);
    }
  }
}
