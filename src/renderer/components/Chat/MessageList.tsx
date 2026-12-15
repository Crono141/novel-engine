import { Fragment, useEffect, useRef, useState } from 'react';
import type { ConversationSummary } from '@domain/compaction';
import { SummaryDivider } from './SummaryDivider';
import { useChatStore } from '../../stores/chatStore';
import { MessageBubble } from './MessageBubble';
import { StreamingMessage } from './StreamingMessage';
import type { Message } from '@domain/types';
import { retryableMessage } from '../../util/retryTurn';

export function MessageList({
  hideStreaming = false,
  onRetry,
}: {
  hideStreaming?: boolean;
  /** Send the writer's last message again after its turn was interrupted. */
  onRetry?: (message: Message) => void;
}): React.ReactElement {
  // Granular selectors — DO NOT subscribe to streamBuffer/thinkingBuffer here.
  // StreamingMessage handles its own subscriptions. Subscribing here would
  // re-render every MessageBubble on every streaming delta.
  const messages = useChatStore((s) => s.messages);
  const isStreaming = useChatStore((s) => s.isStreaming);
  const messageToolActivity = useChatStore((s) => s.messageToolActivity);
  const activeConversationId = useChatStore((s) => s.activeConversation?.id ?? null);

  // A compacted conversation: where the agent's summary takes over.
  const [summary, setSummary] = useState<ConversationSummary | null>(null);
  useEffect(() => {
    let live = true;
    if (!activeConversationId) {
      setSummary(null);
      return;
    }
    void window.novelEngine.chat
      .getSummary(activeConversationId)
      .then((s) => live && setSummary(s))
      .catch(() => live && setSummary(null));
    return () => {
      live = false;
    };
  }, [activeConversationId, messages.length]);

  const retryable = onRetry ? retryableMessage(messages, isStreaming) : null;

  const containerRef = useRef<HTMLDivElement>(null);
  const bottomRef = useRef<HTMLDivElement>(null);
  const isAtBottomRef = useRef(true);
  const prevConversationIdRef = useRef<string | null>(null);

  // Track if user is at the bottom using IntersectionObserver.
  // Use a ref instead of state to avoid re-renders on scroll.
  useEffect(() => {
    const sentinel = bottomRef.current;
    if (!sentinel) return;

    const observer = new IntersectionObserver(
      ([entry]) => {
        isAtBottomRef.current = entry.isIntersecting;
      },
      { threshold: 0.1 }
    );

    observer.observe(sentinel);
    return () => observer.disconnect();
  }, []);

  // Force scroll to bottom when switching conversations (e.g. book switch).
  // Reset isAtBottomRef so subsequent message effects also scroll.
  useEffect(() => {
    if (activeConversationId !== prevConversationIdRef.current) {
      prevConversationIdRef.current = activeConversationId;
      isAtBottomRef.current = true;
      if (bottomRef.current) {
        bottomRef.current.scrollIntoView({ behavior: 'instant' });
      }
    }
  }, [activeConversationId]);

  // Scroll to bottom when messages change (new message added). A message the
  // writer just sent always brings them to the bottom, wherever they had
  // scrolled to — they want to see their message and the reply to it.
  const lastMessageIdRef = useRef<string | null>(null);
  useEffect(() => {
    const last = messages[messages.length - 1];
    const sentNow = !!last && last.role === 'user' && last.id !== lastMessageIdRef.current
      && lastMessageIdRef.current !== null;
    lastMessageIdRef.current = last?.id ?? null;
    if (sentNow) {
      isAtBottomRef.current = true;
      const container = containerRef.current;
      if (container) container.scrollTop = container.scrollHeight;
      return;
    }
    if (isAtBottomRef.current && bottomRef.current) {
      bottomRef.current.scrollIntoView({ behavior: 'smooth' });
    }
  }, [messages]);

  // Stay at the bottom when the list gets shorter — a long message in the box
  // below grows it and squeezes the list. Without this the last lines slide out
  // of view and the list stops following the conversation.
  useEffect(() => {
    const container = containerRef.current;
    if (!container || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      if (isAtBottomRef.current) container.scrollTop = container.scrollHeight;
    });
    observer.observe(container);
    return () => observer.disconnect();
  }, []);

  // Scroll when streaming starts — only if the user is already at the bottom.
  // Skipping this when the user has scrolled up prevents yanking them away
  // from old messages they are re-reading mid-conversation.
  useEffect(() => {
    if (isStreaming && isAtBottomRef.current && bottomRef.current) {
      bottomRef.current.scrollIntoView({ behavior: 'smooth' });
    }
  }, [isStreaming]);

  // During streaming, use a MutationObserver on the container to auto-scroll
  // as StreamingMessage appends content — without subscribing to store updates.
  // Use scrollTop (instant) instead of scrollIntoView({ behavior: 'smooth' }) here:
  // smooth scroll fires on every character mutation and each call cancels + restarts
  // the previous animation, producing visible "jumps up" during fast streaming.
  useEffect(() => {
    if (!isStreaming || !containerRef.current) return;

    const container = containerRef.current;
    const observer = new MutationObserver(() => {
      if (isAtBottomRef.current) {
        container.scrollTop = container.scrollHeight;
      }
    });

    observer.observe(container, {
      childList: true,
      subtree: true,
      characterData: true,
    });

    return () => observer.disconnect();
  }, [isStreaming]);

  return (
    <div ref={containerRef} className="flex-1 overflow-y-auto py-4">
      {messages.map((message) => (
        <Fragment key={message.id}>
          <MessageBubble
            message={message}
            toolActivity={messageToolActivity[message.id]}
            onRetry={retryable?.id === message.id && onRetry ? () => onRetry(message) : undefined}
          />
          {summary && summary.conversationId === activeConversationId && summary.coversThroughMessageId === message.id && (
            <SummaryDivider summary={summary} />
          )}
        </Fragment>
      ))}

      {!hideStreaming && <StreamingMessage />}

      {/* Bottom sentinel for auto-scroll detection */}
      <div ref={bottomRef} className="h-1" />
    </div>
  );
}
