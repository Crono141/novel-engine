import { structuredPatch } from 'diff';
import { hasLeakedToolCall, suggestsFileChange } from '@domain/fileChangeClaims';
import type { ToolResult } from './ToolExecutor';
import { WRITE_TOOLS } from './tools';

/** How many times one reply is checked (and the agent sent back to finish) at most. */
export const MAX_EDIT_CHECK_ROUNDS = 3;

/** Diff text shown in one check, at most (the agent can Read the file for the rest). */
const MAX_DIFF_CHARS = 16_000;

/**
 * The end-of-reply edit check for local models.
 *
 * Local models sometimes say they changed a chapter when the change never
 * happened: an Edit whose text didn't match, a tool call the server couldn't
 * read, or "Applying now…" followed by nothing. When the agent stops, this
 * shows it exactly what changed in the book's files during the reply (a diff
 * against the files as they were before it) and asks it to finish anything it
 * planned that is missing. The author never has to spot a failed edit or ask
 * again; the check is not saved in the conversation.
 *
 * It runs only when the reply touched a file or suggests it meant to, and at
 * most `MAX_EDIT_CHECK_ROUNDS` times per reply.
 */
export class EditCheck {
  private round = 0;
  private replyText = '';
  private lastText = '';
  private writesSinceCheck = 0;
  private failuresSinceCheck: string[] = [];

  constructor(private readonly changes: () => Promise<{ path: string; before: string | null; after: string | null }[]>) {}

  /** Whether a check has been sent in this reply (later text answers it). */
  get checking(): boolean {
    return this.round > 0;
  }

  /** The text of one model response in this reply. */
  noteText(text: string): void {
    this.replyText += `${text}\n`;
    this.lastText = text;
  }

  /** The result of one tool call. */
  noteToolResult(toolName: string, result: ToolResult): void {
    if (!WRITE_TOOLS.has(toolName)) return;
    if (result.isError) {
      this.failuresSinceCheck.push(`${toolName} ${result.filePath ?? ''}: ${result.content.split('\n')[0]}`.trim());
    } else if (result.isWrite) {
      this.writesSinceCheck++;
    }
  }

  /**
   * Called when the model stops without calling a tool. Returns the check to
   * send (the reply goes on), or null when the reply is finished.
   */
  async next(): Promise<string | null> {
    if (this.round >= MAX_EDIT_CHECK_ROUNDS) return null;
    if (this.round === 0) {
      const attempted = this.writesSinceCheck > 0 || this.failuresSinceCheck.length > 0;
      if (!attempted && !suggestsFileChange(this.replyText)) return null;
    } else {
      // After a check: it edited again (check that too), or it meant to and
      // nothing ran (a garbled call, "applying now…"). Otherwise it confirmed.
      const tried = this.writesSinceCheck > 0 || this.failuresSinceCheck.length > 0;
      if (!tried && !hasLeakedToolCall(this.lastText) && !suggestsFileChange(this.lastText)) return null;
      if (!tried && /all (?:the |of the )?(?:changes|edits)\b[^.]*\b(?:are|is) (?:now )?in\b/i.test(this.lastText)) return null;
    }
    this.round++;
    const message = buildCheckMessage(await this.changes(), this.failuresSinceCheck);
    this.writesSinceCheck = 0;
    this.failuresSinceCheck = [];
    return message;
  }
}

/** The check: what changed in this reply, and what to do about anything missing. */
export function buildCheckMessage(
  changes: { path: string; before: string | null; after: string | null }[],
  failures: string[],
): string {
  const real = changes.filter((c) => c.before !== c.after);
  const lines: string[] = [
    '(Note from Novel Engine, not the author — an automatic check before you finish.)',
    '',
  ];

  if (real.length === 0) {
    lines.push('No book file has changed during this reply. Nothing you wrote or edited has been saved yet.');
  } else {
    lines.push('These are all the changes saved to the book\'s files during this reply:');
    let budget = MAX_DIFF_CHARS;
    for (const change of real) {
      lines.push('', `### \`${change.path}\``);
      const rendered = renderChange(change);
      if (rendered.length > budget) {
        lines.push('(More changes than fit here — Read the file to check the rest.)');
        budget = 0;
        continue;
      }
      budget -= rendered.length;
      lines.push(rendered);
    }
  }

  if (failures.length > 0) {
    lines.push('', `${failures.length} edit${failures.length === 1 ? '' : 's'} failed and changed nothing:`);
    for (const failure of failures.slice(-5)) lines.push(`- ${failure}`);
  }

  lines.push(
    '',
    'Go through every change you made, started, or said you were making in this reply, and find each one above. '
      + 'If any is missing or only partly there, make it now with the Edit tool: Read the file first and copy old_string exactly from it. '
      + 'New text must read as plain prose in the book\'s style — no LaTeX, symbols or notes to the author.',
    'Changes you only suggested for the author to approve do not count; do not make those.',
    'Do not repeat or summarize your earlier reply. When every change is in place, tell the author in one short sentence, '
      + 'for example: "All the changes are in the chapter now."',
  );
  return lines.join('\n');
}

function renderChange(change: { path: string; before: string | null; after: string | null }): string {
  if (change.before === null) {
    const words = (change.after ?? '').split(/\s+/).filter(Boolean).length;
    return `(New file, ${words.toLocaleString()} words.)`;
  }
  if (change.after === null) return '(File deleted.)';
  const patch = structuredPatch(change.path, change.path, change.before, change.after, '', '', { context: 1 });
  const out: string[] = ['```diff'];
  for (const hunk of patch.hunks) {
    out.push(`@@ around line ${hunk.newStart} @@`);
    for (const line of hunk.lines) {
      if (line.startsWith('\\')) continue; // "\ No newline at end of file"
      out.push(line);
    }
  }
  out.push('```');
  return out.join('\n');
}
