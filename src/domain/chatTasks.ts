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
  /** Finished before the current list started: shown under "Earlier", left out of the agent's list. */
  archived: boolean;
  createdAt: string;
  updatedAt: string;
};

/** What the author can change about an entry from the list. */
export type ChatTaskEdit = { text?: string; status?: ChatTaskStatus; note?: string | null };

/** How the list appears in the agent's instructions (the app's, not the agent's own words). */
export const TASK_LIST_HEADING = '## Task list for this chat (kept by Novel Engine)';

/** What landed for a done entry, kept short: the first few changes and a count of the rest. */
function landedSummary(evidence: string[]): string {
  const shown = evidence.slice(0, MAX_LANDED_SHOWN).join('; ');
  return evidence.length > MAX_LANDED_SHOWN ? `${shown} (+${evidence.length - MAX_LANDED_SHOWN} more)` : shown;
}

/** Changes listed per done entry in the agent's instructions. */
const MAX_LANDED_SHOWN = 3;

/** Done entries shown in full in the agent's instructions; older ones are summed up. */
const MAX_DONE_SHOWN = 12;

/**
 * A done entry's note as the agent sees it: its own words, without the app's
 * "didn't land: …" list (that is for the author — the agent saw those results
 * when they happened, and a long list of failures on a finished entry only
 * pulls it back to work that is done).
 */
function agentsNote(note: string | null): string | null {
  const own = (note ?? '').replace(/(?:^|\s—\s)didn't land: [\s\S]*$/, '').trim();
  return own || null;
}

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
    // A long list: older done entries are summed up, so the list stays short in every turn.
    const doneIdx = tasks.map((t, i) => (t.status === 'done' ? i : -1)).filter((i) => i >= 0);
    const folded = new Set(doneIdx.slice(0, Math.max(0, doneIdx.length - MAX_DONE_SHOWN)));
    if (folded.size > 0) lines.push(`(${folded.size} earlier entr${folded.size === 1 ? 'y is' : 'ies are'} done and not shown: ${[...folded].map((i) => i + 1).join(', ')}.)`);
    tasks.forEach((task, i) => {
      if (folded.has(i)) return;
      let line = `${i + 1}. ${MARK[task.status]} ${task.text}`;
      if (task.status === 'done') {
        // What landed is in the replies themselves; here a done is just done.
        line += task.evidence.length > 0 ? ' — done' : ' — marked done, but no change was recorded';
      } else if (task.status === 'dropped') {
        line += ` — dropped${task.createdBy === 'author' || task.note ? ' by the author' : ''}${task.note ? ` (${task.note})` : ''}; do not do it`;
      } else if (task.status === 'in-progress') {
        line += task.evidence.length > 0 ? ` — in progress; landed so far: ${landedSummary(task.evidence)}` : ' — in progress';
      }
      const note = task.status === 'done' ? agentsNote(task.note) : null;
      if (note) line += ` (note: ${note})`;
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
      'How the list is used. If the author wants to plan or discuss ("let\'s plan…", "what would you change…", ideas, questions), answer in your reply — '
        + 'propose the steps there — and leave the list and the files alone. '
        + 'When the author asks you to make changes (a direct request like "tighten chapter 2", or "go" after you planned together), first put the steps on the list with TaskAdd: '
        + 'the plan you agreed (leave out anything the author turned down), or your breakdown of the request — one entry per concrete change or small group of changes; '
        + 'for a pass over the whole manuscript, list and work one chapter at a time. Then work through the entries one at a time without waiting: '
        + 'TaskUpdate "in-progress", make the change with Edit, TaskUpdate "done". Add entries when you find more that needs doing. '
        + 'Every change belongs to an entry in progress: TaskAdd and TaskUpdate come before the Edit — a change made with no entry in progress gets an entry of its own from the app. '
        + 'An entry counts as done only once its change has landed (the app attaches what changed); never redo an entry that is already done, and skip entries the author crossed out. '
        + 'Change an existing chapter with Edit, one call per change; never write a whole chapter back unless the author asks for a full rewrite. '
        + 'Don\'t write task lists or change lists in your replies; the list is here.',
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
  /** The current list (entries under "Earlier" are left out). */
  list(): ChatTask[];
  add(texts: string[]): ChatTask[];
  /** A new list starts: finished entries (done or crossed out) move to "Earlier"; unfinished ones stay. */
  startNewList(): void;
  /** Change entry `number` (1-based, as on the list). Null when there is no such entry. */
  update(number: number, change: { status: ChatTaskStatus; note?: string; evidence?: string[] }): ChatTask | null;
}

/** The list as a task tool's result shows it to the agent (numbers, marks, text). */
export function taskListLines(tasks: ChatTask[]): string {
  if (tasks.length === 0) return '(The list is empty.)';
  return tasks.map((t, i) => `${i + 1}. ${MARK[t.status]} ${t.text}`).join('\n');
}

/** Whether the author's message asks for a full rewrite (so an existing chapter may be written back whole). */
export function asksForRewrite(message: string): boolean {
  return /\bre-?draft\b|\bfrom scratch\b|\bre-?write\s+(?:(?:the|this|that)\s+)?(?:whole\s+|entire\s+)?chapter\b|\bre-?write\s+(?:ch(?:apter)?\.?\s*)?\d+\b|\bstart (?:the chapter |it )?over\b/i.test(message);
}
