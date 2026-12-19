import { hasLeakedToolCall } from '@domain/fileChangeClaims';
import { REWRITE_REFUSED_REASON, excerpt, unresolvedFailures, type RecordedChange } from '@domain/changeRecord';

/** How many times one reply is checked (and the agent sent back to retry) at most. */
export const MAX_EDIT_CHECK_ROUNDS = 3;

/**
 * The end-of-reply edit check for local models.
 *
 * Local models sometimes try an edit that doesn't land: an Edit whose text
 * doesn't match the file, or a tool call written out as text that never ran.
 * When the agent stops with such a failure still outstanding, this lists
 * exactly those failed changes and asks it to retry them — nothing else. It
 * never reads the reply's wording for plans or promises (a plan is not a job
 * list; what the author asked for is between them and the agent), and what
 * still didn't land ends up in the reply's change record as "Not made".
 *
 * At most `MAX_EDIT_CHECK_ROUNDS` checks per reply; it stops early when the
 * agent makes no new attempt after a check.
 */
export class EditCheck {
  private round = 0;
  private lastText = '';
  private lastFailures = '';
  private reminded = false;

  constructor(
    private readonly record: () => RecordedChange[],
    /** Task-list entries still marked in progress (the author's turns with a task list). */
    private readonly openEntries: () => OpenEntry[] = () => [],
  ) {}

  /** Whether a check has been sent in this reply (later text answers it). */
  get checking(): boolean {
    return this.round > 0 || this.reminded;
  }

  /** The text of one model response in this reply. */
  noteText(text: string): void {
    this.lastText = text;
  }

  /**
   * Called when the model stops without calling a tool. Returns the check to
   * send (the reply goes on), or null when the reply is finished.
   */
  async next(): Promise<string | null> {
    const open = this.openEntries();
    if (this.round < MAX_EDIT_CHECK_ROUNDS) {
      // A refused whole-chapter Write isn't retried here: the refusal already told the agent to use Edit.
      const failures = unresolvedFailures(this.record()).filter((f) => f.reason !== REWRITE_REFUSED_REASON);
      const garbled = hasLeakedToolCall(this.lastText);
      // After a check, the same failures and no new attempt: it has stopped trying.
      const key = JSON.stringify(failures);
      const stalled = this.round > 0 && !garbled && key === this.lastFailures;
      if ((failures.length > 0 || garbled) && !stalled) {
        this.lastFailures = key;
        this.round++;
        return buildCheckMessage(failures, garbled, open);
      }
    }
    // The reply is ending with entries still marked in progress: once, ask the agent to close them out.
    if (open.length > 0 && !this.reminded) {
      this.reminded = true;
      return openEntriesMessage(open);
    }
    return null;
  }
}

/** The check: the changes that didn't land, and what to do about them. */
export function buildCheckMessage(
  failures: Extract<RecordedChange, { kind: 'failed' }>[],
  garbled: boolean,
  open: OpenEntry[] = [],
): string {
  const lines: string[] = ['(Note from Novel Engine, not the author — an automatic check before you finish.)', ''];
  if (failures.length > 0) {
    lines.push(`${failures.length === 1 ? 'One change' : `${failures.length} changes`} you tried in this reply did not change the file:`);
    for (const failure of failures) {
      const what = failure.before !== undefined ? `replacing "${excerpt(failure.before, 200)}"` : failure.tool;
      lines.push(`- \`${failure.path}\`: ${what} — ${failure.reason}`);
    }
  }
  if (garbled) {
    if (failures.length > 0) lines.push('');
    lines.push('Your last message has a tool call written out as text, so it did not run.');
  }
  lines.push(
    '',
    'If these changes are still meant to be made, make them now: Read the file first and copy old_string exactly from it. '
      + 'New text must read as plain prose in the book\'s style — no LaTeX, symbols or notes to the author.',
    'Retry only the changes listed here. Every other change you made in this reply landed: do not redo it, and do not start your plan over. '
      + 'Make no other changes, and do not repeat or summarize your earlier reply. When you are done, say so in one short sentence.',
  );
  if (open.length > 0) lines.push('', openEntriesLine(open));
  return lines.join('\n');
}

/** Unfinished work on the task list: its number, its text, and whether it was started (in progress). */
export type OpenEntry = { number: number; text: string; started?: boolean };

function openEntriesLine(open: OpenEntry[]): string {
  const name = (e: OpenEntry): string => `entry ${e.number} ("${e.text}")`;
  const started = open.filter((e) => e.started !== false);
  const waiting = open.filter((e) => e.started === false);
  const lines: string[] = [];
  if (started.length > 0) {
    lines.push(`On the task list, ${started.map(name).join(', ')} ${started.length === 1 ? 'is' : 'are'} still marked in progress: `
      + 'if the work is finished, mark it done with TaskUpdate; if not, finish it first, then mark it done.');
  }
  if (waiting.length > 0) {
    lines.push(`You added ${waiting.map(name).join(', ')} in this reply but haven't started ${waiting.length === 1 ? 'it' : 'them'}: `
      + 'work through them now (in progress, Edit, done), or tell the author why you are leaving them.');
  }
  return lines.join(' ');
}

/** Sent once when a reply would end with task-list entries still in progress. */
export function openEntriesMessage(open: OpenEntry[]): string {
  return [
    '(Note from Novel Engine, not the author — an automatic check before you finish.)',
    '',
    openEntriesLine(open),
    'Do not repeat or summarize your earlier reply; when the list is up to date, say so in one short sentence.',
  ].join('\n');
}
