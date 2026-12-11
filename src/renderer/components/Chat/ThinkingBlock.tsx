import { useEffect, useMemo, useRef, useState } from 'react';
import { renderChatMarkdown } from '../../util/renderMarkdown';
import { useSettingsStore } from '../../stores/settingsStore';
import { useRotatingStatus } from '../../hooks/useRotatingStatus';
import { BouncingDots } from './BouncingDots';

type ThinkingBlockProps = {
  content: string;
  isStreaming: boolean;
  tokenEstimate?: number;
};

export function ThinkingBlock({
  content,
  isStreaming,
  tokenEstimate,
}: ThinkingBlockProps): React.ReactElement {
  const autoCollapseThinking = useSettingsStore(
    (s) => s.settings?.autoCollapseThinking ?? true
  );

  // Collapsed to one small line by default — while the agent thinks and
  // after — and opened only by a click. With the setting off, it starts open.
  // Whatever the writer chooses by clicking stays until they click again.
  const [expanded, setExpanded] = useState(!autoCollapseThinking);
  const bodyRef = useRef<HTMLDivElement>(null);
  // While the agent thinks, the line shows the chat's warm "working" look —
  // bouncing dots and a gently rotating phrase — rather than a bare label.
  const rotatingStatus = useRotatingStatus(isStreaming);

  // Auto-scroll within thinking panel while streaming
  useEffect(() => {
    if (isStreaming && expanded && bodyRef.current) {
      bodyRef.current.scrollTop = bodyRef.current.scrollHeight;
    }
  }, [content, isStreaming, expanded]);

  // Only parse markdown when content changes — avoids re-parsing on every render
  // caused by parent re-renders or state changes (expanded toggle, scroll, etc.)
  const renderedHtml = useMemo(
    () => (content ? renderChatMarkdown(content) : ''),
    [content],
  );

  return (
    <div className="mb-2">
      <button
        type="button"
        onClick={() => setExpanded((prev) => !prev)}
        aria-expanded={expanded}
        aria-label={isStreaming ? (expanded ? 'Thinking — hide' : 'Thinking — show') : undefined}
        title={expanded ? 'Hide thinking' : 'Show thinking'}
        className={`inline-flex max-w-full gap-1.5 rounded px-1.5 py-0.5 transition-colors ${
          isStreaming
            ? 'items-center gap-2.5 text-sm text-zinc-500 hover:bg-zinc-500/10 dark:text-zinc-400'
            : 'items-baseline text-xs text-amber-700 hover:bg-amber-500/10 dark:text-amber-300/80'
        }`}
      >
        <span className="w-2.5 text-[10px] text-ne-ink-faint">{expanded ? '\u25BE' : '\u25B8'}</span>
        {isStreaming ? (
          <>
            <BouncingDots />
            {/* key forces re-mount so the fade-in fires on every new phrase */}
            <span key={rotatingStatus} className="status-fade-in shimmer-text truncate">
              {rotatingStatus}
            </span>
          </>
        ) : (
          <span>Agent Thinking</span>
        )}
        {tokenEstimate !== undefined && tokenEstimate > 0 && (
          <span className="text-[11px] tabular-nums text-amber-600/70 dark:text-amber-400/50">
            ~{tokenEstimate.toLocaleString()} tokens
          </span>
        )}
      </button>

      {expanded && (
        <div
          ref={bodyRef}
          className="mt-1 max-h-64 overflow-y-auto rounded-lg border border-amber-400/40 bg-amber-50 px-4 py-3 dark:border-amber-500/20 dark:bg-amber-950/20"
        >
          {renderedHtml ? (
            <div
              className="prose prose-sm dark:prose-invert max-w-none font-mono text-amber-900/80 dark:text-amber-200/70 prose-p:my-2.5 prose-p:leading-relaxed prose-headings:text-amber-900 dark:prose-headings:text-amber-200/80 prose-headings:mt-4 prose-headings:mb-2 prose-strong:text-amber-900 dark:prose-strong:text-amber-200/80 prose-ul:my-2 prose-ol:my-2 prose-li:my-0.5 prose-hr:my-4 prose-hr:border-amber-500/30 dark:prose-hr:border-amber-500/20 prose-code:text-amber-800 dark:prose-code:text-amber-200/80 prose-a:text-amber-700 dark:prose-a:text-amber-300/70"
              dangerouslySetInnerHTML={{ __html: renderedHtml }}
            />
          ) : (
            <div className="font-mono text-sm text-amber-700/60 dark:text-amber-200/40">
              Waiting for thinking output...
            </div>
          )}

          {isStreaming && (
            <span className="ml-0.5 inline-block h-4 w-1.5 animate-pulse bg-amber-600/60 dark:bg-amber-400/60" />
          )}
        </div>
      )}
    </div>
  );
}
