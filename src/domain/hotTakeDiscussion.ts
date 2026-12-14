/**
 * A hot take is a read followed by a conversation: the first message runs the
 * read (in batches, for local models) and delivers the hot take; every reply
 * after that is a discussion of it with Ghostlight, not another read.
 *
 * The read leaves its working steps in the conversation (the batch prompts,
 * Ghostlight's notes on each batch, the "now deliver your hot take" prompt).
 * The discussion only needs the hot take itself and what was said after it.
 */

/** The request that starts a hot take (the first message of a hot-take conversation). */
export const HOT_TAKE_START_MESSAGE = 'Read the full manuscript and give me your honest reaction.';

/** How the hot take's last step (the synthesis) starts — HotTakeService builds it with this. */
export const HOT_TAKE_SYNTHESIS_OPENING = 'Now deliver your hot take.';

/** The batch-read prompts HotTakeService saves: "Read the manuscript chapters…" / "Read batch 2 of 3 of the manuscript chapters…". */
const BATCH_PROMPT = /^Read (?:the|batch \d+ of \d+ of the) manuscript chapters as a first-time reader/;

type Turn = { role: string; content: string };

/** A prompt the app saved for one of the read's steps (not something the writer wrote). */
export function isHotTakeStepPrompt(message: Turn): boolean {
  return message.role === 'user' && (message.content.startsWith(HOT_TAKE_SYNTHESIS_OPENING) || BATCH_PROMPT.test(message.content));
}

/**
 * The conversation as Ghostlight should see it in a discussion: the opening
 * request, the hot take, and everything said since. Null while there is no
 * finished hot take to discuss yet (the read hasn't run, or stopped before
 * delivering it) — then the next message runs the read.
 */
export function hotTakeDiscussion<M extends Turn>(messages: M[]): M[] | null {
  let lastStep = -1;
  messages.forEach((m, i) => {
    if (isHotTakeStepPrompt(m)) lastStep = i;
  });
  if (lastStep >= 0 && !messages[lastStep].content.startsWith(HOT_TAKE_SYNTHESIS_OPENING)) return null;

  const hotTakeAt = messages.findIndex((m, i) => i > lastStep && m.role === 'assistant');
  if (hotTakeAt < 0) return null;

  const opening = messages[0]?.role === 'user' && !isHotTakeStepPrompt(messages[0]) ? [messages[0]] : [];
  return [...opening, ...messages.slice(hotTakeAt)];
}

/** The finished hot take in a hot-take conversation (null if there isn't one). */
export function deliveredHotTake<M extends Turn>(messages: M[]): string | null {
  const talk = hotTakeDiscussion(messages);
  const hotTake = talk?.find((m) => m.role === 'assistant');
  return hotTake ? hotTake.content : null;
}

/** How the hand-off message starts — the app's own message in the writer's chat. */
export const HOT_TAKE_HANDOFF_OPENING = "**Ghostlight's hot take**";

/**
 * The message that brings a hot take into the writer's chat with Verity: the
 * hot take (quoted), then the request to review it without changing anything
 * and to hold for the author's comments.
 */
export function hotTakeHandoff(hotTake: string): string {
  const quoted = hotTake.trim().split('\n').map((line) => (line ? `> ${line}` : '>')).join('\n');
  return [
    `${HOT_TAKE_HANDOFF_OPENING}: a cold read of the draft as it stands, by a reader who hasn't seen the pitch, outline or our conversations. (Sent by the app.)`,
    '',
    quoted,
    '',
    '---',
    '',
    "Review this hot take as the book's writer. Don't change any files yet.",
    '1. Which points do you agree with? Re-read the passages before you quote them.',
    "2. Which points depend on what I intend for the book (its genre, tone, what it's trying to be)? Ask me about those instead of guessing.",
    '3. Suggest an order for fixing the points you agree with.',
    '',
    'Hold for author comments.',
  ].join('\n');
}
