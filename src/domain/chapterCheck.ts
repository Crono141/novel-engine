/**
 * The style check (audit) and fix-up pass Auto Draft runs on each chapter,
 * as they show in the chat: the app posts a label ("[Auto-audit: 04-x]",
 * "[Auto-fix: 3 violations in 04-x]"), then the result — or, when a pass
 * fails, a note saying so. A failed pass gets "Try again", which runs the
 * check again for that chapter and lists the findings — nothing is fixed until
 * the author says what to fix (it is not sent to the agent as a message).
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
  return `${FIX_FAILED} for ${chapterSlug}: ${reason}. Try again runs the check again and lists what it finds.]`;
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
  if (/kept thinking/i.test(message)) return 'it kept thinking without writing the report';
  if (/closed the connection|dropped the connection/i.test(message)) return 'the model server closed the connection partway through';
  if (/not reachable|ECONNREFUSED/i.test(message)) return "the model server couldn't be reached";
  if (/timed out while processing|stopped responding/i.test(message)) return 'the model server stopped responding';
  const first = message.split('\n')[0].trim();
  return first.length > 120 ? `${first.slice(0, 119)}…` : first || 'it failed';
}

// ── Style check from the chat (a report the author reviews; nothing is changed) ──

/** The label posted when the author runs a style check from the chat. */
export function styleCheckLabel(chapterSlug: string): string {
  return `[Style check: ${chapterSlug}]`;
}

/** The chapter a style-check label is about, or null for any other message. */
export function styleCheckChapter(content: string): string | null {
  const m = /^\[Style check: ([^\s\]]+)\]$/.exec(content.trim());
  return m ? m[1] : null;
}

const TYPE_NAMES: Record<string, string> = {
  'editorial-narration': 'Editorial narration',
  'flagged-phrase': 'Flagged phrase',
  'anti-pattern': 'Banned pattern',
  'voice-drift': 'Voice drift',
  'continuity-error': 'Continuity',
};

type Finding = { type?: string; location?: string; quote?: string; phrase?: string; reason?: string; pattern?: string };

/** The style check's findings as a numbered list for the author, saved in the chat. */
export function formatStyleCheck(
  chapterSlug: string,
  result: { violations: Finding[]; summary: { total: number; severity: string } },
  model: string,
): string {
  const findings = result.violations ?? [];
  const head = `**Style check — ${chapterSlug}** (run by Novel Engine on ${model})`;
  if (findings.length === 0) return `${head}\n\nNo findings: the chapter reads clean against the voice profile and the banned-pattern list.`;
  const counts = new Map<string, number>();
  const kindOf = (f: Finding): string => TYPE_NAMES[f.type ?? ''] ?? f.type ?? 'Finding';
  for (const f of findings) counts.set(kindOf(f), (counts.get(kindOf(f)) ?? 0) + 1);
  const lines = [
    head,
    '',
    `${findings.length} finding${findings.length === 1 ? '' : 's'} (${result.summary.severity}): ${[...counts].map(([k, n]) => `${k.toLowerCase()} ${n}`).join(', ')}.`,
    '',
  ];
  findings.forEach((f, i) => {
    const kind = kindOf(f);
    const pattern = f.type === 'anti-pattern' && f.pattern ? ` (${f.pattern})` : '';
    const where = f.location ? ` · ${f.location}` : '';
    const quoted = f.quote ?? f.phrase;
    const quote = quoted ? ` — "${String(quoted).replace(/\s+/g, ' ').trim()}"` : '';
    const reason = f.reason ? ` — ${f.reason.replace(/\s+/g, ' ').trim()}` : '';
    lines.push(`${i + 1}. **${kind}${pattern}**${where}${quote}${reason}`);
  });
  lines.push('', 'Nothing has been changed. Tell me which to fix — for example "fix all of them", "fix all except 3 and 12", or "skip the voice-drift ones".');
  return lines.join('\n');
}
