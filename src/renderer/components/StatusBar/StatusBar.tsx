import { useEffect, useState } from 'react';
import { useCliActivityStore, useActiveCallSummary } from '../../stores/cliActivityStore';
import { useChatStore } from '../../stores/chatStore';
import { Icon } from '../common/Icon';

function formatElapsed(ms: number): string {
  const seconds = ms / 1000;
  if (seconds < 60) return `${seconds.toFixed(0)}s`;
  return `${Math.floor(seconds / 60)}m ${(seconds % 60).toFixed(0)}s`;
}

function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 100_000) return `${Math.round(n / 1000)}K`;
  if (n >= 1000) return `${(n / 1000).toFixed(1)}K`;
  return String(n);
}

/** How full the open conversation is: what its last turn sent, against the model's room. */
type ContextFill = { used: number; window: number };

/**
 * The open conversation's context, as of its last turn (refreshed when a turn
 * starts and ends, and when another conversation is opened). Null until that
 * conversation has had a turn since the app started.
 */
function useConversationContext(): ContextFill | null {
  const conversationId = useChatStore((s) => s.activeConversation?.id ?? null);
  const isStreaming = useChatStore((s) => s.isStreaming);
  const [fill, setFill] = useState<ContextFill | null>(null);
  useEffect(() => {
    let live = true;
    if (!conversationId) {
      setFill(null);
      return;
    }
    void window.novelEngine.context
      .getLastDiagnostics(conversationId)
      .then((d) => {
        if (!live) return;
        setFill(d?.contextTokens !== undefined && d.contextWindowTokens ? { used: d.contextTokens, window: d.contextWindowTokens } : null);
      })
      .catch(() => live && setFill(null));
    return () => {
      live = false;
    };
  }, [conversationId, isStreaming]);
  return fill;
}

/**
 * Persistent 28px bottom status bar — live task on the left; on the right,
 * how full the open conversation is (the running token total is in its
 * tooltip), plus the activity drawer toggle.
 */
export function StatusBar(): React.ReactElement {
  const summary = useActiveCallSummary();
  const drawerOpen = useCliActivityStore((s) => s.drawerOpen);
  const toggleDrawer = useCliActivityStore((s) => s.toggleDrawer);
  const sessionTokens = useCliActivityStore((s) =>
    Object.values(s.calls).reduce(
      (sum, c) => sum + c.sessionInputTokens + c.sessionOutputTokens + c.sessionThinkingTokens,
      0,
    ),
  );

  const context = useConversationContext();
  const totalNote = `${formatTokens(sessionTokens)} tokens sent and received since the app opened (every request resends the conversation, so this adds up fast).`;

  // Tick elapsed time while a call is active
  const hasActive = summary !== null;
  useEffect(() => {
    if (!hasActive) return;
    const timer = setInterval(() => useCliActivityStore.getState().updateElapsed(), 1000);
    return () => clearInterval(timer);
  }, [hasActive]);

  return (
    <div className="flex h-7 shrink-0 items-center gap-3 border-t border-ne-line bg-ne-bg1 px-3 text-[11px] text-ne-ink-dim">
      {/* Left — live task */}
      <div className="flex min-w-0 flex-1 items-center gap-2">
        {summary ? (
          <>
            <span className="relative flex h-2 w-2 shrink-0">
              <span
                className="absolute inline-flex h-full w-full animate-ping rounded-full opacity-75"
                style={{ backgroundColor: summary.agentColor }}
              />
              <span
                className="relative inline-flex h-2 w-2 rounded-full"
                style={{ backgroundColor: summary.agentColor }}
              />
            </span>
            <span className="truncate">
              <span className="font-medium text-ne-ink">{summary.agentName}</span>
              {summary.toolLabel && <span> · {summary.toolLabel}</span>}
              {summary.filePath && (
                <span className="font-ne-mono text-ne-ink-faint"> {summary.filePath}</span>
              )}
            </span>
            <span className="shrink-0 tabular-nums text-ne-ink-faint">
              {formatElapsed(summary.elapsedMs)}
            </span>
          </>
        ) : (
          <>
            <span className="h-2 w-2 shrink-0 rounded-full bg-ne-ink-faint opacity-40" />
            <span className="text-ne-ink-faint">Idle</span>
          </>
        )}
      </div>

      {/* Right — how full the open conversation is + drawer toggle */}
      <span
        className="shrink-0 cursor-default tabular-nums text-ne-ink-faint"
        title={
          context
            ? `How much of the model's room this conversation used on its last turn: its instructions plus the conversation so far (an estimate). Files the agent reads during a turn come on top.\n\n${totalNote}`
            : `Shows how full this conversation is after its next message.\n\n${totalNote}`
        }
      >
        {context
          ? `Context ${formatTokens(context.used)} / ${formatTokens(context.window)}`
          : 'Context —'}
      </span>
      <button
        onClick={toggleDrawer}
        className={`flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 transition-colors ${
          drawerOpen ? 'bg-ne-brass-dim text-ne-brass-hi' : 'hover:bg-ne-bg2 hover:text-ne-ink'
        }`}
        title={drawerOpen ? 'Hide activity drawer' : 'Show activity drawer'}
      >
        Activity
        <Icon name={drawerOpen ? 'chevronDown' : 'chevronUp'} size={11} strokeWidth={2} />
      </button>
    </div>
  );
}
