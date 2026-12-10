/**
 * Keeps saved Claude CLI model choices current.
 *
 * Settings are saved with the provider's model list, so a stored list keeps
 * whatever models a past version shipped — including ones Anthropic has since
 * retired (Claude Opus 4 and Sonnet 4, retired 2026-06-15: Sonnet 4 now fails,
 * and the CLI quietly runs Opus 4 requests on a newer Opus). This maps those
 * to the CLI's aliases and refreshes the built-in list on every load.
 */

import type { AppSettings, ProviderConfig } from './types';
import { BUILT_IN_PROVIDER_CONFIGS, CLAUDE_CLI_PROVIDER_ID, FABLE_MODEL_ID } from './constants';

/** Model IDs earlier versions saved, and the alias that replaces each. */
const SUPERSEDED_CLAUDE_MODEL_IDS: Readonly<Record<string, string>> = {
  'claude-opus-4-20250514': 'opus',
  'claude-sonnet-4-20250514': 'sonnet',
  'claude-fable-5': FABLE_MODEL_ID,
};

/** The current ID for a saved Claude model ID (unchanged if it is not superseded). */
export function currentClaudeModelId(id: string): string {
  return SUPERSEDED_CLAUDE_MODEL_IDS[id] ?? id;
}

function migrateClaudeProvider(stored: ProviderConfig, builtIn: ProviderConfig): ProviderConfig {
  const shippedIds = new Set(builtIn.models.map((m) => m.id));
  // Models the user added themselves stay; superseded and shipped ones are
  // replaced by the current list. Fable is added at startup only when the
  // account can use it, so a saved entry is dropped and probed again.
  const userAdded = stored.models.filter(
    (m) => !(m.id in SUPERSEDED_CLAUDE_MODEL_IDS) && !shippedIds.has(m.id) && m.id !== FABLE_MODEL_ID,
  );
  return {
    ...stored,
    models: [...builtIn.models, ...userAdded],
    defaultModel: stored.defaultModel ? currentClaudeModelId(stored.defaultModel) : builtIn.defaultModel,
  };
}

/** Saved settings with superseded Claude model IDs replaced. Returns the same object if nothing changed. */
export function migrateClaudeModelSettings(settings: AppSettings): AppSettings {
  const builtIn = BUILT_IN_PROVIDER_CONFIGS.find((p) => p.id === CLAUDE_CLI_PROVIDER_ID);
  if (!builtIn) return settings;

  const migrated: AppSettings = {
    ...settings,
    model: currentClaudeModelId(settings.model),
    secondaryModel: currentClaudeModelId(settings.secondaryModel),
    providers: settings.providers.map((p) => (p.id === CLAUDE_CLI_PROVIDER_ID ? migrateClaudeProvider(p, builtIn) : p)),
  };
  return JSON.stringify(migrated) === JSON.stringify(settings) ? settings : migrated;
}
