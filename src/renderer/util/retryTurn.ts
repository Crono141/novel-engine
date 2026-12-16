import type { Message } from '@domain/types';
import { isCheckFailureNote } from '@domain/chapterCheck';
import { INTERRUPTED_BEFORE_REPLY, INTERRUPTED_MARKER, STOPPED_BEFORE_REPLY, STOPPED_MARKER } from '@domain/constants';

/** Error bubbles the chat store adds (not saved) when a turn fails. */
export function isErrorBubble(message: Message): boolean {
  return message.role === 'assistant' && message.id.startsWith('error-');
}

/** A reply the writer stopped, or an error cut off, partway or before it began. */
function isUnfinishedReply(message: Message): boolean {
  if (message.role !== 'assistant') return false;
  if (isCheckFailureNote(message.content)) return true; // a style check or fix-up that failed
  const text = message.content.trimEnd();
  return text === STOPPED_BEFORE_REPLY || text.endsWith(STOPPED_MARKER)
    || text === INTERRUPTED_BEFORE_REPLY || text.endsWith(INTERRUPTED_MARKER);
}

/**
 * The writer's last message, if the turn it started did not finish: it got an
 * error, was stopped, or never got a reply at all (e.g. the app closed
 * mid-turn). That message gets a "Try again" button. Null while a turn runs
 * or when the last turn finished normally.
 */
export function retryableMessage(messages: Message[], isStreaming: boolean): Message | null {
  if (isStreaming) return null;
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.role === 'user') return m;
    if (!isErrorBubble(m) && !isUnfinishedReply(m)) return null;
  }
  return null;
}
