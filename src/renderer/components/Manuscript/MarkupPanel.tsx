import { useEffect, useRef, useState } from 'react';
import type { PlacedComment } from '@domain/markup';
import { Icon } from '../common/Icon';
import type { MarkupApi } from './useMarkup';

function sentLabel(sentAt: string, sentTo?: string): string {
  const when = new Date(sentAt);
  const date = Number.isNaN(when.getTime()) ? '' : when.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  return `Sent${sentTo ? ` to ${sentTo}` : ''}${date ? ` · ${date}` : ''}`;
}

/** A text box for a note: Ctrl/Cmd+Enter saves, Escape cancels. */
function NoteBox({
  initial,
  placeholder,
  onSave,
  onCancel,
  saveLabel,
}: {
  initial: string;
  placeholder: string;
  onSave: (note: string) => void;
  onCancel: () => void;
  saveLabel: string;
}): React.ReactElement {
  const [note, setNote] = useState(initial);
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    ref.current?.focus();
  }, []);
  return (
    <div className="mt-2">
      <textarea
        ref={ref}
        aria-label="Comment"
        value={note}
        placeholder={placeholder}
        rows={3}
        onChange={(e) => setNote(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
            e.preventDefault();
            if (note.trim()) onSave(note);
          } else if (e.key === 'Escape') {
            e.preventDefault();
            onCancel();
          }
        }}
        className="w-full resize-y rounded-md border border-ne-line bg-ne-bg0 px-2 py-1.5 text-[12.5px] leading-snug text-ne-ink outline-none focus:border-ne-brass/60"
      />
      <div className="mt-1.5 flex items-center justify-end gap-2">
        <button onClick={onCancel} className="rounded px-2 py-0.5 text-[11px] text-ne-ink-faint hover:text-ne-ink">
          Cancel
        </button>
        <button
          onClick={() => note.trim() && onSave(note)}
          disabled={!note.trim()}
          className="rounded-md bg-ne-brass/20 px-2.5 py-0.5 text-[11px] font-semibold text-ne-brass transition-colors hover:bg-ne-brass/30 disabled:opacity-40"
        >
          {saveLabel}
        </button>
      </div>
    </div>
  );
}

function Quote({ text }: { text: string }): React.ReactElement {
  return (
    <div className="line-clamp-3 border-l-2 border-ne-brass/40 pl-2 font-ne-serif text-[12px] italic leading-snug text-ne-ink-dim">
      {text}
    </div>
  );
}

function CommentCard({
  placed,
  number,
  active,
  markup,
}: {
  placed: PlacedComment;
  number: number;
  active: boolean;
  markup: MarkupApi;
}): React.ReactElement {
  const { comment, changed } = placed;
  const [editing, setEditing] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (active) ref.current?.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' });
  }, [active]);

  return (
    <div
      ref={ref}
      data-comment-id={comment.id}
      onClick={() => !editing && (comment.quote && !changed ? markup.reveal(comment.id) : markup.setActive(comment.id))}
      className={`cursor-pointer rounded-lg border px-3 py-2.5 transition-colors ${
        active ? 'border-ne-brass/60 bg-ne-brass/10' : 'border-ne-line-soft bg-ne-bg1 hover:border-ne-line'
      }`}
    >
      <div className="mb-1.5 flex items-center gap-2 text-[10.5px] text-ne-ink-faint">
        <span className="font-semibold tabular-nums text-ne-brass">{number}</span>
        {!comment.quote && <span>Whole chapter</span>}
        {changed && (
          <span
            title="The words this comment was on aren't in the chapter any more (they were edited)"
            className="rounded bg-ne-spark/15 px-1.5 py-px text-ne-spark"
          >
            Passage changed
          </span>
        )}
        {comment.sentAt && <span className="ml-auto">{sentLabel(comment.sentAt, comment.sentTo)}</span>}
      </div>
      {comment.quote && <Quote text={comment.quote} />}
      {editing ? (
        <NoteBox
          initial={comment.note}
          placeholder="Your comment"
          saveLabel="Save"
          onCancel={() => setEditing(false)}
          onSave={(note) => {
            setEditing(false);
            void markup.editNote(comment.id, note);
          }}
        />
      ) : (
        <>
          <div className="mt-1.5 whitespace-pre-wrap text-[12.5px] leading-snug text-ne-ink">{comment.note}</div>
          <div className="mt-1.5 flex justify-end gap-3 text-[11px]">
            <button
              onClick={(e) => {
                e.stopPropagation();
                setEditing(true);
              }}
              className="text-ne-ink-faint hover:text-ne-ink"
            >
              Edit
            </button>
            <button
              onClick={(e) => {
                e.stopPropagation();
                void markup.clear(comment.id);
              }}
              title="Remove this comment"
              className="text-ne-ink-faint hover:text-ne-ink"
            >
              Clear
            </button>
          </div>
        </>
      )}
    </div>
  );
}

/**
 * The comments on the chapter on screen, in reading order, beside the text.
 * Comments stay until the author clears them; Send puts them in the
 * Workspace chat (Discuss or Revise) for whoever's chat is open there.
 */
