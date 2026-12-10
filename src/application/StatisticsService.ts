import type {
  IStatisticsService,
  IDatabaseService,
  IFileSystemService,
} from '@domain/interfaces';
import type {
  AgentUsageBreakdown,
  BookStatistics,
  PhaseUsageBreakdown,
} from '@domain/types';
import { roundToCents, usageRowCostUsd } from '@domain/usageCost';

export class StatisticsService implements IStatisticsService {
  constructor(
    private db: IDatabaseService,
    private fs: IFileSystemService,
  ) {}

  async getStatistics(bookSlug?: string): Promise<BookStatistics> {
    const usageOverTime = this.db.getUsageOverTime(bookSlug);
    const perAgentRaw = this.db.getUsageByAgent(bookSlug);
    const perPhaseRaw = this.db.getUsageByPhase(bookSlug);
    const wordCountHistory = this.db.getWordCountHistory(bookSlug);
    const usageSummary = this.db.getUsageSummary(bookSlug);

    let wordsPerChapter: { slug: string; wordCount: number }[] = [];
    if (bookSlug) {
      try {
        wordsPerChapter = await this.fs.countWordsPerChapter(bookSlug);
      } catch {
        // Book may not exist or have no chapters
      }
    }

    // Cost per (agent, phase, model) — see usageCost.ts for how it is priced.
    const costByAgent = new Map<string, number>();
    const costByPhase = new Map<string, number>();
    let totalCost = 0;
    for (const row of this.db.getUsageCostBreakdown(bookSlug)) {
      const cost = usageRowCostUsd(row);
      costByAgent.set(row.agentName, (costByAgent.get(row.agentName) ?? 0) + cost);
      costByPhase.set(row.phase, (costByPhase.get(row.phase) ?? 0) + cost);
      totalCost += cost;
    }

    const perAgent: AgentUsageBreakdown[] = perAgentRaw.map((r) => ({
      ...r,
      estimatedCost: roundToCents(costByAgent.get(r.agentName) ?? 0),
    }));

    const perPhase: PhaseUsageBreakdown[] = perPhaseRaw.map((r) => ({
      ...r,
      estimatedCost: roundToCents(costByPhase.get(r.phase) ?? 0),
    }));

    const totalCostEstimate = roundToCents(totalCost);

    return {
      usageOverTime,
      perAgent,
      perPhase,
      wordCountHistory,
      totalCostEstimate,
      wordsPerChapter,
      totalTokens: {
        input: usageSummary.totalInputTokens,
        output: usageSummary.totalOutputTokens,
        thinking: usageSummary.totalThinkingTokens,
      },
      conversationCount: usageSummary.conversationCount,
    };
  }

  async recordWordCountSnapshot(bookSlug: string): Promise<void> {
    try {
      const chapters = await this.fs.countWordsPerChapter(bookSlug);
      const totalWords = chapters.reduce((sum, ch) => sum + ch.wordCount, 0);
      this.db.recordWordCountSnapshot(bookSlug, totalWords, chapters.length);
    } catch {
      // Silently skip if book doesn't exist or has no chapters
    }
  }
}
