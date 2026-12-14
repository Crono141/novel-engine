import type { AppSettings, ProviderConfig, ProviderId } from './types';
import {
  CLAUDE_CLI_PROVIDER_ID,
  CODEX_CLI_PROVIDER_ID,
  LLAMA_SERVER_PROVIDER_ID,
  OLLAMA_CLI_PROVIDER_ID,
} from './constants';

/** The address llama-server starts with before the writer sets one. */
const DEFAULT_LLAMA_SERVER_URL = 'http://127.0.0.1:8080';

/**
 * Which providers the writer has switched on, for each model section of the
 * Writing settings. Only active providers are contacted (at startup and when
 * switched on) and only their models are listed; the others stay untouched —
 * so, for example, Ollama is never started unless the writer chose it.
 */
export type ModelSection = 'primary' | 'secondary' | 'agents';
export type ProviderActivation = Record<ModelSection, ProviderId[]>;

/**
 * The saved activation, or — for settings written before it existed — the
 * providers behind the current choices: the primary's active provider, and
 * whichever provider lists the secondary model (the primary's if none does);
 * none for agent models.
 */
export function resolveProviderActivation(
  settings: Pick<AppSettings, 'providerActivation' | 'activeProviderId' | 'secondaryModel' | 'providers'>,
): ProviderActivation {
  const saved = settings.providerActivation;
  if (saved && Array.isArray(saved.primary) && Array.isArray(saved.secondary)) {
    return {
      primary: unique(saved.primary),
      secondary: unique(saved.secondary),
      agents: unique(Array.isArray(saved.agents) ? saved.agents : []),
    };
  }
  const primary = settings.activeProviderId || CLAUDE_CLI_PROVIDER_ID;
  const secondary = providerListing(settings.secondaryModel, settings.providers)
    ?? (isClaudeCliModel(settings.secondaryModel, settings.providers) ? CLAUDE_CLI_PROVIDER_ID : primary);
  return { primary: [primary], secondary: [secondary], agents: [] };
}

/** Every provider active in any section — the ones the app may contact. */
export function activeProviderIds(activation: ProviderActivation): ProviderId[] {
  return unique([...activation.primary, ...activation.secondary, ...activation.agents]);
}

/** The activation with one provider switched on or off in one section. */
export function withProviderActive(
  activation: ProviderActivation,
  section: ModelSection,
  providerId: ProviderId,
  active: boolean,
): ProviderActivation {
  const current = activation[section].filter((id) => id !== providerId);
  return { ...activation, [section]: active ? [...current, providerId] : current };
}

/**
 * Whether a provider is set up enough to offer in the Writing settings, judged
 * without contacting it: its command-line tool is installed (Claude, Codex,
 * Ollama), the writer gave it an address (llama-server, a remote Ollama) or
 * added it themselves (custom providers). An active provider always counts,
 * so the writer can switch it off.
 */
export function isProviderSetUp(
  config: ProviderConfig,
  settings: Pick<AppSettings, 'hasClaudeCli' | 'hasCodexCli' | 'hasOllamaCli'>,
  activation: ProviderActivation,
): boolean {
  if (activeProviderIds(activation).includes(config.id)) return true;
  switch (config.id) {
    case CLAUDE_CLI_PROVIDER_ID:
      return settings.hasClaudeCli;
    case CODEX_CLI_PROVIDER_ID:
      return settings.hasCodexCli;
    case OLLAMA_CLI_PROVIDER_ID:
      return settings.hasOllamaCli || Boolean(config.baseUrl && !isLocalUrl(config.baseUrl));
    case LLAMA_SERVER_PROVIDER_ID:
      // A saved address other than the built-in default means it was set up.
      return config.configured === true || Boolean(config.baseUrl && config.baseUrl !== DEFAULT_LLAMA_SERVER_URL);
    default:
      return !config.isBuiltIn && config.enabled;
  }
}

function providerListing(modelId: string, providers: ProviderConfig[]): ProviderId | null {
  if (!modelId) return null;
  return providers.find((p) => p.id !== CLAUDE_CLI_PROVIDER_ID && p.models.some((m) => m.id === modelId))?.id ?? null;
}

function isClaudeCliModel(modelId: string, providers: ProviderConfig[]): boolean {
  if (!modelId) return false;
  const claude = providers.find((p) => p.id === CLAUDE_CLI_PROVIDER_ID);
  return /^(?:opus|sonnet|haiku|fable)\b|^claude-/i.test(modelId) || Boolean(claude?.models.some((m) => m.id === modelId));
}

function isLocalUrl(url: string): boolean {
  try {
    const host = new URL(url.startsWith('http') ? url : `http://${url}`).hostname.toLowerCase();
    return host === '127.0.0.1' || host === 'localhost' || host === '::1' || host === '[::1]';
  } catch {
    return false;
  }
}

function unique<T>(items: T[]): T[] {
  return [...new Set(items)];
}
