/**
 * The style check (audit) and fix-up pass Auto Draft runs on each chapter,
 * as they show in the chat: the app posts a label ("[Auto-audit: 04-x]",
 * "[Auto-fix: 3 violations in 04-x]"), then the result — or, when a pass
 * fails, a note saying so. A failed pass gets "Try again", which runs the
 * check again for that chapter (it is not sent to the agent as a message).
 */

/** Whether a style check finds enough to fix. */
export function needsFix(severity: string): boolean {
  return severity === 'moderate' || severity === 'heavy';
}

const CHECK_FAILED = "[Style check didn't finish";
const FIX_FAILED = "[Fix-up didn't finish";

/** The chat note for a style check that failed. */
export function checkFailedNote(chapterSlug: string, reason: string): string {
  return `${CHECK_FAILED} for ${chapterSlug}: ${reason}. Try again runs it again.]`;
}

/** The chat note for a fix-up pass that failed. */
export function fixFailedNote(chapterSlug: string, reason: string): string {
  return `${FIX_FAILED} for ${chapterSlug}: ${reason}. Try again runs the check and fix-up again.]`;
}

/** A note the app left when a check or fix-up failed. */
export function isCheckFailureNote(content: string): boolean {
  const text = content.trim();
  return text.startsWith(CHECK_FAILED) || text.startsWith(FIX_FAILED);
}

/** The chapter an app check label is about, or null for any other message. */
export function chapterCheckLabel(content: string): string | null {
  const text = content.trim();
  const audit = /^\[Auto-audit(?: retry \d+)?: ([^\s\]]+)\]$/.exec(text);
  if (audit) return audit[1];
  const fix = /^\[Auto-fix(?: retry \d+)?: \d+ violations? in ([^\s\]]+)\]$/.exec(text);
  return fix ? fix[1] : null;
}

/** A failure's reason in a few plain words. */
export function checkFailureReason(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  const timedOut = /timed out after (\d+)s/i.exec(message);
  if (timedOut) {
    const s = Number(timedOut[1]);
    return `it timed out after ${s >= 120 ? `${Math.round(s / 60)} minutes` : `${s} seconds`}`;
  }
  if (/not valid JSON|no JSON|could not parse/i.test(message)) return "its reply couldn't be read as a check result";
  const first = message.split('\n')[0].trim();
  return first.length > 120 ? `${first.slice(0, 119)}…` : first || 'it failed';
}
