import { memo, useMemo } from 'react';
import { renderChatMarkdown } from '../../util/renderMarkdown';
import type { Conversation, Message } from '@domain/types';
import { ThinkingBlock } from './ThinkingBlock';
import { CHARS_PER_TOKEN } from '@domain/constants';
import { paragraphRange } from '@domain/selectedPassage';

type MessageBubbleProps = {
  message: Message;
  toolActivity?: string[];  // file paths written during this message's generation
  conversationOverride?: Conversation;  // used by modal to bypass chatStore
  /** Shown on the writer's last message when its turn did not finish: send it again. */
  onRetry?: () => void;
};

export const MessageBubble = memo(function MessageBubble({ message, toolActivity, conversationOverride, onRetry }: MessageBubbleProps): React.ReactElement {
  const isUser = message.role === 'user';
  const hasThinking = message.thinking.length > 0;

  const renderedHtml = useMemo(() => {
    if (isUser) return '';
    return renderChatMarkdown(message.content);
  }, [message.content, isUser]);

  const thinkingTokenEstimate = hasThinking
    ? Math.round(message.thinking.length / CHARS_PER_TOKEN)
    : undefined;

  if (isUser) {
    return (
      <div className="flex flex-col items-end justify-end px-6 py-2">
        <div className="max-w-2xl rounded-2xl bg-blue-600 px-4 py-3 text-white">
          <p className="whitespace-pre-wrap text-sm">{message.content}</p>
        </div>
        {message.attachment && (
          <div
            className="mt-1 px-1 text-[11px] text-zinc-400 dark:text-zinc-500"
            title={message.attachment.selectedText}
          >
            Selection: {message.attachment.chapterTitle} {paragraphRange(message.attachment)}
          </div>
        )}
        {onRetry && (
          <button
            type="button"
            onClick={onRetry}
            title="The reply to this message didn't finish. Send it again."
            className="mt-1 rounded px-2 py-0.5 text-[11px] text-blue-600 hover:bg-blue-600/10 dark:text-blue-400"
          >
            ↻ Try again
          </button>
        )}
      </div>
    );
  }

  return (
    <div className="flex justify-start px-6 py-2">
      <div className="max-w-3xl">
        {hasThinking && (
          <ThinkingBlock
            content={message.thinking}
            isStreaming={false}
            tokenEstimate={thinkingTokenEstimate}
          />
        )}
        <div className="rounded-2xl bg-zinc-100 dark:bg-zinc-800 px-4 py-3 text-zinc-900 dark:text-zinc-100">
          <div
            className="prose dark:prose-invert prose-sm max-w-none prose-p:my-3 prose-p:leading-relaxed prose-hr:my-8 prose-hr:border-zinc-300 dark:prose-hr:border-zinc-700 prose-h1:mt-8 prose-h1:mb-4 prose-h2:mt-6 prose-h2:mb-3 prose-blockquote:my-4"
            dangerouslySetInnerHTML={{ __html: renderedHtml }}
          />
        </div>
        {message.model && (
          <div className="mt-1 px-1 text-[11px] text-zinc-400 dark:text-zinc-500" title="The model that wrote this reply">
            {message.model}
          </div>
        )}
        {toolActivity && toolActivity.length > 0 && (
          <div className="mt-2 rounded border border-zinc-200 dark:border-zinc-800 bg-zinc-100/50 dark:bg-zinc-900/50 px-3 py-2">
            <div className="flex items-center gap-1.5 text-xs text-zinc-500">
              <span>💾</span>
              <span>{toolActivity.length} file{toolActivity.length !== 1 ? 's' : ''} written</span>
            </div>
            <div className="mt-1 space-y-0.5">
              {toolActivity.map((filePath) => (
                <div key={filePath} className="text-xs text-zinc-400 dark:text-zinc-600 font-mono">
                  {filePath}
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
});
