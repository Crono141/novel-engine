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

  constructor(private readonly record: () => RecordedChange[]) {}

  /** Whether a check has been sent in this reply (later text answers it). */
  get checking(): boolean {
    return this.round > 0;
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
    if (this.round >= MAX_EDIT_CHECK_ROUNDS) return null;
    // A refused whole-chapter Write isn't retried here: the refusal already told the agent to use Edit.
    const failures = unresolvedFailures(this.record()).filter((f) => f.reason !== REWRITE_REFUSED_REASON);
    const garbled = hasLeakedToolCall(this.lastText);
    if (failures.length === 0 && !garbled) return null;
    // After a check, the same failures and no new attempt: it has stopped trying.
    const key = JSON.stringify(failures);
    if (this.round > 0 && !garbled && key === this.lastFailures) return null;
    this.lastFailures = key;
    this.round++;
    return buildCheckMessage(failures, garbled);
  }
}

/** The check: the changes that didn't land, and what to do about them. */
export function buildCheckMessage(
  failures: Extract<RecordedChange, { kind: 'failed' }>[],
  garbled: boolean,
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
    'Make no other changes, and do not repeat or summarize your earlier reply. When you are done, say so in one short sentence.',
  );
  return lines.join('\n');
}
