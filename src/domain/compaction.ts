/**
 * Conversation compaction: when a conversation no longer fits the room the
 * model has for it, the older messages are folded into a written summary
 * instead of being dropped. The agent then sees the summary plus the recent
 * messages; the writer still sees the whole conversation.
 *
 * After compacting, the summary and the recent messages kept word for word
 * take about a fifth of the room, so there's plenty of space before the next
 * compaction.
 */

/** The summary of a conversation's earlier messages (the latest one is used). */
export type ConversationSummary = {
  id: string;
  conversationId: string;
  /** The last message the summary covers; later messages are sent as they are. */
  coversThroughMessageId: string;
  /** How many messages it covers in all (for the chat's divider). */
  messagesCovered: number;
  content: string;
  /** The model that wrote it. */
  model: string;
  createdAt: string;
};

/** Share of the conversation room kept as recent messages, word for word, after compacting. */
export const COMPACT_KEEP_FRACTION = 0.14;
/** Share of the conversation room for the summary itself. */
export const COMPACT_SUMMARY_FRACTION = 0.06;
export const SUMMARY_MIN_TOKENS = 600;
/** Below this much room for the conversation, a summary can't help (it wouldn't fit with anything else). */
export const COMPACT_MIN_ROOM_TOKENS = 3_000;
export const SUMMARY_MAX_TOKENS = 6_000;

/** How long the summary may be, in tokens, for a conversation room of `turnBudgetTokens`. */
export function summaryTokenTarget(turnBudgetTokens: number): number {
  return Math.round(Math.min(SUMMARY_MAX_TOKENS, Math.max(SUMMARY_MIN_TOKENS, turnBudgetTokens * COMPACT_SUMMARY_FRACTION)));
}

type Sized = { tokens: number };

/**
 * How many of the (not yet summarized) messages to fold into the summary:
 * everything except the most recent ones that fit in the keep share. The
 * newest message (the one being answered) is always kept, and the exchange
 * before it too when it fits.
 */
export function messagesToSummarize(messages: Sized[], turnBudgetTokens: number): number {
  const keepBudget = turnBudgetTokens * COMPACT_KEEP_FRACTION;
  let kept = 0;
  let used = 0;
  for (let i = messages.length - 1; i >= 0; i--) {
    const fits = used + messages[i].tokens <= keepBudget;
    if (!fits && kept >= 1) break;
    used += messages[i].tokens;
    kept++;
  }
  return Math.max(0, messages.length - kept);
}

/**
 * Split the messages to summarize into runs that each fit in one summarizing
 * call (`chunkTokens`), oldest first. A message too long for a run on its own
 * is its own run (it's shortened when written out).
 */
export function summaryChunks<T extends Sized>(messages: T[], chunkTokens: number): T[][] {
  const chunks: T[][] = [];
  let current: T[] = [];
  let used = 0;
  for (const m of messages) {
    if (current.length > 0 && used + m.tokens > chunkTokens) {
      chunks.push(current);
      current = [];
      used = 0;
    }
    current.push(m);
    used += m.tokens;
  }
  if (current.length > 0) chunks.push(current);
  return chunks;
}

/** The instructions for the call that writes the summary. */
export function summarizerSystemPrompt(agentName: string, targetWords: number): string {
  return [
    `You keep the working memory of a long conversation between a novelist (the writer) and ${agentName}, their AI writing collaborator in Novel Engine.`,
    'The early part of the conversation no longer fits in what the model can read, so you write a summary that replaces it.',
    `${agentName} will read only your summary plus the most recent messages, so keep everything ${agentName} needs to carry on as if it remembered the whole conversation:`,
    '',
    "- **The writer's instructions and preferences** — style, tone, things to do or avoid. Quote the writer's exact words where the wording matters.",
    '- **Decisions made** — what was agreed, chosen or rejected, and why if it was given.',
    '- **Story facts established** — characters, relationships, plot points, setting, timeline, names.',
    '- **Work done** — files read, written or changed (exact paths), drafts and revisions.',
    '- **Open threads** — questions not yet answered, tasks promised, what was about to happen next.',
    '',
    'If a previous summary is given, fold it in: keep what still matters, update what changed, and drop only what is clearly obsolete.',
    `Write it as Markdown with those five headings, about ${targetWords.toLocaleString('en-US')} words at most. Keep names, file paths and numbers exact. Write only the summary — no preamble, and don't use any tools.`,
  ].join('\n');
}

/** Longest a single message is written out for summarizing, in characters. */
const MESSAGE_CHAR_LIMIT = 24_000;

function clip(text: string): string {
  if (text.length <= MESSAGE_CHAR_LIMIT) return text;
  const half = MESSAGE_CHAR_LIMIT / 2;
  return `${text.slice(0, half)}\n\n[… ${(text.length - MESSAGE_CHAR_LIMIT).toLocaleString('en-US')} characters left out …]\n\n${text.slice(-half)}`;
}

/** The text the summarizing call reads: the previous summary, then the messages to fold in. */
export function summarizerInput(
  previousSummary: string | null,
  messages: { role: 'user' | 'assistant'; content: string }[],
  agentName: string,
): string {
  const parts: string[] = [];
  if (previousSummary) parts.push('## Previous summary', '', previousSummary.trim(), '');
  parts.push(previousSummary ? '## Messages to fold in (oldest first)' : '## Conversation so far (oldest first)', '');
  for (const m of messages) {
    parts.push(`### ${m.role === 'user' ? 'Writer' : agentName}`, '', clip(m.content.trim()), '');
  }
  parts.push('Write the updated summary now.');
  return parts.join('\n');
}

/** Clean what the model wrote: thinking tags some local models leave in, stray fences. */
export function cleanSummary(text: string): string {
  return text
    .replace(/<think>[\s\S]*?<\/think>/g, '')
    .replace(/^```(?:markdown)?\s*\n([\s\S]*?)\n```\s*$/m, '$1')
    .trim();
}

/** How the summary reaches the agent: the first exchange of the history it's sent. */
export function summaryForAgent(summary: string, messagesCovered: number): { role: 'user' | 'assistant'; content: string }[] {
  return [
    {
      role: 'user',
      content:
        `[Novel Engine: this conversation grew longer than you can read at once, so its first ${messagesCovered.toLocaleString('en-US')} messages were summarized. ` +
        'The summary below stands in for them; the messages after it are word for word.]\n\n' +
        summary.trim(),
    },
    { role: 'assistant', content: "Understood — I'll carry on from that summary and the messages below." },
  ];
}
