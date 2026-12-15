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
  /\b(?:I(?:'ve| have)(?:\s+(?:now|just|also|already))?|(?:it|this|that|they|these|the(?:\s+\w+){1,3})\s+(?:has|have) been|(?:is|are) now)\s+(?:\w+\s+){0,2}?(?:written|updated|saved|added|applied|committed|integrated|inserted|replaced|revised|rewritten|appended|edited|changed|incorporated|transformed|reworked|woven|finalized|polished|restructured|removed|deleted|merged|implemented|made the (?:changes?|edits?))\b/i;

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

/**
 * "Applying these edits now…", "I'm making the changes", "I will now edit…" —
 * the agent says it is changing the book right now. Questions and offers
 * ("Shall I apply…?", "If you approve, I will…") are not announcements.
 */
const ANNOUNCE =
  /\b(?:applying|(?:I'?m|I am) (?:now )?(?:applying|making|editing|updating|rewriting|weaving|adding|inserting)|I(?:'ll| will) now (?:apply|make|edit|update|rewrite|weave|add|insert|use the (?:Edit|Write) tool)|(?:let me|now I'?ll) (?:apply|make|edit|update))\b/i;
const OFFER = /\?|\bif you\b|\bonce you\b|\bwould you\b|\bshall I\b|\bdo you want\b|\blet me know\b|\bwhen you\b/i;

/** True when the reply says it is making a change right now (not offering to). */
export function announcesFileChange(text: string): boolean {
  return sentences(text).some((s) => ANNOUNCE.test(s) && !OFFER.test(s));
}

/**
 * Fragments of a tool call the model wrote as text instead of calling the
 * tool (the server could not read it, so nothing ran). Gemma's markers are
 * `<|tool_call>` … `<tool_call|>`; others use `<tool_call>` tags.
 */
const LEAKED_TOOL_CALL = /<\|?\/?tool_call\|?>|<\|tool_response>|<tool_response\|>|\bcall:(?:Edit|Write)\{/;

/** True when the text holds a tool call that never ran. */
export function hasLeakedToolCall(text: string): boolean {
  return LEAKED_TOOL_CALL.test(text);
}

/** Removes leaked tool-call markers from text shown to the author. */
export function stripLeakedToolCallMarkers(text: string): string {
  return text
    .replace(/<\|?\/?(?:tool_call|tool_response|channel)\|?>/g, '')
    // Gemma's quote token inside a garbled call.
    .replace(/<\|"\|>/g, '"');
}

/**
 * Does the reply suggest the agent meant to change a file in this turn —
 * says it did (in any wording, even without naming the file), says it is
 * doing so now, or left a tool call that never ran? Used to decide whether
 * to check the turn's edits; looser than `claimsFileChange`, because a check
 * that finds nothing missing costs one short request.
 */
export function suggestsFileChange(text: string): boolean {
  if (hasLeakedToolCall(text) || announcesFileChange(text)) return true;
  const ownWords = text
    .replace(/```[\s\S]*?```/g, ' ')
    .split('\n')
    .filter((line) => !line.trimStart().startsWith('>'))
    .join('\n');
  return sentences(ownWords).some((s) => CLAIM.test(s));
}
