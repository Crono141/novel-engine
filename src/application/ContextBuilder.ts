import type {
  AgentName,
  AssembledContext,
  ContextDiagnostics,
  CreativeAgentName,
  Message,
  MessageRole,
  ProjectManifest,
} from '@domain/types';
import { BOOK_ARCHIVE_DIR } from '@domain/bookPaths';
import {
  AGENT_READ_GUIDANCE,
  AGENT_RESPONSE_BUFFER,
  CREATIVE_AGENT_NAMES,
  MAX_CONTEXT_TOKENS,
  MAX_CALL_CONTEXT_TOKENS,
  CONTEXT_RESERVE_TOKENS,
  STORY_PLAN_FILE,
} from '@domain/constants';
import type { ReadGuidance } from '@domain/constants';
import { TokenEstimator } from './context/TokenEstimator';
import { summaryForAgent } from '@domain/compaction';
import { CHANGE_RECORD_HEADING, ownChangeListNote, splitChangeRecord, type PastToolCall } from '@domain/changeRecord';
import { NO_FILES_CHANGED_NOTE } from '@domain/fileChangeClaims';
import { foldEarlierMarkups } from '@domain/markup';
import { transcriptText, type TranscriptEntry } from '@domain/transcript';

/**
 * ContextBuilder — Builds a lean system prompt with a file manifest
 * and compacts conversation history using dynamic, token-budget-aware rules.
 *
 * The compactor calculates how much of the context window remains after the
 * system prompt, thinking budget, and response reserve are subtracted, then
 * uses that *remaining fraction* to decide how many conversation turns to keep.
 *
 * This means:
 * - Spark (tiny file context) → can keep 15+ turns
 * - Ghostlight full-read (120K manuscript) → keeps 2–3 turns
 * - The system automatically adapts as the book grows
 */
/**
 * Files read during a reply are not kept for the next one (only the messages
 * are), so a later turn can only remember what it said about them. Models
 * fill the gap by quoting lines that don't exist.
 */
export const EARLIER_READS_RULE =
  '**Files from earlier replies are gone.** A file you read in an earlier reply is not in front of you now — only this conversation is — and the author may have changed it since. '
  + 'Before you quote a line, point to a passage, or suggest new wording for specific text, Read that file in this reply. A passage the author attached to their message counts as read. '
  + 'Never quote or paraphrase the text from memory; if you cannot check it, say so.';

/** What was done, for providers whose history shows the app's change records under the replies. */
export const EARLIER_WORK_RULE_RECORD =
  `**What you changed is on record.** A reply of yours that changed the book (or tried to) ends with "${CHANGE_RECORD_HEADING}", written by the app from the files themselves. `
  + 'That record, not a plan or an "applying now" in your own words, is what was done: changes listed there are made, so do not make them again; lines marked "Not made" did not happen. '
  + 'Never write such a record yourself.';

/** What was done, for providers whose history shows earlier replies' tool calls (local models). */
export const EARLIER_WORK_RULE_TOOLS =
  '**What you changed is in your tool calls.** The book changes only through Edit and Write calls that succeed — earlier replies show the calls they made and their results. '
  + 'Saying you made, applied or committed a change does not make it; if you mean to change something, call the tool. Do not redo a change an earlier call already made, '
  + 'and do not write lists of the changes you made in your replies.';

/**
 * The same rule, repeated beside the author's newest message (models follow
 * what is next to the question far more than a line deep in the instructions).
 * Only sent, never saved, and only once the conversation has earlier replies.
 */
export const EARLIER_READS_REMINDER =
  '(Note from the app, not the author: you have not read any files in this reply yet. Files you read in earlier replies are no longer in front of you, and the author may have changed them since. '
  + 'If your answer quotes, points to, or suggests new wording for specific lines, Read the file first and quote it exactly — do not work from memory. '
  + 'Reading is not a go-ahead to change anything: if the author is asking for ideas or has not approved a change yet, suggest it and wait; Edit or Write only when the author has asked you to make the change. '
  + 'Answer this message.';

/** How earlier work shows in the history: the app's change records under the replies (providers without tool history). */
const EARLIER_WORK_REMINDER_RECORD =
  ` Plans from earlier in the conversation may already be done (see "${CHANGE_RECORD_HEADING}" under your replies) or dropped by the author — do not go back to them unless the author asks.)`;

