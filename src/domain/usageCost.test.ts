import { describe, expect, it } from 'vitest';
import type { UsageCostRow } from './types';
import { pricingForModel, roundToCents, usageRowCostUsd } from './usageCost';

const row = (overrides: Partial<UsageCostRow>): UsageCostRow => ({
  agentName: 'Verity',
  phase: 'first-draft',
  model: 'opus',
  reportedCostUsd: 0,
  unpricedInputTokens: 0,
  unpricedOutputTokens: 0,
  unpricedThinkingTokens: 0,
  ...overrides,
});

describe('pricingForModel', () => {
  it('prices aliases, full Claude IDs by family, and retired IDs as their replacement', () => {
    expect(pricingForModel('opus')).toEqual({ inputPer1M: 4, outputPer1M: 20 });
    expect(pricingForModel('claude-sonnet-5-5')).toEqual({ inputPer1M: 2, outputPer1M: 10 });
    expect(pricingForModel('claude-opus-4-20250514')).toEqual({ inputPer1M: 4, outputPer1M: 20 });
    expect(pricingForModel('claude-fable-5')).toEqual({ inputPer1M: 8, outputPer1M: 40 });
  });

  it('does not price local or other providers’ models', () => {
    expect(pricingForModel('gemma4-31b-uncensored')).toBeNull();
    expect(pricingForModel('llama3.2')).toBeNull();
    expect(pricingForModel('gpt-5.3-codex')).toBeNull();
    expect(pricingForModel('claude-opus-custom-local')).toEqual({ inputPer1M: 4, outputPer1M: 20 });
  });
});

describe('usageRowCostUsd', () => {
  it('adds the reported cost to the priced cost of calls that reported none', () => {
    const cost = usageRowCostUsd(row({
      reportedCostUsd: 0.5,
      unpricedInputTokens: 1_000_000,
      unpricedOutputTokens: 50_000,
      unpricedThinkingTokens: 50_000,
    }));
    expect(cost).toBeCloseTo(0.5 + 4 + 2, 10);
  });

  it('counts local models as free', () => {
    expect(usageRowCostUsd(row({ model: 'qwen4-35b-a3b', unpricedInputTokens: 5_000_000 }))).toBe(0);
  });
});

describe('roundToCents', () => {
  it('rounds to two decimals', () => {
    expect(roundToCents(1.234)).toBe(1.23);
    expect(roundToCents(0.005)).toBe(0.01);
  });
});
