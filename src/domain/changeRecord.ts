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

import type { TranscriptEntry } from './transcript';

export type RecordedChange =
  /** An edit that ran: `before` was replaced with `after`. */
  | { kind: 'edit'; path: string; before: string; after: string }
  /** A whole file written (`created` when it didn't exist), or text added to its end (`appended`, `words` added). */
  | { kind: 'write'; path: string; created: boolean; words: number; appended?: boolean }
  /** A file changed some other way (a shell move or delete). */
  | { kind: 'other'; path: string; tool: string }
  /** A change that was tried and changed nothing. */
  | { kind: 'failed'; path: string; tool: string; before?: string; after?: string; reason: string };

/** Why a whole-chapter Write was refused (not a failure to retry: the agent should use Edit). */
export const REWRITE_REFUSED_REASON = 'a whole-chapter rewrite was not asked for — changes go through Edit';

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
 * Failed changes the reply didn't make good: a failed edit counts as done
 * when another edit of the same file in this reply puts in the same new text,
 * or replaces the same old text — a retry with the passage copied right, or
 * (an earlier edit) the same change already made, whose repeat then found
 * its old text gone.
 */
export function unresolvedFailures(changes: RecordedChange[]): Extract<RecordedChange, { kind: 'failed' }>[] {
  return changes.flatMap((change, i) => {
    if (change.kind !== 'failed') return [];
    return changes.some((c, j) => j !== i && makesGood(c, change)) ? [] : [change];
  });
}

/**
 * Whether `later` makes good the failed change `failure`: the same file, and
 * the same (or nearly the same) new text, or the same old text — a retry with
 * the passage copied right, even if markup like ** was left off the first time
 * or a little more or less of it was copied.
 * A whole-file write of the same file counts too.
 */
export function makesGood(later: RecordedChange, failure: Extract<RecordedChange, { kind: 'failed' }>): boolean {
  // A garbled call can carry more than the path in file_path ("x.md, new_string: …").
  const samePath = (path: string): boolean => path === failure.path || failure.path.startsWith(`${path},`) || failure.path.startsWith(`${path} `);
  if (later.kind === 'write') return samePath(later.path);
  if (later.kind !== 'edit' || !samePath(later.path)) return false;
  const near = (a: string | undefined, b: string): boolean => a !== undefined && (squash(a) === squash(b) || wordOverlap(a, b) >= 0.9);
  return near(failure.after, later.after) || near(failure.before, later.before);
}

/**
 * How much of the shorter text's words the longer one has (0–1), ignoring
 * case, punctuation and markup — a retry often copies a little more or less
 * of the passage. Texts under five words don't count (too easy to match).
 */
