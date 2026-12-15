import { useCallback, useEffect, useRef, useState } from 'react';
import type { ChatTask } from '@domain/chatTasks';
import { useChatStore } from '../../stores/chatStore';

/**
 * The chat's task list, pinned above the message box. The app keeps it; the
 * agent changes it through its task tools and the author right here — add,
 * reword, tick, cross out, restore. Entries are never deleted.
 */
export function ChatTaskList({ conversationId }: { conversationId: string }): React.ReactElement {
  const [tasks, setTasks] = useState<ChatTask[]>([]);
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState('');
  const [editing, setEditing] = useState<{ id: string; text: string } | null>(null);
  /** Done entries whose list of landed changes is open. */
  const [shown, setShown] = useState<Set<string>>(new Set());
  const [showEarlier, setShowEarlier] = useState(false);
  const toggleShown = (id: string): void =>
    setShown((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const isStreaming = useChatStore((s) => s.isStreaming);
  const seenCount = useRef(0);

  const load = useCallback(async () => {
    const next = await window.novelEngine.tasks.list(conversationId);
    setTasks(next);
    // Open the list when entries appear (the agent added some, or another chat's list was empty).
    if (next.length > seenCount.current) setOpen(true);
    seenCount.current = next.length;
  }, [conversationId]);

  useEffect(() => {
    seenCount.current = 0;
    setOpen(false);
    setEditing(null);
    void load();
  }, [load]);

  // The agent changes the list during a reply: follow it while one runs, and once it ends.
  useEffect(() => {
    void load();
    if (!isStreaming) return;
    const timer = setInterval(() => void load(), 2500);
    return () => clearInterval(timer);
  }, [isStreaming, load]);

  const update = async (id: string, edit: Parameters<typeof window.novelEngine.tasks.update>[1]): Promise<void> => {
    await window.novelEngine.tasks.update(id, edit);
    await load();
  };

  const add = async (): Promise<void> => {
    const text = draft.trim();
    if (!text) return;
    setDraft('');
    await window.novelEngine.tasks.add(conversationId, text);
    await load();
  };

  const saveEdit = async (): Promise<void> => {
    if (!editing) return;
    const { id, text } = editing;
    setEditing(null);
    if (text.trim()) await update(id, { text });
  };

  // The current list, and what was finished before it started ("Earlier": kept, out of the way).
  const current = tasks.filter((t) => !t.archived);
  const earlier = tasks.filter((t) => t.archived);
  const openCount = current.filter((t) => t.status === 'open' || t.status === 'in-progress').length;
  const doneCount = current.filter((t) => t.status === 'done').length;

  const landedToggle = (task: ChatTask, label: 'landed' | 'so far'): React.ReactElement => (
    <div className="mt-0.5 text-[11px] text-ne-ink-faint">
      <button type="button" onClick={() => toggleShown(task.id)} aria-expanded={shown.has(task.id)} className="hover:text-ne-ink">
        ✓ {task.evidence.length === 1 ? '1 change' : `${task.evidence.length} changes`} {label} {shown.has(task.id) ? '▾' : '▸'}
      </button>
      {shown.has(task.id) && (
        <ul className="mt-0.5 max-h-40 space-y-0.5 overflow-y-auto border-l border-ne-line-soft pl-2">
          {task.evidence.map((line, n) => <li key={n}>{line}</li>)}
        </ul>
      )}
    </div>
  );

  return (
    <div className="mb-2 rounded-lg border border-ne-line bg-ne-bg1/60 text-xs" data-testid="chat-task-list">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-ne-ink-dim hover:text-ne-ink"
      >
        <span className={`inline-block transition-transform ${open ? 'rotate-90' : ''}`} aria-hidden="true">›</span>
        <span className="font-semibold text-ne-ink">Tasks</span>
        <span>{current.length === 0 ? (earlier.length > 0 ? 'nothing open' : 'none yet') : `${openCount} to do · ${doneCount} done`}</span>
      </button>
      {open && (
        <div className="max-h-56 overflow-y-auto border-t border-ne-line-soft px-3 py-2">
          <ul className="space-y-1.5">
            {current.map((task, i) => {
              const done = task.status === 'done';
              const dropped = task.status === 'dropped';
              return (
                <li key={task.id} className="group flex items-start gap-2">
                  <input
                    type="checkbox"
                    className="mt-0.5 shrink-0"
                    checked={done}
                    disabled={dropped}
                    aria-label={`${done ? 'Reopen' : 'Mark done'}: ${task.text}`}
                    onChange={() => void update(task.id, { status: done ? 'open' : 'done' })}
                  />
                  <div className="min-w-0 flex-1">
                    {editing?.id === task.id ? (
                      <input
                        autoFocus
                        value={editing.text}
                        aria-label="Edit task"
                        onChange={(e) => setEditing({ id: task.id, text: e.target.value })}
                        onBlur={() => void saveEdit()}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') void saveEdit();
                          if (e.key === 'Escape') setEditing(null);
                        }}
                        className="w-full rounded border border-ne-line bg-ne-bg0 px-1.5 py-0.5 text-ne-ink"
                      />
                    ) : (
                      <span
                        role="button"
                        tabIndex={0}
                        title="Click to reword"
                        onClick={() => !dropped && setEditing({ id: task.id, text: task.text })}
                        onKeyDown={(e) => e.key === 'Enter' && !dropped && setEditing({ id: task.id, text: task.text })}
                        className={`cursor-text ${dropped ? 'text-ne-ink-faint line-through' : done ? 'text-ne-ink-dim' : 'text-ne-ink'}`}
                      >
                        <span className="text-ne-ink-faint">{i + 1}.</span> {task.text}
                      </span>
                    )}
                    {task.status === 'in-progress' && <span className="ml-1.5 rounded bg-blue-500/15 px-1 text-[10px] text-blue-500">working</span>}
                    {(done || task.status === 'in-progress') && task.evidence.length > 0 && landedToggle(task, done ? 'landed' : 'so far')}
                    {done && task.evidence.length === 0 && task.createdBy === 'agent' && (
                      <p className="mt-0.5 text-[11px] text-amber-600 dark:text-amber-400">Marked done, but no change was recorded</p>
                    )}
                    {task.note && <p className="mt-0.5 text-[11px] italic text-ne-ink-faint">{task.note}</p>}
                  </div>
                  <button
                    type="button"
                    onClick={() => void update(task.id, { status: dropped ? 'open' : 'dropped' })}
                    className="shrink-0 rounded px-1 text-ne-ink-faint opacity-60 hover:text-ne-ink group-hover:opacity-100"
                    title={dropped ? 'Restore this entry' : 'Cross out (the agent will leave it)'}
                    aria-label={`${dropped ? 'Restore' : 'Cross out'}: ${task.text}`}
                  >
                    {dropped ? '↺' : '✕'}
                  </button>
                </li>
              );
            })}
          </ul>
          <input
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                void add();
              }
            }}
            placeholder="Add a task…"
            aria-label="Add a task"
            className="mt-2 w-full rounded border border-ne-line bg-ne-bg0 px-2 py-1 text-ne-ink placeholder-ne-ink-faint"
          />
          {earlier.length > 0 && (
            <div className="mt-2 border-t border-ne-line-soft pt-1.5">
              <button
                type="button"
                onClick={() => setShowEarlier((v) => !v)}
                aria-expanded={showEarlier}
                className="text-[11px] text-ne-ink-faint hover:text-ne-ink"
              >
                Earlier · {earlier.length} finished {showEarlier ? '▾' : '▸'}
              </button>
              {showEarlier && (
                <ul className="mt-1 space-y-1">
                  {earlier.map((task) => (
                    <li key={task.id} className="text-ne-ink-faint">
                      <span className={task.status === 'dropped' ? 'line-through' : ''}>{task.status === 'done' ? '✓ ' : ''}{task.text}</span>
                      {task.status === 'done' && task.evidence.length > 0 && landedToggle(task, 'landed')}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
