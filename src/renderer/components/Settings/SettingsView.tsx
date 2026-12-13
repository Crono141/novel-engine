import { useState, useEffect, useCallback } from 'react';
import { renderMarkdown } from '../../util/renderMarkdown';
import { useSettingsStore } from '../../stores/settingsStore';
import { useBookStore } from '../../stores/bookStore';
import { useModalChatStore } from '../../stores/modalChatStore';
import type { ModelInfo, ProviderId, TourId, UsageSummary } from '@domain/types';
import { isProviderSetUp, resolveProviderActivation, type ModelSection } from '@domain/providerActivation';
import { ProviderSection } from './ProviderSection';
import { useProviderStore } from '../../stores/providerStore';
import { useTourStore } from '../../stores/tourStore';
import { useViewStore } from '../../stores/viewStore';
import { useUpdateStore } from '../../stores/updateStore';
import { PROJECT_URL, RELEASES_URL } from '@domain/constants';

function SectionDivider(): React.ReactElement {
  return <div className="border-b border-zinc-200 dark:border-zinc-800" />;
}

function SectionHeading({ children }: { children: React.ReactNode }): React.ReactElement {
  return <h3 className="mb-4 text-lg font-semibold text-zinc-900 dark:text-zinc-100">{children}</h3>;
}

function HelpText({ children }: { children: React.ReactNode }): React.ReactElement {
  return <p className="text-sm text-zinc-500">{children}</p>;
}