/**
 * The note beside the author's newest message for local models, whose history
 * shows their earlier replies as they happened (tool calls and results). Kept
 * short: the history itself says what was done, and a Read left out of it
 * says to read again.
 */
export function localModelReminder(hasTaskList: boolean): string {
  return '(Note from the app, not the author: answer this message. Your earlier replies are above as they happened — a change whose call succeeded is made, '
    + 'so do not redo it, and do not go back to earlier plans unless the author asks. Files may have changed since you last read them: Read a file before you quote it or change it. '
    + 'Change files only when the author asks for the change; if they want ideas or to talk it through, answer and propose.'
    + (hasTaskList ? ' For changes, put the steps on the task list with TaskAdd, then work through them one at a time — in progress, Edit, done.' : '')
    + ')';
}

/** Heads the part of the context that shows the book as it is now (word counts, the author's edits, the task list). */
export const BOOK_NOW_HEADING = '## The Book Now';

/** Opens the book-now note when it rides on the author's latest message. */
export const BOOK_NOW_NOTE_INTRO =
  '(Note from Novel Engine, not the author: the book as it is at this message. It replaces any such note in earlier messages.)';

/**
 * What changes from turn to turn: chapter and word counts, the file list, the
 * author's hand edits, the chat's task list, today's date. It is kept out of
 * the system prompt, so the system prompt stays the same from turn to turn
 * (a local model reuses its cached reading of the conversation only when
 * everything before the new part is unchanged), and goes with the author's
 * latest message instead.
 */
export function bookNowNote(params: {
  manifest: ProjectManifest;
  authorEditsSection?: string;
  taskList?: string;
  today?: string;
}): string {
  const { manifest } = params;
  const lines: string[] = [BOOK_NOW_HEADING, ''];
  if (params.today) lines.push(`- **Today's date**: ${params.today}`);
  lines.push(`- **Chapters**: ${manifest.chapterCount}`);
  lines.push(`- **Total words**: ${manifest.totalWordCount.toLocaleString()}`);
  lines.push('');
  if (manifest.files.length === 0) {
    lines.push('*No files yet — this is a new book.*');
  } else {
    lines.push('| File | Words |');
    lines.push('|------|-------|');
    for (const file of manifest.files) {
      lines.push(`| \`${file.path}\` | ${file.wordCount.toLocaleString()} |`);
    }
  }
  const sections = [lines.join('\n')];
  if (params.authorEditsSection) sections.push(params.authorEditsSection);
  if (params.taskList) sections.push(params.taskList);
  return sections.join('\n\n');
}

/** A message of the conversation as it goes to the model (an earlier reply can carry its transcript). */
type HistoryItem = { role: MessageRole; content: string; transcript?: TranscriptEntry[] };

/** The parts of a message the model's history needs. */
function historyItem(m: HistoryItem): HistoryItem {
  return m.transcript?.length ? { role: m.role, content: m.content, transcript: m.transcript } : { role: m.role, content: m.content };
}

/** The text a message puts in front of the model: its transcript when it has one. */
function sentText(m: HistoryItem): string {
  return m.transcript?.length ? transcriptText(m.transcript) : m.content;
}

/** Stands in for an earlier reply that described changes it never made. */
export const EMPTY_CLAIM_PLACEHOLDER =
  '(Novel Engine: this reply described changes to the book, but no Edit or Write call ran, so nothing changed. Its description is left out.)';

const NO_FILES_NOTE_START = `> **Novel Engine:** ${NO_FILES_CHANGED_NOTE.slice(0, 40)}`;

/**
 * Earlier replies that described changes without making them (the app noted
 * "No files were changed", or the agent wrote its own change list and nothing
 * changed) are replaced by a one-line placeholder: left in, their narration is
 * a template the model copies — describing work instead of doing it.
 */
function withoutEmptyClaims(history: HistoryItem[]): HistoryItem[] {
  const out: HistoryItem[] = [];
  for (let i = 0; i < history.length; i++) {
    const message = history[i];
    const next = history[i + 1];
    const notedNoChange = next?.role === 'assistant' && next.content.startsWith(NO_FILES_NOTE_START);
    const ownListNoChange = message.content.includes(ownChangeListNote(false));
    if (message.role === 'assistant' && (notedNoChange || ownListNoChange)) {
      out.push({ role: 'assistant', content: EMPTY_CLAIM_PLACEHOLDER });
      if (notedNoChange) i++;
      continue;
    }
    out.push(message);
  }
  return out;
}

