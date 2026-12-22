import { describe, expect, it } from 'vitest';
import { modelForAgent, withAgentModel, withAgentThinkingBudget } from './agentModels';

describe('modelForAgent', () => {
  const settings = { model: 'gemma-31b', agentModels: { Ghostlight: 'qwen-32b' } };

  it("uses the model chosen for the agent, and the primary model for the others", () => {
    expect(modelForAgent(settings, 'Ghostlight')).toBe('qwen-32b');
    expect(modelForAgent(settings, 'Verity')).toBe('gemma-31b');
  });

  it('keeps Wrangler and Helper on the primary model', () => {
    expect(modelForAgent({ model: 'gemma-31b', agentModels: { Ghostlight: 'qwen-32b' } }, 'Wrangler')).toBe('gemma-31b');
    expect(modelForAgent({ model: 'gemma-31b' }, 'Helper')).toBe('gemma-31b');
  });

  it('treats an empty choice as the primary model', () => {
    expect(modelForAgent({ model: 'gemma-31b', agentModels: { Ghostlight: '' } }, 'Ghostlight')).toBe('gemma-31b');
  });
});

describe('withAgentModel', () => {
  it('sets one agent and clears it back to the primary', () => {
    const set = withAgentModel(undefined, 'Ghostlight', 'qwen-32b');
    expect(set).toEqual({ Ghostlight: 'qwen-32b' });
    expect(withAgentModel(set, 'Ghostlight', '')).toEqual({});
  });
});

describe('withAgentThinkingBudget', () => {
  it('sets one agent, keeps 0 as "off", and clears back to the default', () => {
    const set = withAgentThinkingBudget(undefined, 'Sable', 16000);
    expect(set).toEqual({ Sable: 16000 });
    expect(withAgentThinkingBudget(set, 'Forge', 0)).toEqual({ Sable: 16000, Forge: 0 });
    expect(withAgentThinkingBudget(set, 'Sable', undefined)).toEqual({});
    expect(withAgentThinkingBudget(set, 'Sable', Number.NaN)).toEqual({});
    expect(withAgentThinkingBudget(undefined, 'Lumen', -3.7)).toEqual({ Lumen: 0 });
  });
});
