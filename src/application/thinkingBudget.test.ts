import { describe, expect, it } from 'vitest';
import { resolveThinkingBudget } from '@app/thinkingBudget';

type Settings = Parameters<typeof resolveThinkingBudget>[0];

const base: Settings = { enableThinking: true, thinkingBudget: 5000, overrideThinkingBudget: false };
const AGENT_BUDGET = 8000;

describe('resolveThinkingBudget', () => {
  it.each<{ case: string; settings: Settings; perMessage?: number; expected: number }>([
    {
      case: 'per-message override wins over everything',
      settings: { ...base, overrideThinkingBudget: true },
      perMessage: 12000,
      expected: 12000,
    },
    {
      case: 'per-message override applies even when thinking is disabled globally',
      settings: { ...base, enableThinking: false },
      perMessage: 3000,
      expected: 3000,
    },
    {
      case: 'per-message override of 0 disables thinking for the call',
      settings: base,
      perMessage: 0,
      expected: 0,
    },
    {
      case: 'negative per-message override disables thinking',
      settings: base,
      perMessage: -1,
      expected: 0,
    },
    {
      case: 'thinking disabled globally → no budget',
      settings: { ...base, enableThinking: false },
      expected: 0,
    },
    {
      case: 'global override → settings budget for all agents',
      settings: { ...base, overrideThinkingBudget: true },
      expected: 5000,
    },
    {
      case: 'default → per-agent budget',
      settings: base,
      expected: AGENT_BUDGET,
    },
  ])('$case', ({ settings, perMessage, expected }) => {
    expect(resolveThinkingBudget(settings, 'Lumen', AGENT_BUDGET, perMessage)).toBe(expected);
  });
});

describe('resolveThinkingBudget with an agent own budget', () => {
  it.each<{ case: string; settings: Settings; perMessage?: number; expected: number }>([
    { case: 'own budget replaces the default', settings: { ...base, agentThinkingBudgets: { Lumen: 24000 } }, expected: 24000 },
    { case: 'own budget wins over the global override', settings: { ...base, overrideThinkingBudget: true, agentThinkingBudgets: { Lumen: 2000 } }, expected: 2000 },
    { case: 'own budget applies with thinking disabled globally', settings: { ...base, enableThinking: false, agentThinkingBudgets: { Lumen: 4000 } }, expected: 4000 },
    { case: 'own budget of 0 turns thinking off for that agent', settings: { ...base, agentThinkingBudgets: { Lumen: 0 } }, expected: 0 },
    { case: 'per-message override still wins over the own budget', settings: { ...base, agentThinkingBudgets: { Lumen: 24000 } }, perMessage: 1000, expected: 1000 },
    { case: 'another agent\'s budget is not used', settings: { ...base, agentThinkingBudgets: { Sable: 24000 } }, expected: AGENT_BUDGET },
    { case: 'non-finite stored value is ignored', settings: { ...base, agentThinkingBudgets: { Lumen: Number.NaN } }, expected: AGENT_BUDGET },
  ])('$case', ({ settings, perMessage, expected }) => {
    expect(resolveThinkingBudget(settings, 'Lumen', AGENT_BUDGET, perMessage)).toBe(expected);
  });
});