/** An earlier reply with its change record turned into the tool calls it stands for. */
function withToolCalls(message: HistoryItem): HistoryItem & { toolCalls?: PastToolCall[] } {
  // A reply with its transcript goes as it happened; nothing to rebuild.
  if (message.role !== 'assistant' || message.transcript?.length) return message;
  const { text, toolCalls } = splitChangeRecord(message.content);
  return toolCalls.length > 0 ? { role: message.role, content: text, toolCalls } : { role: message.role, content: text };
}

/** The author's latest message with the book-now note after it (as sent; never saved). */
function withNote<M extends { role: MessageRole; content: string }>(history: M[], note: string | null): M[] {
  const last = history[history.length - 1];
  if (!note || !last || last.role !== 'user') return history;
  return [...history.slice(0, -1), { ...last, content: `${last.content}\n\n${note}` }];
}

function withEarlierReadsReminder<M extends { role: MessageRole; content: string }>(
  history: M[],
  hasEarlierReplies: boolean,
  reminder: string = EARLIER_READS_REMINDER + EARLIER_WORK_REMINDER_RECORD,
): M[] {
  const last = history[history.length - 1];
  if (!hasEarlierReplies || !last || last.role !== 'user') return history;
  return [...history.slice(0, -1), { ...last, content: `${last.content}\n\n${reminder}` }];
}

export class ContextBuilder {
  private tokenEstimator = new TokenEstimator();

