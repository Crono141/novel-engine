import { styleCheckLabel } from '@domain/chapterCheck';
import { useChatStore } from '../stores/chatStore';

/**
 * The style check run from the chat, for the author to review: the full list
 * of findings is posted in the chat and nothing is changed. The author then
 * tells Verity which to fix. Try again on any check (or fix-up) note runs this
 * too — nothing is fixed without the author asking.
 */
export async function runStyleCheck(bookSlug: string, chapterSlug: string, conversationId: string): Promise<void> {
  const watching = (): boolean => useChatStore.getState().activeConversation?.id === conversationId;
  const callId = crypto.randomUUID();
  if (watching()) useChatStore.getState().attachToExternalStream(callId, conversationId, styleCheckLabel(chapterSlug));
  try {
    await window.novelEngine.verity.auditChapter(bookSlug, chapterSlug, { callId, conversationId, report: true });
  } catch (err) {
    // A failure is saved in the chat as a note (with Try again).
    console.warn('[style-check] failed:', err);
  } finally {
    if (watching()) await useChatStore.getState().setActiveConversation(conversationId);
  }
}

/**
 * The chapter the style check should look at: the one open in the chapter
 * pane, else the last drafted story chapter.
 */
export async function chapterToCheck(bookSlug: string, openChapterKey: string | null): Promise<string | null> {
  const open = openChapterKey?.replace(/^chapters\//, '').replace(/\/.*$/, '');
  if (open) return open;
  try {
    const chapters = await window.novelEngine.books.wordCount(bookSlug);
    const story = chapters.filter((c) => /^\d+/.test(c.slug) && Number(/^(\d+)/.exec(c.slug)![1]) >= 1 && c.wordCount > 0);
    return story.length > 0 ? story[story.length - 1].slug : null;
  } catch {
    return null;
  }
}