function BuiltInCliStatusSection(): React.ReactElement {
  const { settings, detectClaudeCli, detectCodexCli, load: loadSettings } = useSettingsStore();
  const loadProviders = useProviderStore((state) => state.load);
  const [checking, setChecking] = useState<'claude' | 'codex' | 'ollama' | null>(null);

  const handleRecheckClaude = useCallback(async () => {
    setChecking('claude');
    await detectClaudeCli();
    setChecking(null);
  }, [detectClaudeCli]);

  const handleRecheckCodex = useCallback(async () => {
    setChecking('codex');
    await detectCodexCli();
    setChecking(null);
  }, [detectCodexCli]);

  const handleRecheckOllama = useCallback(async () => {
    setChecking('ollama');
    try {
      await window.novelEngine.settings.detectOllamaCli();
      await loadSettings();
      await loadProviders();
    } finally {
      setChecking(null);
    }
  }, [loadSettings, loadProviders]);

  const rows = [
    {
      id: 'claude' as const,
      name: 'Claude CLI',
      connected: settings?.hasClaudeCli ?? false,
      checking: checking === 'claude',
      onRecheck: handleRecheckClaude,
      docsUrl: 'https://docs.anthropic.com/en/docs/claude-code',
    },
    {
      id: 'codex' as const,
      name: 'Codex CLI',
      connected: settings?.hasCodexCli ?? false,
      checking: checking === 'codex',
      onRecheck: handleRecheckCodex,
      docsUrl: 'https://developers.openai.com/codex/cli',
    },
    {
      id: 'ollama' as const,
      name: 'Ollama CLI',
      connected: settings?.hasOllamaCli ?? false,
      checking: checking === 'ollama',
      onRecheck: handleRecheckOllama,
      docsUrl: 'https://ollama.com/download',
    },
  ];

  return (
    <section className="space-y-3">
      <SectionHeading>Built-in CLI Status</SectionHeading>
      <HelpText>Re-check local command-line providers. Ollama models appear after `ollama pull model-name` and are discovered from `ollama list`; provider cards test remote endpoints.</HelpText>
      <div className="space-y-2">
        {rows.map((row) => (
          <div key={row.id} className="flex items-center gap-3 rounded-lg border border-zinc-300 dark:border-zinc-700 bg-zinc-100 dark:bg-zinc-800 px-3 py-2">
            <span className={`h-3 w-3 rounded-full ${row.connected ? 'bg-green-500' : 'bg-red-500'}`} />
            <div>
              <span className="text-sm font-medium text-zinc-900 dark:text-zinc-100">{row.name}</span>
              <span className={`ml-2 text-xs ${row.connected ? 'text-green-600 dark:text-green-400' : 'text-red-600 dark:text-red-400'}`}>
                {row.connected ? 'Connected' : 'Not connected'}
              </span>
            </div>
            <button
              onClick={row.onRecheck}
              disabled={checking !== null}
              className="ml-auto rounded-md border border-zinc-300 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-900 px-3 py-1.5 text-xs font-medium text-zinc-700 dark:text-zinc-300 transition-colors hover:bg-zinc-200 dark:hover:bg-zinc-700 disabled:opacity-50"
            >
              {row.checking ? 'Checking...' : 'Re-check'}
            </button>
            {!row.connected && (
              <button
                onClick={() => window.novelEngine.shell.openExternal(row.docsUrl)}
                className="text-xs text-blue-600 dark:text-blue-400 underline decoration-blue-600/30 dark:decoration-blue-400/30 transition-colors hover:text-blue-600 dark:hover:text-blue-300"
              >
                Install
              </button>
            )}
          </div>
        ))}
      </div>
    </section>
  );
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
function ModelSelectionSection({ onOpenProviders }: { onOpenProviders: () => void }): React.ReactElement {
  const { settings, update, load: loadSettings } = useSettingsStore();
  const { providers, load: loadProviders, setDefault } = useProviderStore();
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    loadProviders().catch(console.error);
  }, [loadProviders]);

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

  const renderSection = (section: ModelSection, selectedId: string, onSelect: (model: ModelInfo) => void) => {
    const active = activation[section];
    // The provider whose model is chosen can't be switched off until another model is picked.
    const holder = setUp.find((c) => active.includes(c.id) && c.models.some((m) => m.id === selectedId))?.id;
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
                    disabled={busy !== null || (isActive && holder === config.id)}
                    label={`${config.name} active for the ${section} model`}
                    title={isActive && holder === config.id ? 'Your chosen model is from this provider — pick another model first' : undefined}
                    onChange={(next) => void handleToggle(section, config.id, next)}
                  />
                </div>
              </div>
              {isActive && !checking && (reachable
                ? config.models.map((model) => renderModelButton(model, selectedId === model.id, () => void onSelect(model)))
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

  const primaryAvailable = setUp.some((c) => activation.primary.includes(c.id) && c.models.some((m) => m.id === settings.model));

  return (
    <section className="space-y-6">
      <SectionHeading>Model Selection</SectionHeading>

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
            Used for all agent sessions, chat, revision queue, and hot-take reads. Switch on a provider to see its models.
          </p>
        </div>
        {!primaryAvailable && settings.model && setUp.length > 0 && (
          <HelpText>
            Your chosen model, <strong>{settings.model}</strong>, isn't available right now (for example, its server isn't running or has
            another model loaded). Nothing will be sent until it is — start it, or choose another model below.
          </HelpText>
        )}
        {renderSection('primary', settings.model, handleSelectPrimary)}
      </div>

      {setUp.length > 0 && (
        <div className="space-y-3 border-t border-zinc-200 pt-5 dark:border-zinc-800">
          <div>
            <h4 className="text-sm font-semibold text-zinc-800 dark:text-zinc-200">Secondary Model</h4>
            <p className="mt-0.5 text-xs text-zinc-500">
              Used for fast lightweight passes — chapter audits run on this model to save cost or use a local provider.
            </p>
          </div>
          {renderSection('secondary', settings.secondaryModel, handleSelectSecondary)}
        </div>
      )}
    </section>
  );
}

function ThinkingSection(): React.ReactElement {
  const { settings, update } = useSettingsStore();

  const enableThinking = settings?.enableThinking ?? false;
  const thinkingBudget = settings?.thinkingBudget ?? 10000;
  const overrideThinkingBudget = settings?.overrideThinkingBudget ?? false;
  const autoCollapse = settings?.autoCollapseThinking ?? true;

  const formatBudget = (value: number): string => {
    if (value >= 1000) {
      return `${Math.round(value / 1000)}K`;
    }
    return String(value);
  };

  return (
    <section className="space-y-4">
      <SectionHeading>Extended Thinking</SectionHeading>

      <label className="flex cursor-pointer items-center gap-3">
        <input
          type="checkbox"
          checked={enableThinking}
          onChange={(e) => update({ enableThinking: e.target.checked })}
          className="h-4 w-4 rounded border-zinc-300 dark:border-zinc-600 bg-zinc-100 dark:bg-zinc-800 text-blue-500 focus:ring-2 focus:ring-blue-500 focus:ring-offset-0"
        />
        <span className="text-sm text-zinc-700 dark:text-zinc-300">Show agent thinking</span>
      </label>

      <label className="flex cursor-pointer items-center gap-3">
        <input
          type="checkbox"
          checked={overrideThinkingBudget}
          onChange={(e) => update({ overrideThinkingBudget: e.target.checked })}
          disabled={!enableThinking}
          className="h-4 w-4 rounded border-zinc-300 dark:border-zinc-600 bg-zinc-100 dark:bg-zinc-800 text-blue-500 focus:ring-2 focus:ring-blue-500 focus:ring-offset-0 disabled:opacity-40"
        />
        <div>
          <span className={`text-sm ${enableThinking ? 'text-zinc-700 dark:text-zinc-300' : 'text-zinc-400 dark:text-zinc-600'}`}>
            Override per-agent thinking budgets
          </span>
          <p className={`text-xs ${enableThinking && overrideThinkingBudget ? 'text-amber-500' : 'text-zinc-500'}`}>
            {overrideThinkingBudget && enableThinking
              ? `All agents will use ${thinkingBudget.toLocaleString()} tokens for thinking`
              : 'Each agent uses its own default thinking budget (Spark 8K, Verity 10K, Lumen 16K, etc.)'}
          </p>
        </div>
      </label>

      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <span className="text-sm text-zinc-700 dark:text-zinc-300">
            {overrideThinkingBudget && enableThinking ? 'Global thinking budget' : 'Default thinking budget'}
          </span>
          <span className="text-sm font-medium text-zinc-800 dark:text-zinc-200">
            {thinkingBudget.toLocaleString()} tokens
          </span>
        </div>
        <input
          type="range"
          min={1024}
          max={32000}
          step={1024}
          value={thinkingBudget}
          onChange={(e) => update({ thinkingBudget: Number(e.target.value) })}
          className="w-full accent-blue-500"
        />
        <div className="flex justify-between text-xs text-zinc-500">
          <span>{formatBudget(1024)} (quick)</span>
          <span>{formatBudget(10240)} (default)</span>
          <span>{formatBudget(32000)} (deep)</span>
        </div>
      </div>

      <label className="flex cursor-pointer items-center gap-3">
        <input
          type="checkbox"
          checked={autoCollapse}
          onChange={(e) => update({ autoCollapseThinking: e.target.checked })}
          className="h-4 w-4 rounded border-zinc-300 dark:border-zinc-600 bg-zinc-100 dark:bg-zinc-800 text-blue-500 focus:ring-2 focus:ring-blue-500 focus:ring-offset-0"
        />
        <span className="text-sm text-zinc-700 dark:text-zinc-300">Keep the agent's thinking collapsed (click to open)</span>
      </label>

      <label className="flex cursor-pointer items-center gap-3">
        <input
          type="checkbox"
          checked={settings?.autoTitleChats ?? true}
          onChange={(e) => update({ autoTitleChats: e.target.checked })}
          className="h-4 w-4 rounded border-zinc-300 dark:border-zinc-600 bg-zinc-100 dark:bg-zinc-800 text-blue-500 focus:ring-2 focus:ring-blue-500 focus:ring-offset-0"
        />
        <span className="text-sm text-zinc-700 dark:text-zinc-300">
          Give new chats a short title after the first reply (one small extra request to the chat's model)
        </span>
      </label>
    </section>
  );
}

function NotificationsSection(): React.ReactElement {
  const { settings, update } = useSettingsStore();
  const enabled = settings?.enableNotifications ?? true;

  return (
    <section className="space-y-3">
      <SectionHeading>Notifications</SectionHeading>
      <label className="flex cursor-pointer items-center gap-3">
        <input
          type="checkbox"
          checked={enabled}
          onChange={(e) => update({ enableNotifications: e.target.checked })}
          className="h-4 w-4 rounded border-zinc-300 dark:border-zinc-600 bg-zinc-100 dark:bg-zinc-800 text-blue-500 focus:ring-2 focus:ring-blue-500 focus:ring-offset-0"
        />
        <span className="text-sm text-zinc-700 dark:text-zinc-300">
          Show OS notifications when agents finish
        </span>
      </label>
      <HelpText>
        Get notified when a chat response, build, or revision session completes while the app is in the background
      </HelpText>
    </section>
  );
}

function AppearanceSection(): React.ReactElement {
  const { settings, update } = useSettingsStore();
  const currentTheme = settings?.theme ?? 'dark';

  const themes = [
    { value: 'dark' as const, label: 'Dark', description: 'Always use dark theme' },
    { value: 'light' as const, label: 'Light', description: 'Always use light theme' },
    { value: 'system' as const, label: 'System', description: 'Follow your OS appearance setting' },
  ];

  return (
    <section className="space-y-3">
      <SectionHeading>Appearance</SectionHeading>
      <div className="space-y-2">
        {themes.map(({ value, label, description }) => (
          <label
            key={value}
            className="flex cursor-pointer items-center gap-3"
          >
            <input
              type="radio"
              name="theme"
              value={value}
              checked={currentTheme === value}
              onChange={() => update({ theme: value })}
              className="h-4 w-4 border-zinc-300 bg-white text-blue-500 focus:ring-2 focus:ring-blue-500 dark:border-zinc-600 dark:bg-zinc-800"
            />
            <div>
              <span className="text-sm text-zinc-700 dark:text-zinc-300">{label}</span>
              <p className="text-xs text-zinc-500">{description}</p>
            </div>
          </label>
        ))}
      </div>
    </section>
  );
}

function UsageSection(): React.ReactElement {
  const [summary, setSummary] = useState<UsageSummary | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    window.novelEngine.usage
      .summary()
      .then(setSummary)
      .catch(console.error)
      .finally(() => setLoading(false));
  }, []);

  const formatTokens = (tokens: number): string => {
    if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1)}M`;
    if (tokens >= 1_000) return `${(tokens / 1_000).toFixed(1)}K`;
    return String(tokens);
  };

  if (loading) {
    return (
      <section className="space-y-3">
        <SectionHeading>Token Usage Summary</SectionHeading>
        <HelpText>Loading usage data...</HelpText>
      </section>
    );
  }

  const hasUsage = summary && summary.conversationCount > 0;

  return (
    <section className="space-y-3">
      <SectionHeading>Token Usage Summary</SectionHeading>

      {!hasUsage ? (
        <HelpText>No usage data yet</HelpText>
      ) : (
        <div className="space-y-2 rounded-lg border border-zinc-300 dark:border-zinc-700 bg-zinc-200/50 dark:bg-zinc-800/50 p-4">
          <div className="flex items-center justify-between">
            <span className="text-sm text-zinc-500 dark:text-zinc-400">Total tokens used</span>
            <span className="text-sm font-medium text-zinc-800 dark:text-zinc-200">
              {formatTokens(
                summary.totalInputTokens +
                  summary.totalOutputTokens +
                  summary.totalThinkingTokens,
              )}
            </span>
          </div>
          <div className="flex items-center justify-between">
            <span className="text-sm text-zinc-500 dark:text-zinc-400">Input</span>
            <span className="text-sm text-zinc-700 dark:text-zinc-300">
              {formatTokens(summary.totalInputTokens)}
            </span>
          </div>
          <div className="flex items-center justify-between">
            <span className="text-sm text-zinc-500 dark:text-zinc-400">Output</span>
            <span className="text-sm text-zinc-700 dark:text-zinc-300">
              {formatTokens(summary.totalOutputTokens)}
            </span>
          </div>
          <div className="flex items-center justify-between">
            <span className="text-sm text-zinc-500 dark:text-zinc-400">Thinking</span>
            <span className="text-sm text-zinc-700 dark:text-zinc-300">
              {formatTokens(summary.totalThinkingTokens)}
            </span>
          </div>
          <div className="mt-2 border-t border-zinc-300 dark:border-zinc-700 pt-2">
            <div className="flex items-center justify-between">
              <span className="text-sm text-zinc-500 dark:text-zinc-400">Conversations</span>
              <span className="text-sm text-zinc-700 dark:text-zinc-300">{summary.conversationCount}</span>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}

function CatalogExportSection(): React.ReactElement {
  const [exporting, setExporting] = useState(false);
  const [lastExport, setLastExport] = useState<string | null>(null);

  const handleExport = useCallback(async () => {
    setExporting(true);
    setLastExport(null);
    try {
      const savedPath = await window.novelEngine.catalog.exportZip();
      if (savedPath) {
        setLastExport(savedPath);
      }
    } catch (error) {
      console.error('Failed to export catalog:', error);
    } finally {
      setExporting(false);
    }
  }, []);

  return (
    <section className="space-y-3">
      <SectionHeading>Catalog Export</SectionHeading>
      <HelpText>
        Export all your books as a single ZIP archive. Includes all source files, chapters, and build outputs.
      </HelpText>
      <button
        onClick={handleExport}
        disabled={exporting}
        className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-blue-700 disabled:opacity-50"
      >
        {exporting ? 'Exporting...' : 'Export All Books to ZIP'}
      </button>
      {lastExport && (
        <div className="flex items-center gap-2 text-sm text-green-600 dark:text-green-400">
          <span>Saved to:</span>
          <button
            onClick={() => window.novelEngine.shell.openPath(lastExport)}
            className="underline decoration-green-600/30 dark:decoration-green-400/30 hover:text-green-700 dark:hover:text-green-300"
          >
            {lastExport}
          </button>
        </div>
      )}
    </section>
  );
}

function AuthorProfileSection(): React.ReactElement {
  const { settings, update } = useSettingsStore();
  const [authorName, setAuthorName] = useState('');
  const [authorProfile, setAuthorProfile] = useState('');
  const [loading, setLoading] = useState(true);
  const [showManualEdit, setShowManualEdit] = useState(false);
  const [editableProfile, setEditableProfile] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setAuthorName(settings?.authorName ?? '');
    window.novelEngine.settings
      .loadAuthorProfile()
      .then((profile) => {
        setAuthorProfile(profile);
        setEditableProfile(profile);
      })
      .catch(console.error)
      .finally(() => setLoading(false));
  }, [settings?.authorName]);

  const handleAuthorNameChange = useCallback(
    async (name: string) => {
      setAuthorName(name);
      await update({ authorName: name });
    },
    [update],
  );

  const openModal = useModalChatStore((s) => s.open);

  const handleEditWithVerity = useCallback(async () => {
    const { activeSlug } = useBookStore.getState();
    await openModal('author-profile', activeSlug || '');
  }, [openModal]);

  const handleSaveManual = useCallback(async () => {
    setSaving(true);
    try {
      await window.novelEngine.settings.saveAuthorProfile(editableProfile);
      setAuthorProfile(editableProfile);
      setShowManualEdit(false);
    } catch (error) {
      console.error('Failed to save author profile:', error);
    } finally {
      setSaving(false);
    }
  }, [editableProfile]);

  if (loading) {
    return (
      <section className="space-y-3">
        <SectionHeading>Author Profile</SectionHeading>
        <HelpText>Loading...</HelpText>
      </section>
    );
  }

  return (
    <section className="space-y-4">
      <SectionHeading>Author Profile</SectionHeading>

      {/* Author name */}
      <div className="space-y-1">
        <label className="block text-sm text-zinc-500 dark:text-zinc-400">
          Your name (as it appears on book covers)
        </label>
        <input
          type="text"
          value={authorName}
          onChange={(e) => handleAuthorNameChange(e.target.value)}
          className="w-full rounded-lg border border-zinc-300 dark:border-zinc-700 bg-zinc-100 dark:bg-zinc-800 px-4 py-3 text-zinc-900 dark:text-zinc-100 placeholder-zinc-400 dark:placeholder-zinc-500 focus:border-blue-500 focus:ring-2 focus:ring-blue-500 focus:outline-none"
        />
      </div>

      {/* Profile content preview */}
      <div className="space-y-1">
        <label className="block text-sm text-zinc-500 dark:text-zinc-400">
          Your creative DNA — loaded by agents to understand your writing identity
        </label>
        <div className="max-h-48 overflow-y-auto rounded-lg border border-zinc-300 dark:border-zinc-700 bg-zinc-100 dark:bg-zinc-800 p-4">
          {authorProfile ? (
            <div
              className="prose dark:prose-invert prose-sm"
              dangerouslySetInnerHTML={{ __html: renderMarkdown(authorProfile) }}
            />
          ) : (
            <p className="italic text-zinc-500">No author profile yet.</p>
          )}
        </div>
      </div>

      {/* Action buttons */}
      <div className="flex gap-3">
        <button
          onClick={handleEditWithVerity}
          className="flex items-center gap-2 rounded-lg bg-purple-600 px-4 py-2 text-sm text-white transition-colors hover:bg-purple-700"
        >
          <span>🎙</span>
          {authorProfile ? 'Refine with Verity' : 'Set Up with Verity'}
        </button>
        <button
          onClick={() => {
            setEditableProfile(authorProfile);
            setShowManualEdit(true);
          }}
          className="rounded-lg border border-zinc-300 dark:border-zinc-700 px-4 py-2 text-sm text-zinc-500 dark:text-zinc-400 transition-colors hover:text-zinc-800 dark:hover:text-zinc-200"
        >
          Edit Manually
        </button>
      </div>

      {/* Manual edit textarea (hidden by default) */}
      {showManualEdit && (
        <div className="mt-4">
          <textarea
            value={editableProfile}
            onChange={(e) => setEditableProfile(e.target.value)}
            rows={8}
            className="w-full resize-y rounded-lg border border-zinc-300 dark:border-zinc-700 bg-zinc-100 dark:bg-zinc-800 px-4 py-3 text-zinc-900 dark:text-zinc-100 placeholder-zinc-400 dark:placeholder-zinc-500 focus:border-blue-500 focus:ring-2 focus:ring-blue-500 focus:outline-none"
            placeholder="What genres do you write? What's your style? Who are your influences?"
          />
          <div className="mt-2 flex gap-2">
            <button
              onClick={handleSaveManual}
              disabled={saving}
              className="rounded-lg bg-blue-600 px-4 py-2 text-sm text-white hover:bg-blue-700 disabled:opacity-50"
            >
              {saving ? 'Saving...' : 'Save'}
            </button>
            <button
              onClick={() => setShowManualEdit(false)}
              className="text-sm text-zinc-500 dark:text-zinc-400 hover:text-zinc-800 dark:hover:text-zinc-200"
            >
              Cancel
            </button>
          </div>
        </div>
      )}
    </section>
  );
}

function AboutSection(): React.ReactElement {
  const { settings, update } = useSettingsStore();
  const { result, checking, check } = useUpdateStore();
  const [version, setVersion] = useState<string | null>(null);
  const autoCheck = settings?.checkForUpdates ?? true;

  useEffect(() => {
    window.novelEngine.updates
      .currentVersion()
      .then(setVersion)
      .catch((err: unknown) => console.error('Failed to read app version:', err));
  }, []);

  let status: React.ReactNode = null;
  if (checking) status = 'Checking…';
  else if (result?.error) status = `Couldn't check for updates: ${result.error}`;
  else if (result?.updateAvailable) {
    status = (
      <>
        Version {result.latestVersion} is available.{' '}
        <button
          onClick={() => void window.novelEngine.shell.openExternal(result.releaseUrl ?? RELEASES_URL)}
          className="text-blue-600 underline dark:text-blue-400"
        >
          Download
        </button>
      </>
    );
  } else if (result) status = `You're up to date (v${result.currentVersion}).`;

  return (
    <section className="space-y-3">
      <SectionHeading>About</SectionHeading>
      <div className="space-y-2">
        <p className="text-sm text-zinc-700 dark:text-zinc-300">
          <span className="font-medium">Novel Engine</span> {version ? `v${version}` : ''} — community fork
        </p>
        <HelpText>Powered by selectable AI backends: Claude CLI, Codex CLI, Ollama CLI, llama-server, and OpenAI-compatible providers.</HelpText>
        <div className="flex items-center gap-3">
          <button
            onClick={() => void check()}
            disabled={checking}
            className="rounded-md border border-zinc-300 px-3 py-1 text-sm text-zinc-700 transition-colors hover:bg-zinc-100 disabled:opacity-50 dark:border-zinc-600 dark:text-zinc-300 dark:hover:bg-zinc-800"
          >
            Check for updates
          </button>
          {status && <span className="text-sm text-zinc-600 dark:text-zinc-400">{status}</span>}
        </div>
        <label className="flex cursor-pointer items-center gap-3">
          <input
            type="checkbox"
            checked={autoCheck}
            onChange={(e) => update({ checkForUpdates: e.target.checked })}
            className="h-4 w-4 rounded border-zinc-300 dark:border-zinc-600 bg-zinc-100 dark:bg-zinc-800 text-blue-500 focus:ring-2 focus:ring-blue-500 focus:ring-offset-0"
          />
          <span className="text-sm text-zinc-700 dark:text-zinc-300">Check for updates when Novel Engine starts</span>
        </label>
        <HelpText>Asks GitHub whether a newer release has been published. Nothing about you or your writing is sent.</HelpText>
        <div className="flex gap-4">
          <button
            onClick={() => void window.novelEngine.shell.openExternal(PROJECT_URL)}
            className="text-sm text-blue-600 dark:text-blue-400 underline decoration-blue-600/30 dark:decoration-blue-400/30 transition-colors hover:text-blue-600 dark:hover:text-blue-300"
          >
            GitHub
          </button>
          <button
            onClick={() => void window.novelEngine.shell.openExternal(RELEASES_URL)}
            className="text-sm text-blue-600 dark:text-blue-400 underline decoration-blue-600/30 dark:decoration-blue-400/30 transition-colors hover:text-blue-600 dark:hover:text-blue-300"
          >
            Releases
          </button>
        </div>
      </div>
    </section>
  );
}