  /**
   * Build the assembled context for an agent interaction.
   */
  build(params: {
    agentName: AgentName;
    agentSystemPrompt: string;
    manifest: ProjectManifest;
    messages: Message[];
    purposeInstructions?: string;
    thinkingBudget?: number;
    authorProfilePath?: string;
    seriesBiblePath?: string;
    maxContextTokens?: number;
    /** Summary of the messages before `messages` (the conversation was compacted). */
    earlierSummary?: { content: string; messagesCovered: number };
    authorEditsSection?: string;
    /** Replaces the agent's default read guidance (e.g. Spark in a planning session). */
    readGuidance?: ReadGuidance;
    /**
     * The provider is sent earlier replies' edits as tool calls (local models):
     * each reply's change record becomes the tool calls it stands for, and no
     * change list stays in the reply's words.
     */
    toolHistory?: boolean;
    /** The chat's task list, as the app keeps it (see @domain/chatTasks). */
    taskList?: string;
    /** Verity's book reference: the scene outline, story bible and story plan as they are now (see @domain/bookReference). */
    bookReference?: string;
    /** Today's date (YYYY-MM-DD), for turns that plan against the calendar; it goes in the book-now note. */
    today?: string;
    /**
     * Where the book-now note goes (see bookNowNote). 'messages' (the default):
     * with the author's latest message, so the system prompt stays the same
     * from turn to turn; when the conversation doesn't end with an author
     * message, it goes in the system prompt instead. 'system': in the system
     * prompt (a caller that sends its own messages). 'caller': nowhere; the
     * caller sends `bookNowNote` with its own message.
     */
    bookNowIn?: 'messages' | 'system' | 'caller';
  }): AssembledContext {
    const { agentName, agentSystemPrompt, manifest, messages, purposeInstructions, thinkingBudget, authorProfilePath, seriesBiblePath, maxContextTokens, authorEditsSection, readGuidance, earlierSummary } = params;

    // 0. What changes from turn to turn, and where it goes
    const note = bookNowNote({ manifest, authorEditsSection, taskList: params.taskList, today: params.today });
    const lastIsAuthor = messages[messages.length - 1]?.role === 'user';
    const noteIn = params.bookNowIn === 'caller' ? 'caller'
      : params.bookNowIn === 'system' || !lastIsAuthor ? 'system'
        : 'messages';

    // 1. Build file manifest section
    const manifestSection = this.buildManifestSection(
      manifest, agentName, params.toolHistory ? EARLIER_WORK_RULE_TOOLS : EARLIER_WORK_RULE_RECORD,
      noteIn === 'system' ? 'below' : 'with the latest message',
    );

    // 2. Build read guidance section (only for creative agents)
    // Replace bare 'author-profile.md' with absolute path so the agent can find it
    let guidanceSection = this.buildReadGuidance(agentName, readGuidance);
    if (guidanceSection && authorProfilePath) {
      guidanceSection = guidanceSection.replace(/`author-profile\.md`/g, `\`${authorProfilePath}\``);
    }

    // Replace placeholder 'series-bible.md' with absolute path so the agent can find it
    if (guidanceSection && seriesBiblePath) {
      guidanceSection = guidanceSection.replace(/`series-bible\.md`/g, `\`${seriesBiblePath}\``);
    }

    // 3. Build file-writing instructions
    const writeInstructions = this.buildFileWriteInstructions();

    // 4. Assemble full system prompt
    const sections = [agentSystemPrompt, '---', manifestSection];
    if (guidanceSection) sections.push(guidanceSection);
    if (params.bookReference) sections.push(params.bookReference);
    sections.push(writeInstructions);
    if (seriesBiblePath) {
      sections.push(`### Series Context\nThis book is part of a series. The shared series bible is at: \`${seriesBiblePath}\`\nRead it for cross-volume character details, world rules, and timeline.`);
    }
    if (purposeInstructions) sections.push(purposeInstructions);
    if (noteIn === 'system') sections.push(note);

    const systemPrompt = sections.join('\n\n');

    // 5. Calculate the token budget available for conversation turns
    const noteTokens = noteIn === 'messages' ? this.tokenEstimator.estimate(note) : 0;
    const systemPromptTokens = this.tokenEstimator.estimate(systemPrompt);
    const thinkingTokens = thinkingBudget ?? 0;
    const responseReserve = AGENT_RESPONSE_BUFFER[agentName] ?? CONTEXT_RESERVE_TOKENS;

    const effectiveMaxTokens = Math.min(maxContextTokens ?? MAX_CONTEXT_TOKENS, MAX_CALL_CONTEXT_TOKENS);
    // The safety margin scales with small windows (a fixed 14k would leave a
    // 32k model almost no room for the conversation).
    const safetyMargin = Math.min(CONTEXT_RESERVE_TOKENS, Math.round(effectiveMaxTokens * 0.1));
    const fixedOverhead = systemPromptTokens + noteTokens + thinkingTokens + responseReserve + safetyMargin;
    const turnBudgetTokens = Math.max(0, effectiveMaxTokens - fixedOverhead);

    // 6. Conversation history: the summary (if compacted) + what fits
    const { history, dropped } = this.historyFor(messages, turnBudgetTokens, earlierSummary);
    const conversationMessages = withEarlierReadsReminder(
      withNote(
        params.toolHistory ? withoutEmptyClaims(history).map(withToolCalls) : history.map(({ role, content }) => ({ role, content })),
        noteIn === 'messages' ? `${BOOK_NOW_NOTE_INTRO}\n\n${note}` : null,
      ),
      messages.length > 1 || !!earlierSummary,
      params.toolHistory ? localModelReminder(Boolean(params.taskList)) : EARLIER_READS_REMINDER + EARLIER_WORK_REMINDER_RECORD,
    );

    // 7. Build diagnostics
    const addedContent = [manifestSection, guidanceSection ?? '', writeInstructions].join('\n');
    const manifestTokens = this.tokenEstimator.estimate(addedContent);

    const diagnostics: ContextDiagnostics = {
      filesAvailable: manifest.files.map((f) => f.path),
      conversationTurnsSent: conversationMessages.length,
      conversationTurnsDropped: dropped,
      turnBudgetTokens,
      manifestTokenEstimate: manifestTokens,
      contextTokens: systemPromptTokens + conversationMessages.reduce((sum, m) => sum + this.tokenEstimator.estimate(sentText(m)), 0),
      contextWindowTokens: effectiveMaxTokens,
    };

    return { systemPrompt, conversationMessages, diagnostics, bookNowNote: note };
  }

