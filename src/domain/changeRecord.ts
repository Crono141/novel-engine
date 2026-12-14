/**
 * The change record: what a reply actually did to the book's files, written
 * by the app (not the agent) at the end of the reply and kept with it.
 *
 * Between replies an agent sees only the conversation's words. Without a
 * record, its history holds plans and claims ("Applying the edits now…",
 * "Chapter 2 is now complete") but not which edits ran, which failed, or what
 * text they changed — so it can't tell what it already did from what it only
 * proposed, and goes back to redo old plans. The record gives it (and the
 * author) the facts.
 */

export type RecordedChange =
  /** An edit that ran: `before` was replaced with `after`. */
  | { kind: 'edit'; path: string; before: string; after: string }
  /** A whole file written (`created` when it didn't exist). */
  | { kind: 'write'; path: string; created: boolean; words: number }
  /** A file changed some other way (a shell move or delete). */
  | { kind: 'other'; path: string; tool: string }
  /** A change that was tried and changed nothing. */
  | { kind: 'failed'; path: string; tool: string; before?: string; after?: string; reason: string };

/** How the record starts in a saved reply. */
export const CHANGE_RECORD_HEADING = '**Changes made in this reply**';

const squash = (text: string): string => text.replace(/\s+/g, ' ').trim();

/** A passage shortened for the record: whole when short, otherwise its opening and end. */
export function excerpt(text: string, max = 160): string {
  const flat = squash(text);
  if (flat.length <= max) return flat;
  return `${flat.slice(0, max - 50).trimEnd()} … ${flat.slice(-40).trimStart()}`;
}

const wordCount = (text: string): number => text.split(/\s+/).filter(Boolean).length;

/**
 * Failed changes that were not made good later in the same reply: a failed
 * edit counts as done once a later edit of the same file puts in the same new
 * text, or replaces the same old text (a retry with the passage copied right).
 */
export function unresolvedFailures(changes: RecordedChange[]): Extract<RecordedChange, { kind: 'failed' }>[] {
  return changes.flatMap((change, i) => {
    if (change.kind !== 'failed') return [];
    const later = changes.slice(i + 1);
    const madeGood = later.some((c) =>
      (c.kind === 'edit' && c.path === change.path
        && ((change.after !== undefined && squash(c.after) === squash(change.after))
          || (change.before !== undefined && squash(c.before) === squash(change.before))))
      || (c.kind === 'write' && c.path === change.path));
    return madeGood ? [] : [change];
  });
}

/**
 * The record as it is added to the end of a reply (Markdown), or null when the
 * reply neither changed nor tried to change a file.
 */
export function formatChangeRecord(changes: RecordedChange[]): string | null {
  const done = changes.filter((c) => c.kind !== 'failed');
  const notMade = unresolvedFailures(changes);
  if (done.length === 0 && notMade.length === 0) return null;

  const lines: string[] = [`${CHANGE_RECORD_HEADING} (recorded by Novel Engine)`];
  for (const change of done) {
    if (change.kind === 'edit') {
      const size = `${wordCount(change.before)} → ${wordCount(change.after)} words`;
      lines.push(`- \`${change.path}\`: "${excerpt(change.before)}" → "${excerpt(change.after)}" (${size})`);
    } else if (change.kind === 'write') {
      lines.push(`- \`${change.path}\`: ${change.created ? 'created' : 'rewritten in full'} (${change.words.toLocaleString()} words)`);
    } else if (change.kind === 'other') {
      lines.push(`- \`${change.path}\`: changed (${change.tool})`);
    }
  }
  if (done.length === 0) lines.push('- No file was changed.');
  for (const failure of notMade) {
    const what = failure.before !== undefined ? `replacing "${excerpt(failure.before, 100)}"` : `${failure.tool}`;
    lines.push(`- **Not made** — \`${failure.path}\`: ${what} (${failure.reason})`);
  }
  return lines.join('\n');
}

/** Why a tool result changed nothing, in a few plain words. */
export function failureReason(resultText: string): string {
  const first = resultText.split('\n')[0] ?? '';
  if (/old_string not found/i.test(first)) return "the text it replaces wasn't found in the file";
  if (/appears multiple times/i.test(first)) return 'the text it replaces appears more than once';
  return excerpt(first.replace(/^Error executing \w+:\s*/, ''), 100) || 'it failed';
}