export function MarkupPanel({
  markup,
  canComment,
  onSend,
  onClose,
  placement = 'side',
  sendLabel = 'Send…',
  sendTitle = 'Send every comment to the chat open in the Workspace, to discuss or to revise',
}: {
  markup: MarkupApi;
  /** Beside the text, or under it (a narrow pane). */
  placement?: 'side' | 'bottom';
  sendLabel?: string;
  sendTitle?: string;
  /** A passage is selected in the chapter. */
  canComment: boolean;
  onSend: () => void;
  onClose: () => void;
}): React.ReactElement {
  const [confirmClear, setConfirmClear] = useState(false);
  const { placed, draft, count } = markup;

  return (
    <aside
      aria-label="Markup"
      className={`flex shrink-0 flex-col bg-ne-bg0 ${
        placement === 'side' ? 'w-[300px] border-l border-ne-line-soft' : 'h-[42%] min-h-[180px] border-t border-ne-line-soft'
      }`}
    >
      <div className="flex shrink-0 items-center gap-2 border-b border-ne-line-soft px-3 py-2.5">
        <span className="text-[12px] font-semibold text-ne-ink">Markup</span>
        <span className="text-[11px] tabular-nums text-ne-ink-faint">
          {count} comment{count === 1 ? '' : 's'}
        </span>
        <button onClick={onClose} title="Hide markup" className="ml-auto text-ne-ink-faint hover:text-ne-ink">
          <Icon name="x" size={12} strokeWidth={2} />
        </button>
      </div>

      <div className="flex shrink-0 flex-wrap gap-1.5 border-b border-ne-line-soft px-3 py-2">
        <button
          // Keep the chapter's selection: it's what the comment is on.
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => markup.commentOnSelection()}
          disabled={!canComment}
          title={canComment ? 'Comment on the selected passage (Ctrl+Alt+M)' : 'Select a passage in the chapter first'}
          className="flex items-center gap-1 rounded-md border border-ne-brass/40 bg-ne-brass/10 px-2 py-1 text-[11px] font-semibold text-ne-brass transition-colors hover:bg-ne-brass/20 disabled:cursor-default disabled:border-ne-line disabled:bg-transparent disabled:text-ne-ink-faint"
        >
          <Icon name="plus" size={10} strokeWidth={2.5} />
          Comment
        </button>
        <button
          onClick={markup.commentOnChapter}
          title="A note on the chapter as a whole"
          className="rounded-md border border-ne-line px-2 py-1 text-[11px] text-ne-ink-dim transition-colors hover:border-ne-brass/50 hover:text-ne-ink"
        >
          Chapter note
        </button>
        <button
          onClick={onSend}
          disabled={count === 0}
          title={sendTitle}
          className="ml-auto flex items-center gap-1 rounded-md border border-ne-line px-2 py-1 text-[11px] text-ne-ink-dim transition-colors hover:border-ne-brass/50 hover:text-ne-ink disabled:opacity-40"
        >
          <Icon name="send" size={10} strokeWidth={2} />
          {sendLabel}
        </button>
      </div>

      <div className="min-h-0 flex-1 space-y-2 overflow-y-auto px-3 py-3">
        {draft && (
          <div className="rounded-lg border border-ne-brass/60 bg-ne-brass/10 px-3 py-2.5">
            <div className="mb-1.5 text-[10.5px] text-ne-ink-faint">{draft.quote ? 'New comment' : 'Note on the whole chapter'}</div>
            {draft.quote && <Quote text={draft.quote} />}
            <NoteBox
              initial=""
              placeholder={draft.quote ? 'What about this passage?' : 'What about the chapter?'}
              saveLabel="Add comment"
              onCancel={markup.cancelDraft}
              onSave={(note) => void markup.saveDraft(note)}
            />
          </div>
        )}

        {placed.map((p, i) => (
          <CommentCard key={p.comment.id} placed={p} number={i + 1} active={markup.activeId === p.comment.id} markup={markup} />
        ))}

        {count === 0 && !draft && (
          <p className="px-1 pt-2 text-[12px] leading-relaxed text-ne-ink-faint">
            Select a passage and click Comment (or press Ctrl+Alt+M) to leave a note on it. Comments stay here, through
            edits, until you clear them.
          </p>
        )}
      </div>

      {count > 0 && (
        <div className="flex shrink-0 items-center justify-end gap-2 border-t border-ne-line-soft px-3 py-2 text-[11px]">
          {confirmClear ? (
            <>
              <span className="mr-auto text-ne-ink-dim">Clear all {count}?</span>
              <button onClick={() => setConfirmClear(false)} className="text-ne-ink-faint hover:text-ne-ink">
                Keep them
              </button>
              <button
                onClick={() => {
                  setConfirmClear(false);
                  void markup.clearAll();
                }}
                className="font-semibold text-ne-spark hover:brightness-110"
              >
                Clear all
              </button>
            </>
          ) : (
            <button onClick={() => setConfirmClear(true)} className="text-ne-ink-faint hover:text-ne-ink">
              Clear all…
            </button>
          )}
        </div>
      )}
    </aside>
  );
}
