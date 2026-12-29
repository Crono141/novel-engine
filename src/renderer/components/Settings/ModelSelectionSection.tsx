import { useEffect, useState } from 'react';
import type { CreativeAgentName, ModelInfo, ProviderId } from '@domain/types';
import { AGENT_REGISTRY, CREATIVE_AGENT_NAMES } from '@domain/constants';
import { withAgentModel, withAgentThinkingBudget } from '@domain/agentModels';
import { isProviderSetUp, resolveProviderActivation, type ModelSection } from '@domain/providerActivation';
import { useSettingsStore } from '../../stores/settingsStore';
import { useProviderStore } from '../../stores/providerStore';

/** Thinking budgets offered beside each agent's model (tokens; 0 = off). */
const THINKING_BUDGET_CHOICES = [0, 2000, 4000, 8000, 16000, 24000, 32000];

function formatBudget(tokens: number): string {
  return tokens === 0 ? 'Off' : `${tokens / 1000}k`;
}

function SectionHeading({ children }: { children: React.ReactNode }): React.ReactElement {
  return <h3 className="mb-4 text-lg font-semibold text-zinc-900 dark:text-zinc-100">{children}</h3>;
}

function HelpText({ children }: { children: React.ReactNode }): React.ReactElement {
  return <p className="text-sm text-zinc-500">{children}</p>;
}

/** An on/off switch with a visible label for screen readers. */
function Switch({ checked, disabled, label, title, onChange }: {
  checked: boolean;
  disabled?: boolean;
  label: string;
  title?: string;
  onChange: (next: boolean) => void;
}): React.ReactElement {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      title={title}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`relative inline-flex h-5 w-9 flex-shrink-0 items-center rounded-full transition-colors disabled:cursor-not-allowed disabled:opacity-60 ${
        checked ? 'bg-blue-500' : 'bg-zinc-300 dark:bg-zinc-600'
      }`}
    >
      <span className={`inline-block h-4 w-4 rounded-full bg-white shadow transition-transform ${checked ? 'translate-x-4' : 'translate-x-0.5'}`} />
    </button>
  );
}

/**
 * Primary and secondary model, chosen provider first: each provider that is
 * set up gets a heading with an Active switch, and only active providers list
 * their models. Providers that aren't active are never contacted (switching
 * one on checks it straight away); providers that aren't set up don't appear.
 */