const TOUR_INFO: { id: TourId; label: string; description: string }[] = [
  { id: 'welcome', label: 'Welcome Tour', description: 'Overview of the main UI areas' },
  { id: 'first-book', label: 'First Book Guide', description: 'Pitch to scaffold workflow' },
  { id: 'pipeline-intro', label: 'Pipeline Deep Dive', description: 'All 14 phases explained' },
];

function GuidedToursSection(): React.ReactElement {
  const isTourCompleted = useTourStore((s) => s.isTourCompleted);
  const resetTour = useTourStore((s) => s.resetTour);
  const startTour = useTourStore((s) => s.startTour);
  const navigate = useViewStore((s) => s.navigate);

  const handleReplay = async (tourId: TourId) => {
    await resetTour(tourId);
    navigate('workspace');
    setTimeout(() => {
      startTour(tourId);
    }, 300);
  };

  return (
    <div>
      <SectionHeading>Guided Tours</SectionHeading>
      <p className="mb-4 text-sm text-zinc-500 dark:text-zinc-400">
        Replay the guided tours to refresh your memory of how the app works.
      </p>
      <div className="space-y-2">
        {TOUR_INFO.map((tour) => {
          const completed = isTourCompleted(tour.id);
          return (
            <div key={tour.id} className="flex items-center gap-3">
              <button
                onClick={() => handleReplay(tour.id)}
                className="rounded-lg border border-zinc-300 dark:border-zinc-700 px-4 py-2 text-sm hover:bg-zinc-100 dark:hover:bg-zinc-800 transition-colors text-zinc-900 dark:text-zinc-100"
              >
                {tour.label}
              </button>
              <span className="text-xs text-zinc-500 dark:text-zinc-400">{tour.description}</span>
              {completed && (
                <span className="text-green-500 text-sm" title="Tour completed">✓</span>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

type SettingsTab = 'writing' | 'providers' | 'appearance' | 'profile';

const TAB_LABELS: Record<SettingsTab, string> = {
  writing: '✍️ Writing',
  providers: '🔌 Providers',
  appearance: '🎨 Appearance',
  profile: '👤 Profile',
};

export function SettingsView(): React.ReactElement {
  const [activeTab, setActiveTab] = useState<SettingsTab>('writing');

  return (
    <div className="flex h-full flex-col bg-ne-bg0">
      {/* Tab bar */}
      <div className="flex shrink-0 border-b border-ne-line bg-ne-bg0 px-6 pt-4">
        {(['writing', 'providers', 'appearance', 'profile'] as SettingsTab[]).map((tab) => (
          <button
            key={tab}
            onClick={() => setActiveTab(tab)}
            className={`mr-1 px-4 py-2 text-sm font-medium transition-colors ${
              activeTab === tab
                ? 'border-b-2 border-ne-brass text-ne-ink'
                : 'text-ne-ink-faint hover:text-ne-ink-dim'
            }`}
          >
            {TAB_LABELS[tab]}
          </button>
        ))}
      </div>

      {/* Tab content */}
      <div className="flex-1 overflow-y-auto">
        <div className="mx-auto max-w-[700px] space-y-8 px-6 py-8">

          {activeTab === 'writing' && (
            <>
              <ModelSelectionSection onOpenProviders={() => setActiveTab('providers')} />
              <SectionDivider />
              <ThinkingSection />
            </>
          )}

          {activeTab === 'providers' && (
            <>
              <BuiltInCliStatusSection />
              <SectionDivider />
              <ProviderSection />
            </>
          )}

          {activeTab === 'appearance' && (
            <>
              <AppearanceSection />
              <SectionDivider />
              <NotificationsSection />
              <SectionDivider />
              <AboutSection />
            </>
          )}

          {activeTab === 'profile' && (
            <>
              <AuthorProfileSection />
              <SectionDivider />
              <GuidedToursSection />
              <SectionDivider />
              <UsageSection />
              <SectionDivider />
              <CatalogExportSection />
            </>
          )}

        </div>
      </div>
    </div>
  );
}
