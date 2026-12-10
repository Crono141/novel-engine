/**
 * "API Rate Equivalent" cost of recorded usage.
 *
 * Calls whose provider reported a cost (the Claude CLI prices every run from
 * its own, self-updating price table) use that number. Calls without one are
 * priced from MODEL_PRICING by model — which covers older Claude records — and
 * anything not in it (local llama-server / Ollama models, Codex) counts as $0:
 * local models cost nothing, and other providers' prices aren't tracked here.
 */

import type { ModelPricing } from './constants';
import { MODEL_PRICING } from './constants';
import { currentClaudeModelId } from './claudeModels';
import type { UsageCostRow } from './types';

/** API prices for a recorded model ID, or null when it isn't priced. */
export function pricingForModel(model: string): ModelPricing | null {
  const id = currentClaudeModelId(model);
  if (MODEL_PRICING[id]) return MODEL_PRICING[id];
  // Full Claude IDs (e.g. claude-opus-5-5) are priced as their family's alias.
  const family = /^claude-(opus|sonnet|haiku|fable)(?:-|$)/.exec(id)?.[1];
  return family ? (MODEL_PRICING[family] ?? null) : null;
}

/** Cost in USD of one usage-cost group: reported cost plus priced unreported tokens. */
export function usageRowCostUsd(row: UsageCostRow): number {
  const pricing = pricingForModel(row.model);
  const estimated = pricing
    ? (row.unpricedInputTokens / 1_000_000) * pricing.inputPer1M
      + ((row.unpricedOutputTokens + row.unpricedThinkingTokens) / 1_000_000) * pricing.outputPer1M
    : 0;
  return row.reportedCostUsd + estimated;
}

/** Rounds a dollar amount to cents. */
export function roundToCents(usd: number): number {
  return Math.round(usd * 100) / 100;
}
