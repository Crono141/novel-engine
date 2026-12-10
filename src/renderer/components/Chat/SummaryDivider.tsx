import { useMemo, useState } from 'react';
import type { ConversationSummary } from '@domain/compaction';
import { renderChatMarkdown } from '../../util/renderMarkdown';

/**
 * Marks where a compacted conversation's summary takes over: the agent reads
 * the messages above as this summary (the writer still sees them all).
 * Click to read the summary.
 */
export function SummaryDivider({ summary }: { summary: ConversationSummary }): React.ReactElement {
  const [open, setOpen] = useState(false);
  const html = useMemo(() => (open ? renderChatMarkdown(summary.content) : ''), [open, summary.content]);
  const when = new Date(summary.createdAt.replace(' ', 'T') + 'Z');
  return (
    <div data-summary-divider className="mx-6 my-4">
      <button
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="flex w-full items-center gap-3 text-[11px] text-ne-ink-faint transition-colors hover:text-ne-ink-dim"
      >
        <span className="h-px flex-1 bg-ne-line" />
        <span className="shrink-0">
          {open ? '▾' : '▸'} Earlier messages summarized for the agent ({summary.messagesCovered.toLocaleString()} above this line)
        </span>
        <span className="h-px flex-1 bg-ne-line" />
      </button>
      {open && (
        <div className="mt-3 rounded-lg border border-ne-line bg-ne-bg2 px-4 py-3">
          <div className="prose prose-sm max-w-none text-ne-ink [--tw-prose-body:var(--ne-ink)] [--tw-prose-headings:var(--ne-ink)] [--tw-prose-bold:var(--ne-ink)]" dangerouslySetInnerHTML={{ __html: html }} />
          <p className="mt-3 border-t border-ne-line-soft pt-2 text-[11px] text-ne-ink-faint">
            The conversation grew longer than the model can read at once, so the agent reads this summary in place of the
            messages above — you still see them all. Written by {summary.model}
            {Number.isNaN(when.getTime()) ? '' : `, ${when.toLocaleString()}`}.
          </p>
        </div>
      )}
    </div>
  );
}
