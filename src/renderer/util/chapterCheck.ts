import { needsFix, styleCheckLabel } from '@domain/chapterCheck';
import { useChatStore } from '../stores/chatStore';

/**
 * Run a chapter's style check again from the chat ("Try again" on a check
 * that failed): the check on the secondary model, then the fix-up pass if it
 * finds enough. Both show live in the chat and save their results there, as
 * they do during Auto Draft.
 */
export async function rerunChapterCheck(bookSlug: string, chapterSlug: string, conversationId: string): Promise<void> {
  const watching = (): boolean => useChatStore.getState().activeConversation?.id === conversationId;
  const auditCallId = crypto.randomUUID();
  if (watching()) useChatStore.getState().attachToExternalStream(auditCallId, conversationId, `[Auto-audit: ${chapterSlug}]`);
  try {
    const result = await window.novelEngine.verity.auditChapter(bookSlug, chapterSlug, { callId: auditCallId, conversationId });
    if (result && needsFix(result.summary.severity)) {
      const fixCallId = crypto.randomUUID();
      if (watching()) {
        // Show the check's result before the fix-up starts streaming beneath it.
        await useChatStore.getState().setActiveConversation(conversationId);
        const n = result.summary.total;
        useChatStore.getState().attachToExternalStream(fixCallId, conversationId, `[Auto-fix: ${n} violation${n === 1 ? '' : 's'} in ${chapterSlug}]`);
      }
      await window.novelEngine.verity.fixChapter(bookSlug, chapterSlug, conversationId, result, fixCallId);
    }
  } catch (err) {
    // The failure is saved in the chat as a note (with Try again).
    console.warn('[chapter-check] Check again failed:', err);
  } finally {
    if (watching()) await useChatStore.getState().setActiveConversation(conversationId);
  }
}

/**
 * The style check run from the chat, for the author to review: the full list
 * of findings is posted in the chat and nothing is changed. The author then
 * tells Verity which to fix.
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