function wordOverlap(a: string, b: string): number {
  const words = (t: string): string[] => t.toLowerCase().match(/[\p{L}\p{N}']+/gu) ?? [];
  const [short, long] = [words(a), words(b)].sort((x, y) => x.length - y.length);
  if (short.length < 5) return 0;
  const counts = new Map<string, number>();
  for (const w of long) counts.set(w, (counts.get(w) ?? 0) + 1);
  let shared = 0;
  for (const w of short) {
    const n = counts.get(w) ?? 0;
    if (n > 0) { shared++; counts.set(w, n - 1); }
  }
  return shared / short.length;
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
      lines.push(`- \`${change.path}\`: ${change.created ? 'created' : change.appended ? 'added to' : 'rewritten in full'} (${change.words.toLocaleString()} words)`);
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

/** Starts the refusal of a change to a file that changed since the agent last read it. */
export const CHANGED_SINCE_READ_PREFIX = 'Change not made:';
/** Starts the refusal of an inexact long Edit to a file the agent hasn't read in this reply. */
export const NOT_READ_PREFIX = "Edit not made: you haven't read";

/** Why a tool result changed nothing, in a few plain words. */
export function failureReason(resultText: string): string {
  const first = resultText.split('\n')[0] ?? '';
  if (first.startsWith(CHANGED_SINCE_READ_PREFIX) && /changed since you last read it/.test(first)) return 'the file had changed since the agent last read it';
  if (first.startsWith(NOT_READ_PREFIX)) return "the agent hadn't read the file first, and its copy of the text was off";
  if (/old_string not found/i.test(first)) return "the text it replaces wasn't found in the file";
  if (/appears multiple times/i.test(first)) return 'the text it replaces appears more than once';
  if (/ENAMETOOLONG|name too long|came through garbled/i.test(first)) return 'the tool call came through garbled';
  return excerpt(first.replace(/^Error executing \w+:\s*/, ''), 100) || 'it failed';
}

/** One landed change in a line short enough for a task list entry. */
export function evidenceLine(change: Exclude<RecordedChange, { kind: 'failed' }>): string {
  const file = change.path.replace(/^chapters\/([^/]+)\/draft\.md$/, '$1').replace(/^source\//, '');
  if (change.kind === 'edit') return `${file}: "${excerpt(change.before, 60)}" → "${excerpt(change.after, 60)}"`;
  if (change.kind === 'write') return `${file}: ${change.created ? 'created' : change.appended ? `${change.words.toLocaleString()} words added` : 'rewritten'}`;
  return `${file}: changed`;
}

/** One tool call from an earlier reply, rebuilt for the history the model is sent. */
export type PastToolCall = { name: string; arguments: Record<string, unknown>; result: string };

/** A message as sent to a provider: an earlier reply can carry the tool calls it made. */
export type HistoryMessage = { role: 'user' | 'assistant'; content: string; toolCalls?: PastToolCall[]; transcript?: TranscriptEntry[] };

/** Whether reply text contains a change list the agent wrote itself (only the app writes the record). */
export function writesOwnChangeList(text: string): boolean {
  return /\*\*Changes made in this reply/i.test(text);
}

/** The note shown when an agent wrote its own change list. */
export function ownChangeListNote(hasRecord: boolean): string {
  return `> **Novel Engine:** The change list above was written by the agent itself, not recorded by the app. ${hasRecord ? 'What actually changed is listed below.' : 'No file was changed in this reply.'}`;
}

const RECORD_START = /^\*\*Changes made in this reply\b/i;
const EDIT_LINE = /^- `([^`]+)`: "(.*)" → "(.*)" \(\d+ → \d+ words\)$/;
const WRITE_LINE = /^- `([^`]+)`: (created|rewritten in full|added to) \(([\d,]+) words\)$/;
const NOT_MADE_LINE = /^- \*\*Not made\*\* — `([^`]+)`: replacing "(.*)" \((.*)\)$/;

/**
 * A saved reply as the model should see it later: its own words, and the
 * edits it made as tool calls (rebuilt from the app's change record). Any
 * change list is taken out of the words — the app's becomes tool calls, one
 * the agent wrote itself is dropped — so the model never sees a change list
 * in its own voice to copy.
 */
export function splitChangeRecord(content: string): { text: string; toolCalls: PastToolCall[] } {
  if (!/Changes made in this reply/i.test(content)) return { text: content, toolCalls: [] };
  const kept: string[] = [];
  const toolCalls: PastToolCall[] = [];
  let inRecord = false;
  let appRecord = false;
  for (const line of content.split('\n')) {
    const bare = line.trim();
    if (RECORD_START.test(bare)) {
      inRecord = true;
      appRecord = /\(recorded by Novel Engine\)\s*$/.test(bare);
      // The rule above the app's record goes with it.
      while (kept.length > 0 && (kept[kept.length - 1].trim() === '' || kept[kept.length - 1].trim() === '---')) kept.pop();
      continue;
    }
    if (inRecord) {
      if (bare.startsWith('- ')) {
        if (!appRecord) continue;
        const edit = EDIT_LINE.exec(bare);
        const write = WRITE_LINE.exec(bare);
        const notMade = NOT_MADE_LINE.exec(bare);
        if (edit) {
          toolCalls.push({ name: 'Edit', arguments: { file_path: edit[1], old_string: edit[2], new_string: edit[3] }, result: `Successfully edited ${edit[1]}` });
        } else if (write) {
          toolCalls.push({
            name: 'Write',
            arguments: { file_path: write[1], content: `(${write[3]} words — not repeated here)`, ...(write[2] === 'added to' ? { append: true } : {}) },
            result: `Successfully wrote ${write[1]}`,
          });
        } else if (notMade) {
          toolCalls.push({ name: 'Edit', arguments: { file_path: notMade[1], old_string: notMade[2], new_string: '…' }, result: `Edit failed: ${notMade[3]}` });
        }
        continue;
      }
      if (bare === '') continue;
      inRecord = false;
    }
    kept.push(line);
  }
  return { text: kept.join('\n').trimEnd(), toolCalls };
}