export function ModelSelectionSection({ onOpenProviders, primaryOnly = false }: {
  /** Where "set it up" links go (the Providers tab, or install help during first-run setup). */
  onOpenProviders: () => void;
  /** First-run setup asks only for the primary model. */
  primaryOnly?: boolean;
}): React.ReactElement {
  const { settings, update, load: loadSettings } = useSettingsStore();
  const { providers, load: loadProviders, setDefault } = useProviderStore();
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    loadProviders().catch(console.error);
  }, [loadProviders]);
  // First-run setup can reach this before anything has loaded the settings.
  useEffect(() => {
    if (!settings) loadSettings().catch(console.error);
  }, [settings, loadSettings]);

  if (!settings) return <section className="space-y-6"><SectionHeading>Model Selection</SectionHeading></section>;

  const activation = resolveProviderActivation(settings);
  const setUp = providers.filter((config) => isProviderSetUp(config, settings, activation));

  const handleSelectPrimary = async (model: ModelInfo): Promise<void> => {
    await update({ model: model.id });
    if (model.providerId && model.providerId !== settings.activeProviderId) await setDefault(model.providerId);
  };
  const handleSelectSecondary = async (model: ModelInfo): Promise<void> => {
    await update({ secondaryModel: model.id });
  };
  const handleSelectAgentModel = async (agent: CreativeAgentName, modelId: string): Promise<void> => {
    await update({ agentModels: withAgentModel(settings.agentModels, agent, modelId) });
  };
  const handleSelectAgentThinking = async (agent: CreativeAgentName, value: string): Promise<void> => {
    await update({
      agentThinkingBudgets: withAgentThinkingBudget(settings.agentThinkingBudgets, agent, value === '' ? undefined : Number(value)),
    });
  };

  const handleToggle = async (section: ModelSection, providerId: ProviderId, active: boolean): Promise<void> => {
    setBusy(`${section}:${providerId}`);
    try {
      await window.novelEngine.providers.setActive(section, providerId, active);
      await loadSettings();
      await loadProviders();
    } finally {
      setBusy(null);
    }
  };

  const renderModelButton = (model: ModelInfo, isSelected: boolean, onClick: () => void) => (
    <button
      key={model.id}
      onClick={onClick}
      className={`w-full rounded-lg border p-3 text-left transition-colors ${
        isSelected
          ? 'border-blue-500 bg-blue-500/10'
          : 'border-zinc-300 dark:border-zinc-700 bg-zinc-200/50 dark:bg-zinc-800/50 hover:border-zinc-400 dark:hover:border-zinc-600'
      }`}
    >
      <div className="flex items-center gap-2">
        <div className={`h-4 w-4 flex-shrink-0 rounded-full border-2 ${isSelected ? 'border-blue-500 bg-blue-500' : 'border-zinc-300 dark:border-zinc-600'}`}>
          {isSelected && (
            <div className="flex h-full items-center justify-center">
              <div className="h-1.5 w-1.5 rounded-full bg-white" />
            </div>
          )}
        </div>
        <span className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">{model.label}</span>
        {model.supportsToolUse === false && (
          <span className="rounded bg-amber-500/20 px-2 py-0.5 text-xs text-amber-600 dark:text-amber-400">Text only</span>
        )}
      </div>
      {model.description && <p className="mt-1 pl-6 text-xs text-zinc-500">{model.description}</p>}
    </button>
  );

  // The models chosen for individual agents (agents left on the primary aren't listed).
  const agentChoices = CREATIVE_AGENT_NAMES.map((agent) => settings.agentModels?.[agent]).filter((id): id is string => Boolean(id));

  /**
   * One section's providers, each with its Active switch. The primary and
   * secondary sections list an active provider's models to choose from; the
   * agent section only switches providers on (each agent picks from a list below).
   */
  const renderSection = (section: ModelSection, selectedIds: string[], onSelect?: (model: ModelInfo) => void) => {
    const active = activation[section];
    // A provider whose model is chosen can't be switched off until another model is picked.
    const holders = new Set(
      setUp.filter((c) => active.includes(c.id) && c.models.some((m) => selectedIds.includes(m.id))).map((c) => c.id),
    );
    return (
      <div className="space-y-3">
        {setUp.map((config) => {
          const isActive = active.includes(config.id);
          const checking = busy === `${section}:${config.id}`;
          const reachable = config.enabled && config.models.length > 0;
          return (
            <div key={config.id} className="space-y-2">
              <div className="flex items-center gap-3">
                <h5 className="text-xs font-medium uppercase tracking-wider text-zinc-500 dark:text-zinc-400">{config.name}</h5>
                <div className="ml-auto flex items-center gap-2">
                  <span className="text-xs text-zinc-500">{checking ? 'Checking…' : 'Active'}</span>
                  <Switch
                    checked={isActive}
                    disabled={busy !== null || (isActive && holders.has(config.id))}
                    label={section === 'agents' ? `${config.name} active for agent models` : `${config.name} active for the ${section} model`}
                    title={isActive && holders.has(config.id)
                      ? section === 'agents'
                        ? 'An agent uses a model from this provider — set it back to the primary model first'
                        : 'Your chosen model is from this provider — pick another model first'
                      : undefined}
                    onChange={(next) => void handleToggle(section, config.id, next)}
                  />
                </div>
              </div>
              {isActive && !checking && (reachable
                ? onSelect
                  ? config.models.map((model) => renderModelButton(model, selectedIds.includes(model.id), () => void onSelect(model)))
                  : (
                    <p className="text-xs text-zinc-500">
                      {config.models.length === 1 ? '1 model' : `${config.models.length} models`}: {config.models.map((m) => m.label).join(', ')}
                    </p>
                  )
                : (
                  <p className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-sm text-amber-700 dark:text-amber-300">
                    {config.name} isn't answering{config.baseUrl ? ` at ${config.baseUrl}` : ''}, so its models can't be listed.
                    Check it's running, then{' '}
                    <button className="underline" onClick={() => void handleToggle(section, config.id, true)}>check again</button>
                    {' '}or open{' '}
                    <button className="underline" onClick={onOpenProviders}>its settings</button>.
                  </p>
                ))}
            </div>
          );
        })}
      </div>
    );
  };

  const agentProviders = setUp.filter((c) => activation.agents.includes(c.id) && c.enabled && c.models.length > 0);
  const renderAgentRow = (agent: CreativeAgentName) => {
    const chosen = settings.agentModels?.[agent] ?? '';
    const ownBudget = settings.agentThinkingBudgets?.[agent];
    const offered = agentProviders.some((c) => c.models.some((m) => m.id === chosen));
    return (
      <div key={agent} className="flex items-center gap-3">
        <label htmlFor={`agent-model-${agent}`} className="w-56 flex-shrink-0 text-sm text-zinc-800 dark:text-zinc-200">
          <span className="font-semibold" style={{ color: AGENT_REGISTRY[agent].color }}>{agent}</span>
          <span className="ml-1.5 text-xs text-zinc-500">{AGENT_REGISTRY[agent].role}</span>
        </label>
        <select
          id={`agent-model-${agent}`}
          value={chosen}
          onChange={(e) => void handleSelectAgentModel(agent, e.target.value)}
          className="min-w-0 flex-1 rounded-lg border border-zinc-300 bg-white px-3 py-1.5 text-sm text-zinc-900 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-100"
        >
          <option value="">Primary model{settings.model ? ` (${settings.model})` : ''}</option>
          {chosen && !offered && <option value={chosen}>{chosen} (not available right now)</option>}
          {agentProviders.map((config) => (
            <optgroup key={config.id} label={config.name}>
              {config.models.map((model) => <option key={model.id} value={model.id}>{model.label}</option>)}
            </optgroup>
          ))}
        </select>
        <select
          id={`agent-thinking-${agent}`}
          aria-label={`Thinking budget for ${agent}`}
          title="Thinking budget for this agent (tokens). Default follows the Thinking settings above."
          value={ownBudget === undefined ? '' : String(ownBudget)}
          onChange={(e) => void handleSelectAgentThinking(agent, e.target.value)}
          className="w-36 flex-shrink-0 rounded-lg border border-zinc-300 bg-white px-2 py-1.5 text-sm text-zinc-900 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-100"
        >
          <option value="">Think: default ({formatBudget(AGENT_REGISTRY[agent].thinkingBudget)})</option>
          {ownBudget !== undefined && !THINKING_BUDGET_CHOICES.includes(ownBudget) && (
            <option value={String(ownBudget)}>Think: {formatBudget(ownBudget)}</option>
          )}
          {THINKING_BUDGET_CHOICES.map((tokens) => (
            <option key={tokens} value={String(tokens)}>Think: {formatBudget(tokens)}</option>
          ))}
        </select>
      </div>
    );
  };

  const primaryAvailable = setUp.some((c) => activation.primary.includes(c.id) && c.models.some((m) => m.id === settings.model));

  return (
    <section className="space-y-6">
      {!primaryOnly && <SectionHeading>Model Selection</SectionHeading>}

      {setUp.length === 0 && (
        <p className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-sm text-amber-700 dark:text-amber-300">
          No model provider is set up yet. Install the Claude, Codex or Ollama command-line tool, or give llama-server its address, in{' '}
          <button className="underline" onClick={onOpenProviders}>Providers</button>.
        </p>
      )}

      <div className="space-y-3">
        <div>
          <h4 className="text-sm font-semibold text-zinc-800 dark:text-zinc-200">Primary Model</h4>
          <p className="mt-0.5 text-xs text-zinc-500">
            Used for all agent sessions, chat, revision queue, and hot-take reads, except agents given their own model below.
            Switch on a provider to see its models.
          </p>
        </div>
        {!primaryAvailable && settings.model && setUp.length > 0 && (
          <HelpText>
            Your chosen model, <strong>{settings.model}</strong>, isn't available right now (for example, its server isn't running or has
            another model loaded). Nothing will be sent until it is — start it, or choose another model below.
          </HelpText>
        )}
        {renderSection('primary', [settings.model], handleSelectPrimary)}
      </div>

      {setUp.length > 0 && !primaryOnly && (
        <div className="space-y-3 border-t border-zinc-200 pt-5 dark:border-zinc-800">
          <div>
            <h4 className="text-sm font-semibold text-zinc-800 dark:text-zinc-200">Secondary Model</h4>
            <p className="mt-0.5 text-xs text-zinc-500">
              Used for fast lightweight passes — chapter audits run on this model to save cost or use a local provider.
            </p>
          </div>
          {renderSection('secondary', [settings.secondaryModel], handleSelectSecondary)}
        </div>
      )}

      {setUp.length > 0 && !primaryOnly && (
        <div className="space-y-3 border-t border-zinc-200 pt-5 dark:border-zinc-800">
          <div>
            <h4 className="text-sm font-semibold text-zinc-800 dark:text-zinc-200">Agent Models</h4>
            <p className="mt-0.5 text-xs text-zinc-500">
              Give an agent its own model instead of the primary — for example, a different model for Ghostlight&apos;s first reads.
              Switch on a provider here to choose from its models. Each agent&apos;s thinking budget can be set beside its model:
              models differ a lot in how much thinking they need, and a budget set here wins over the Thinking settings (reading passes that run without thinking still do).
              On llama-server the budget is added to the output cap, and models that take an effort level instead
              (Muse Glimmer) get low under 1.5k, medium under 8k, high under 20k, xhigh above.
            </p>
          </div>
          {renderSection('agents', agentChoices)}
          <div className="space-y-2 pt-1">
            {CREATIVE_AGENT_NAMES.map((agent) => renderAgentRow(agent))}
          </div>
        </div>
      )}
    </section>
  );
}