  /**
   * Build the file manifest section.
   * Lists all files with word counts so the agent knows what's available to Read.
   */
  private buildManifestSection(manifest: ProjectManifest, agentName: AgentName, earlierWorkRule: string, bookNowWhere: 'below' | 'with the latest message'): string {
    const lines: string[] = [];
    lines.push('## Active Book');
    lines.push('');
    lines.push(`- **Title**: ${manifest.meta.title}`);
    // Ghostlight reads as a stranger: knowing whose feelings are on the line
    // pulls a first reader toward politeness.
    if (agentName !== 'Ghostlight') lines.push(`- **Author**: ${manifest.meta.author}`);
    lines.push(`- **Status**: ${manifest.meta.status}`);
    lines.push('');
    lines.push('## Project Files');
    lines.push('');
    lines.push(bookNowWhere === 'below'
      ? `The files in this book's directory, with their word counts, are listed under "${BOOK_NOW_HEADING.replace(/^#+ /, '')}" below.`
      : `The files in this book's directory, with their word counts as they are now, are listed under "${BOOK_NOW_HEADING.replace(/^#+ /, '')}" in the note from Novel Engine with the author's latest message.`);
    lines.push('Use the **Read** tool to load any files you need for this task. Do not guess at file contents — read them.');
    lines.push('');
    lines.push(EARLIER_READS_RULE);
    lines.push('');
    lines.push(earlierWorkRule);
    lines.push('');
    lines.push(
      `The \`${BOOK_ARCHIVE_DIR}/\` folder holds material the author has set aside. It is not part of the book: never read, edit, or cite anything inside it.`,
    );

    return lines.join('\n');
  }

  /**
   * Build per-agent read guidance so the agent knows which files
   * are most relevant to its role.
   */
  private buildReadGuidance(agentName: AgentName, override?: ReadGuidance): string | null {
    if (!CREATIVE_AGENT_NAMES.includes(agentName as CreativeAgentName)) return null;

    const guidance = override ?? AGENT_READ_GUIDANCE[agentName as CreativeAgentName];
    if (!guidance) return null;

    const lines: string[] = [];
    lines.push('## Context Loading Guidance');
    lines.push('');
    lines.push('Based on your role, here is guidance on which files to read:');
    lines.push('');

    if (guidance.alwaysRead.length > 0) {
      lines.push(`- **Always read**: ${guidance.alwaysRead.map((f) => `\`${f}\``).join(', ')}`);
    }
    if (guidance.readIfRelevant.length > 0) {
      lines.push(`- **Read if relevant to this task**: ${guidance.readIfRelevant.map((f) => `\`${f}\``).join(', ')}`);
    }
    if (guidance.neverRead.length > 0) {
      lines.push(`- **Skip** (not your domain): ${guidance.neverRead.map((f) => `\`${f}\``).join(', ')}`);
    }

    lines.push('');
    lines.push('Read the files you need before responding. Use the LS tool to explore chapter directories if needed.');

    return lines.join('\n');
  }

  /**
   * Standard file-writing instructions appended to every agent's system prompt.
   */
  private buildFileWriteInstructions(): string {
    return `## File Writing

You have direct access to read and write files in this book's directory. When the author approves your output, **write it to the appropriate file** — do not just display it in chat.

Key file paths:
- \`source/pitch.md\` — the approved pitch document
- \`source/voice-profile.md\` — the voice profile
- \`source/scene-outline.md\` — the scene-by-scene outline
- \`${STORY_PLAN_FILE}\` — big-picture direction agreed in "Plan the story" sessions
- \`source/story-bible.md\` — characters, world, lore
- \`source/reader-report.md\` — Ghostlight's reader report
- \`source/dev-report.md\` — Lumen's development report
- \`source/audit-report.md\` — Sable's copy-edit audit
- \`source/project-tasks.md\` — Forge's revision task breakdown
- \`source/revision-prompts.md\` — Forge's per-chapter revision prompts
- \`source/style-sheet.md\` — Sable's style consistency rules
- \`source/metadata.md\` — Quill's publication metadata
- \`chapters/NN-slug/draft.md\` — chapter prose (Verity writes these)
- \`chapters/NN-slug/notes.md\` — chapter notes

**Rules:**
- Always ask for explicit approval before writing/overwriting a file
- For chapters, use the format \`chapters/NN-slug-name/draft.md\`
- Write complete files — never partial updates unless using the Edit tool for targeted fixes
`;
  }

