import { needsFix } from '@domain/chapterCheck';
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
