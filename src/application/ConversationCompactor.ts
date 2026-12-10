import { nanoid } from 'nanoid';
import {
  cleanSummary,
  messagesToSummarize,
  summarizerInput,
  summarizerSystemPrompt,
  summaryChunks,
  summaryTokenTarget,
  type ConversationSummary,
} from '@domain/compaction';
import type { IDatabaseService, IProviderRegistry, IUsageService } from '@domain/interfaces';
import { TokenEstimator } from './context/TokenEstimator';
import type { Message, StreamEvent } from '@domain/types';

type CompactParams = {
  conversationId: string;
  agentName: string;
  bookSlug: string;
  /** The model the conversation uses (the summary is written by the same one). */
  model: string;
  /** The model's whole window, for sizing each summarizing call. */
  contextWindow: number;
  /** Room for conversation history in the agent's calls. */
  turnBudgetTokens: number;
  /** The conversation's messages, as the agent reads them (passages included). */
  messages: Message[];
  /** The summary it has now, if it was compacted before. */
  previous: ConversationSummary | null;
  /** Token use of each summarizing call (it costs like any other call). */
  onUsage: (record: Parameters<IUsageService['recordUsage']>[0]) => void;
  /** Progress for the chat ("Compacting the conversation… 2 of 3"). */
  onStatus: (message: string) => void;
};

/**
 * Folds a conversation's older messages into a written summary (see
 * domain/compaction.ts), using the conversation's own model, and stores it.
 */
export class ConversationCompactor {
  private tokenEstimator = new TokenEstimator();

  constructor(
    private db: IDatabaseService,
    private providers: IProviderRegistry,
  ) {}

  /** Compact now; returns the new summary, or null when there was nothing to fold in. Throws if the model call fails. */
  async compact(p: CompactParams): Promise<ConversationSummary | null> {
    const start = p.previous ? p.messages.findIndex((m) => m.id === p.previous!.coversThroughMessageId) + 1 : 0;
    const pending = p.messages.slice(start).map((m) => ({ message: m, tokens: this.tokenEstimator.estimate(m.content) }));
    const count = messagesToSummarize(pending, p.turnBudgetTokens);
    if (count === 0) return null;

    const target = summaryTokenTarget(p.turnBudgetTokens);
    const targetWords = Math.round(target * 0.75);
    const systemPrompt = summarizerSystemPrompt(p.agentName, targetWords);
    // Each call reads: instructions + previous summary + a run of messages, and writes the summary.
    const chunkTokens = Math.max(2_000, Math.floor(p.contextWindow * 0.6) - target * 2 - this.tokenEstimator.estimate(systemPrompt));
    const chunks = summaryChunks(pending.slice(0, count), chunkTokens);

    let summary = p.previous?.content ?? null;
    for (let i = 0; i < chunks.length; i++) {
      p.onStatus(chunks.length > 1 ? `Compacting the conversation… (${i + 1} of ${chunks.length})` : 'Compacting the conversation…');
      const input = summarizerInput(summary, chunks[i].map((c) => ({ role: c.message.role, content: c.message.content })), p.agentName);
      summary = await this.summarize(p, systemPrompt, input, target);
    }

    const last = pending[count - 1].message;
    return this.db.saveConversationSummary({
      conversationId: p.conversationId,
      coversThroughMessageId: last.id,
      messagesCovered: start + count,
      content: summary ?? '',
      model: p.model,
    });
  }

  private async summarize(p: CompactParams, systemPrompt: string, input: string, target: number): Promise<string> {
    let text = '';
    let error: string | null = null;
    await this.providers.sendMessage({
      model: p.model,
      systemPrompt,
      messages: [{ role: 'user', content: input }],
      maxTokens: Math.max(1_024, target * 2),
      thinkingBudget: 0,
      maxTurns: 1,
      bookSlug: p.bookSlug,
      sessionId: nanoid(),
      conversationId: `${p.conversationId}:compact`,
      onEvent: (event: StreamEvent) => {
        if (event.type === 'textDelta') text += event.text;
        else if (event.type === 'error') error = event.message;
        else if (event.type === 'done') {
          p.onUsage({
            conversationId: p.conversationId,
            inputTokens: event.inputTokens,
            outputTokens: event.outputTokens,
            thinkingTokens: event.thinkingTokens,
            costUsd: event.costUsd,
            model: p.model,
          });
        }
      },
    });
    const summary = cleanSummary(text);
    if (error) throw new Error(error);
    if (summary.length < 40) throw new Error('The model returned no usable summary.');
    return summary;
  }
}