  /**
   * The conversation history to send: as many of the most recent messages as
   * fit in the room the model has for them (`turnBudgetTokens`, measured
   * against the chosen model's own window), after the summary of the earlier
   * messages if the conversation has been compacted.
   *
   * Messages only fall out here when compaction couldn't make room (it failed,
   * or a single message is huge); a note then says how many were left out.
   *
   * @param messages - The messages after the summary (all of them if there's none)
   * @param turnBudgetTokens - Room for conversation history, in tokens
   * @param summary - The summary of the messages before `messages`
   */
  compactConversation(
    messages: Message[],
    turnBudgetTokens?: number,
    summary?: { content: string; messagesCovered: number },
  ): { role: MessageRole; content: string }[] {
    return this.historyFor(messages, turnBudgetTokens, summary).history;
  }

  private historyFor(
    messages: Message[],
    turnBudgetTokens?: number,
    summary?: { content: string; messagesCovered: number },
  ): { history: HistoryItem[]; dropped: number } {
    const lead = summary ? summaryForAgent(summary.content, summary.messagesCovered) : [];
    // An older markup on a chapter gives way to the newest one (see foldEarlierMarkups).
    messages = foldEarlierMarkups(messages);
    if (messages.length === 0) return { history: lead, dropped: 0 };

    // No budget (tests, or a caller without one): the old fixed rules.
    if (turnBudgetTokens === undefined) {
      const history = this.compactByFixedRules(messages);
      const note = history.length > 0 && history[0].content.startsWith('[') && history.length < messages.length ? 2 : 0;
      return { history: [...lead, ...history], dropped: messages.length - (history.length - note) };
    }

    const leadTokens = lead.reduce((sum, m) => sum + this.tokenEstimator.estimate(m.content), 0);
    const noteReserve = 200;
    let remaining = turnBudgetTokens - leadTokens - noteReserve;

    const kept: HistoryItem[] = [];
    for (let i = messages.length - 1; i >= 0; i--) {
      const cost = this.tokenEstimator.estimate(sentText(messages[i]));
      if (cost > remaining) break;
      remaining -= cost;
      kept.unshift(historyItem(messages[i]));
    }
    // The agent needs at least the message it's answering.
    if (kept.length === 0) {
      const last = messages[messages.length - 1];
      kept.push({ role: last.role, content: last.content });
    }

    const dropped = messages.length - kept.length;
    if (dropped === 0) return { history: [...lead, ...kept], dropped: 0 };
    return {
      history: [
        ...lead,
        {
          role: 'user' as MessageRole,
          content: `[${dropped} earlier message${dropped === 1 ? '' : 's'}${summary ? ' after the summary' : ''} left out to fit what you can read at once. Continue from the recent messages below.]`,
        },
        { role: 'assistant' as MessageRole, content: 'Understood. Continuing from our recent conversation.' },
        ...kept,
      ],
      dropped,
    };
  }

  /**
   * Fallback compaction using fixed turn-count rules.
   * Used when no token budget is provided (e.g., during tests or
   * if the budget calculation is bypassed).
   */
  private compactByFixedRules(
    messages: Message[],
  ): HistoryItem[] {
    const totalTurns = messages.length;

    // Short conversations: keep everything
    if (totalTurns <= 20) {
      return messages.map(historyItem);
    }

    // Medium conversations: keep last 8 turns with a note
    if (totalTurns <= 40) {
      const keepCount = 8;
      const droppedCount = totalTurns - keepCount;
      const recent = messages.slice(-keepCount);
      return [
        {
          role: 'user' as MessageRole,
          content: `[${droppedCount} earlier messages omitted for context efficiency. Read the conversation from this point.]`,
        },
        {
          role: 'assistant' as MessageRole,
          content: 'Understood. Continuing from our recent conversation.',
        },
        ...recent.map(historyItem),
      ];
    }

    // Long conversations: keep last 6 turns with a note
    const keepCount = 6;
    const droppedCount = totalTurns - keepCount;
    const recent = messages.slice(-keepCount);
    return [
      {
        role: 'user' as MessageRole,
        content: `[${droppedCount} earlier messages omitted for context efficiency. This is a long conversation — focus on the most recent context.]`,
      },
      {
        role: 'assistant' as MessageRole,
        content: 'Understood. Continuing with the recent context.',
      },
      ...recent.map(historyItem),
    ];
  }
}
