import { useState } from 'react';
import { markupHandoff, placeComments, readableText, type MarkupMode } from '@domain/markup';
import { useMarkupStore } from '../../stores/markupStore';

/**
 * Build the hand-off message for markup waiting to be sent, and mark its
 * comments as sent to `agentName`. Every comment goes; they stay until the
 * author clears them. Returns null if there's nothing to send.
 */
export async function prepareMarkupSend(mode: MarkupMode, agentName: string, authorNote = ''): Promise<string | null> {
  const store = useMarkupStore.getState();
  const pending = store.pendingSend;
  if (!pending) return null;
  store.setPendingSend(null);
  const comments = await store.load(pending.bookSlug, pending.chapterSlug);
  if (comments.length === 0) return null;
  const chapterPath = `chapters/${pending.chapterSlug}/draft.md`;
  const markdown = await window.novelEngine.files.read(pending.bookSlug, chapterPath).catch(() => '');
  const message = markupHandoff({
    chapterTitle: pending.chapterTitle,
    chapterPath,
    comments: placeComments(readableText(markdown), comments),
    mode,
    authorNote,
  });
  const sentAt = new Date().toISOString();
  await store.save(pending.bookSlug, pending.chapterSlug, comments.map((c) => ({ ...c, sentAt, sentTo: agentName })));
  return message;
}

/**
 * Markup sent from the Manuscript, waiting above the chat input: Discuss
 * (talk it through, nothing changes) or Revise (make the changes), to the
 * agent whose chat is open.
 */
export function MarkupSendCard({
  agentName,
  disabled,
  onSend,
}: {
  agentName: string;
  disabled: boolean;
  onSend: (mode: MarkupMode, authorNote: string) => Promise<void>;
}): React.ReactElement | null {
  const pending = useMarkupStore((s) => s.pendingSend);
  const count = useMarkupStore((s) => (pending ? s.byChapter[`${pending.bookSlug}\u0000${pending.chapterSlug}`]?.length ?? 0 : 0));
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  if (!pending) return null;

  const send = (mode: MarkupMode): void => {
    setBusy(true);
    void onSend(mode, note)
      .then(() => setNote(''))
      .finally(() => setBusy(false));
  };

  return (
    <div className="mx-4 mb-2 rounded-lg border border-ne-brass/40 bg-ne-brass/10 px-3 py-2.5 text-[12px] text-ne-ink-dim">
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <span className="font-semibold text-ne-ink">Markup on {pending.chapterTitle}</span>
          {count > 0 && <span> · {count} comment{count === 1 ? '' : 's'}</span>}
          <div className="mt-0.5 text-[11px] text-ne-ink-faint">
            Send every comment to {agentName}. {agentName} sorts each one: a prose change, a note for the backing docs, or both.
          </div>
        </div>
        <button
          onClick={() => useMarkupStore.getState().setPendingSend(null)}
          title="Don't send"
          className="shrink-0 text-[11px] text-ne-ink-faint hover:text-ne-ink"
        >
          ✕
        </button>
      </div>
      <textarea
        aria-label="Note to go with the markup"
        value={note}
        rows={2}
        placeholder={`Anything to go with it? (optional) e.g. "Focus on the pacing notes"`}
        onChange={(e) => setNote(e.target.value)}
        className="mt-2 w-full resize-y rounded-md border border-ne-line bg-ne-bg0 px-2 py-1.5 text-[12px] leading-snug text-ne-ink outline-none placeholder:text-ne-ink-faint focus:border-ne-brass/60"
      />
      <div className="mt-2 flex gap-2">
        <button
          onClick={() => send('discuss')}
          disabled={disabled || busy}
          title={`${agentName} goes through the comments and says what they'd change. Nothing is changed.`}
          className="rounded-md border border-ne-line bg-ne-bg2 px-2.5 py-1 text-[11px] font-semibold text-ne-ink transition-colors hover:border-ne-brass/50 disabled:opacity-40"
        >
          Discuss
        </button>
        <button
          onClick={() => send('revise')}
          disabled={disabled || busy}
          title={`${agentName} makes the changes: the chapter, and the backing docs where a note belongs there. Each file's earlier version stays in History.`}
          className="rounded-md bg-gradient-to-b from-ne-brass-hi to-ne-brass px-2.5 py-1 text-[11px] font-semibold text-ne-bg0 transition-[filter] hover:brightness-110 disabled:opacity-40"
        >
          Revise
        </button>
      </div>
    </div>
  );
}
