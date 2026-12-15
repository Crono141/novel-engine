/**
 * Chat task lists: one list per chat, kept by the app — not in the
 * conversation. The agent changes it only through its task tools, the author
 * through the list itself; entries are crossed out (dropped), never deleted.
 *
 * A plan written in a reply is just words, and an agent reading its own
 * earlier replies can't tell a plan from work it did ("trust me bro"). The
 * list holds the state instead: what's open, what's being worked on, what's
 * done — and a "done" carries the edits that actually landed when it was
 * marked, so a done with no change behind it shows as such.
 */

export type ChatTaskStatus = 'open' | 'in-progress' | 'done' | 'dropped';

export type ChatTask = {
  id: string;
  conversationId: string;
  /** Order in the list (new entries go to the end). */
  position: number;
  text: string;
  status: ChatTaskStatus;
  /** Who added the entry. */
  createdBy: 'agent' | 'author';
  /** A short note — the agent's when it marks done, or the author's reason for dropping. */
  note: string | null;
  /** The edits that landed in the reply that marked it done (from the change record), as one-line summaries. */
  evidence: string[];
  createdAt: string;
  updatedAt: string;
};

/** What the author can change about an entry from the list. */
export type ChatTaskEdit = { text?: string; status?: ChatTaskStatus; note?: string | null };

/** How the list appears in the agent's instructions (the app's, not the agent's own words). */
export const TASK_LIST_HEADING = '## Task list for this chat (kept by Novel Engine)';

const MARK: Record<ChatTaskStatus, string> = { open: '[ ]', 'in-progress': '[>]', done: '[x]', dropped: '[-]' };

/**
 * The list for the agent's instructions: every entry with its number and
 * state, what landed for done entries, and how to use the task tools.
 */
export function formatTaskListForAgent(tasks: ChatTask[], canUseTools: boolean): string {
  const lines: string[] = [TASK_LIST_HEADING, ''];
  if (tasks.length === 0) {
    lines.push('(The list is empty.)');
  } else {
    tasks.forEach((task, i) => {
      let line = `${i + 1}. ${MARK[task.status]} ${task.text}`;
      if (task.status === 'done') {
        line += task.evidence.length > 0 ? ` — done; landed: ${task.evidence.join('; ')}` : ' — marked done, but no change was recorded';
      } else if (task.status === 'dropped') {
        line += ` — dropped${task.createdBy === 'author' || task.note ? ' by the author' : ''}${task.note ? ` (${task.note})` : ''}; do not do it`;
      } else if (task.status === 'in-progress') {
        line += ' — in progress';
      }
      if (task.note && task.status === 'done') line += ` (note: ${task.note})`;
      lines.push(line);
    });
  }
  lines.push(
    '',
    '[ ] open · [>] in progress · [x] done · [-] dropped. This list — not your earlier replies — is what is planned and what is done. '
      + 'The author can edit it too: follow it as it stands now.',
  );
  if (canUseTools) {
    lines.push(
      'When you and the author agree on changes to make, add them with TaskAdd (one entry per change). '
        + 'When you start one, mark it with TaskUpdate status "in-progress"; make the change with Edit or Write; then mark it "done". '
        + 'An entry counts as done only once its edit has landed — the app attaches what changed. Never mark something done that you did not just change, '
        + 'and never redo an entry that is already done. Don\'t write task lists or change lists in your replies; the list is here.',
    );
  }
  return lines.join('\n');
}

/** Status changes an agent may make with TaskUpdate (dropping is the author's call). */
export const AGENT_TASK_STATUSES: ChatTaskStatus[] = ['open', 'in-progress', 'done'];

export function isChatTaskStatus(value: unknown): value is ChatTaskStatus {
  return value === 'open' || value === 'in-progress' || value === 'done' || value === 'dropped';
}

/**
 * The chat's task list as the agent's task tools see it during one reply
 * (the app keeps the list; this is the reply's handle on it).
 */
export interface ChatTaskHost {
  list(): ChatTask[];
  add(texts: string[]): ChatTask[];
  /** Change entry `number` (1-based, as on the list). Null when there is no such entry. */
  update(number: number, change: { status: ChatTaskStatus; note?: string; evidence?: string[] }): ChatTask | null;
}

/** The list as a task tool's result shows it to the agent (numbers, marks, text). */
export function taskListLines(tasks: ChatTask[]): string {
  if (tasks.length === 0) return '(The list is empty.)';
  return tasks.map((t, i) => `${i + 1}. ${MARK[t.status]} ${t.text}`).join('\n');
}
