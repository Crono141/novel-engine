import { describe, expect, it } from 'vitest';
import type { AppSettings, ProviderConfig } from './types';
import { BUILT_IN_PROVIDER_CONFIGS, CLAUDE_CLI_PROVIDER_ID, DEFAULT_SETTINGS, FABLE_MODEL_ID, MODEL_PRICING } from './constants';
import { currentClaudeModelId, migrateClaudeModelSettings } from './claudeModels';

const builtInClaude = BUILT_IN_PROVIDER_CONFIGS.find((p) => p.id === CLAUDE_CLI_PROVIDER_ID)!;
const llamaServer: ProviderConfig = {
  id: 'llama-server',
  type: 'llama-server',
  name: 'llama-server',
  enabled: true,
  isBuiltIn: true,
  models: [{ id: 'gemma4-12b', label: 'Gemma4 12b', description: '', providerId: 'llama-server' }],
  capabilities: ['text-completion'],
};

/** Settings as saved by v0.13 and earlier, with the retired Claude 4 models. */
function savedBeforeFix(overrides: Partial<AppSettings> = {}): AppSettings {
  return {
    ...DEFAULT_SETTINGS,
    model: 'claude-opus-4-20250514',
    secondaryModel: 'claude-sonnet-4-20250514',
    providers: [
      {
        ...builtInClaude,
        models: [
          { id: 'claude-opus-4-20250514', label: 'Claude Opus 4', description: '', providerId: CLAUDE_CLI_PROVIDER_ID },
          { id: 'claude-sonnet-4-20250514', label: 'Claude Sonnet 4', description: '', providerId: CLAUDE_CLI_PROVIDER_ID },
          { id: 'claude-fable-5', label: 'Claude Fable 5', description: '', providerId: CLAUDE_CLI_PROVIDER_ID },
        ],
        defaultModel: 'claude-opus-4-20250514',
      },
      llamaServer,
    ],
    ...overrides,
  };
}

describe('built-in Claude models', () => {
  it('ship only CLI aliases, which always mean the newest model (no retired dated IDs)', () => {
    expect(builtInClaude.models.map((m) => m.id)).toEqual(['opus', 'sonnet', 'haiku']);
    expect(builtInClaude.defaultModel).toBe('opus');
    expect(FABLE_MODEL_ID).toBe('fable');
    expect(DEFAULT_SETTINGS.model).toBe('opus');
    expect(DEFAULT_SETTINGS.secondaryModel).toBe('sonnet');
  });

  it('price every shipped model, with Opus first (the general estimate)', () => {
    expect(Object.keys(MODEL_PRICING)[0]).toBe('opus');
    for (const id of [...builtInClaude.models.map((m) => m.id), FABLE_MODEL_ID]) {
      expect(MODEL_PRICING[id], id).toBeDefined();
    }
  });
});

describe('currentClaudeModelId', () => {
  it('maps retired and superseded IDs to aliases and leaves everything else alone', () => {
    expect(currentClaudeModelId('claude-opus-4-20250514')).toBe('opus');
    expect(currentClaudeModelId('claude-sonnet-4-20250514')).toBe('sonnet');
    expect(currentClaudeModelId('claude-fable-5')).toBe('fable');
    expect(currentClaudeModelId('gemma4-31b-uncensored')).toBe('gemma4-31b-uncensored');
    expect(currentClaudeModelId('claude-opus-5-5')).toBe('claude-opus-5-5');
  });
});

describe('migrateClaudeModelSettings', () => {
  it('replaces the saved Claude 4 list, default and chosen models with the current aliases', () => {
    const migrated = migrateClaudeModelSettings(savedBeforeFix());
    const claude = migrated.providers.find((p) => p.id === CLAUDE_CLI_PROVIDER_ID)!;

    expect(claude.models.map((m) => m.id)).toEqual(['opus', 'sonnet', 'haiku']);
    expect(claude.defaultModel).toBe('opus');
    expect(migrated.model).toBe('opus');
    expect(migrated.secondaryModel).toBe('sonnet');
  });

  it('keeps the user’s choices for other providers and Claude models they added themselves', () => {
    const custom = { id: 'claude-opus-4-8', label: 'Opus 4.8', description: 'pinned', providerId: CLAUDE_CLI_PROVIDER_ID };
    const saved = savedBeforeFix({ model: 'gemma4-12b', secondaryModel: 'gemma4-12b' });
    saved.providers[0] = { ...saved.providers[0], models: [...saved.providers[0].models, custom] };

    const migrated = migrateClaudeModelSettings(saved);

    expect(migrated.model).toBe('gemma4-12b');
    expect(migrated.providers.find((p) => p.id === CLAUDE_CLI_PROVIDER_ID)!.models.map((m) => m.id))
      .toEqual(['opus', 'sonnet', 'haiku', 'claude-opus-4-8']);
    expect(migrated.providers.find((p) => p.id === 'llama-server')).toBe(llamaServer);
  });

  it('leaves a chosen Fable selected (the startup check adds it back to the list)', () => {
    const migrated = migrateClaudeModelSettings(savedBeforeFix({ model: 'claude-fable-5' }));
    expect(migrated.model).toBe('fable');
  });

  it('returns the same object when settings are already current', () => {
    const current = migrateClaudeModelSettings(savedBeforeFix());
    expect(migrateClaudeModelSettings(current)).toBe(current);
    expect(migrateClaudeModelSettings(DEFAULT_SETTINGS)).toBe(DEFAULT_SETTINGS);
  });
});
