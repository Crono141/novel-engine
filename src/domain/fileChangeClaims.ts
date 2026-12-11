/**
 * Does an agent's reply say it changed a book file?
 *
 * Local models sometimes print a revised passage and say "I have updated
 * chapters/03/draft.md" without ever calling Write or Edit. After a turn in
 * which no file changed, a reply that claims otherwise gets a note from Novel
 * Engine. This only has to recognise the claim, and must not fire on story
 * prose (the books are often in first person: "I have written to her").
 */

/** "I have updated", "I've now added", "has been saved", "is now revised"… */
const CLAIM =
  /\b(?:I(?:'ve| have)(?:\s+(?:now|just|also|already))?|(?:it|this|that|they|these|the(?:\s+\w+){1,3})\s+(?:has|have) been|(?:is|are) now)\s+(?:\w+\s+){0,2}?(?:written|updated|saved|added|applied|committed|integrated|inserted|replaced|revised|rewritten|appended|edited|changed|incorporated|made the (?:changes?|edits?))\b/i;

/** Something that is clearly a book file or document, not part of the story. */
const FILE_REFERENCE =
  /`[^`\n]*\.(?:md|json|txt)`|\b[\w./-]+\.(?:md|json)\b|\b(?:draft|file|chapter|story bible|bible|ledger|motif ledger|outline|scene outline|manuscript|document|notes|voice profile|story plan)\b/i;

/** Split into sentences (and lines), keeping it simple. */
function sentences(text: string): string[] {
  return text.split(/(?<=[.!?])\s+|\n+/);
}

/**
 * True when the reply says (in its own voice, not in a quoted passage) that
 * it wrote or changed a book file.
 */
export function claimsFileChange(text: string): boolean {
  // Quoted passages (blockquotes, code blocks) are the story or examples, not claims.
  const ownWords = text
    .replace(/```[\s\S]*?```/g, ' ')
    .split('\n')
    .filter((line) => !line.trimStart().startsWith('>'))
    .join('\n');
  return sentences(ownWords).some((s) => CLAIM.test(s) && FILE_REFERENCE.test(s));
}

/** The note Novel Engine adds when a reply claims a change no tool made. */
export const NO_FILES_CHANGED_NOTE =
  'No files were changed in this turn. The reply above describes a change, but no Write or Edit call succeeded — ' +
  'ask the agent to make the change with its tools.';
