import { describe, it, expect, vi } from 'vitest';
import { screen, fireEvent, waitFor } from '@testing-library/react';
import type { ModelInfo, ProviderConfig, ProviderId } from '@domain/types';
import { SettingsView } from './SettingsView';
import { useSettingsStore } from '../../stores/settingsStore';
import { useProviderStore } from '../../stores/providerStore';
import { useTourStore } from '../../stores/tourStore';
import { useViewStore } from '../../stores/viewStore';
import { useUpdateStore } from '../../stores/updateStore';
import { renderApp, type StoreSeed } from '../../../test/renderWithState';
import { resetStoresBeforeEach } from '../../../test/resetStores';
import { makeAppSettings, makeUpdateCheckResult, type BridgeOverrides } from '../../../test/novelEngineMock';

resetStoresBeforeEach(useSettingsStore, useProviderStore, useTourStore, useViewStore, useUpdateStore);

function model(id: string, providerId: string): ModelInfo {
  return { id, label: id.toUpperCase(), description: '', providerId: providerId as ProviderId };
}

function provider(id: string, overrides: Partial<ProviderConfig> = {}): ProviderConfig {
  return {
    id: id as ProviderId,
    type: 'openai-compatible',
    name: id.toUpperCase(),
    enabled: true,
    isBuiltIn: false,
    models: [model(`${id}-model`, id)],
    capabilities: ['tool-use'],
    ...overrides,
  };
}

/** A set up, an unused but set up B, and a llama-server nobody gave an address. */
const PROVIDERS = [
  provider('prov-a'),
  provider('prov-b'),
  provider('llama-server', { type: 'llama-server', name: 'llama-server', isBuiltIn: true, enabled: false, models: [], baseUrl: 'http://127.0.0.1:8080' }),
];

function renderSettings(opts: { bridge?: BridgeOverrides; stores?: StoreSeed; providers?: ProviderConfig[] } = {}) {
  return renderApp(<SettingsView />, {
    stores: [
      [useSettingsStore, {
        settings: makeAppSettings({
          activeProviderId: 'prov-a' as ProviderId,
          model: 'prov-a-model',
          secondaryModel: 'prov-a-model',
          providerActivation: { primary: ['prov-a' as ProviderId], secondary: ['prov-a' as ProviderId] },
        }),
      }],
      ...(opts.stores ?? []),
    ],
    bridge: {
      providers: { list: vi.fn(async () => opts.providers ?? PROVIDERS) },
      ...opts.bridge,
    },
  });
}

describe('SettingsView', () => {
  it('opens on the Writing tab and points to Providers when nothing is set up', async () => {
    renderSettings({ providers: [] });

    expect(screen.getByText('Model Selection')).toBeInTheDocument();
    expect(await screen.findByText(/No model provider is set up yet/)).toBeInTheDocument();
    // Other tabs' content is not mounted
    expect(screen.queryByText('Built-in CLI Status')).not.toBeInTheDocument();
  });

  it('shows set-up providers with an Active switch; only active ones list models', async () => {
    renderSettings();

    const primaryA = await screen.findByRole('switch', { name: 'PROV-A active for the primary model' });
    expect(primaryA).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByRole('switch', { name: 'PROV-B active for the primary model' })).toHaveAttribute('aria-checked', 'false');
    // A's model is listed (in both sections); B's isn't, since B is off.
    expect(screen.getAllByRole('button', { name: /PROV-A-MODEL/ })).toHaveLength(2);
    expect(screen.queryByRole('button', { name: /PROV-B-MODEL/ })).not.toBeInTheDocument();
    // llama-server has no address yet: not offered at all.
    expect(screen.queryByText('llama-server')).not.toBeInTheDocument();
  });

  it('switching a provider on asks the app to activate it for that section only', async () => {
    const { bridge } = renderSettings();
    fireEvent.click(await screen.findByRole('switch', { name: 'PROV-B active for the secondary model' }));
    await waitFor(() => expect(bridge.providers.setActive).toHaveBeenCalledWith('secondary', 'prov-b', true));
  });

  it("the provider of the chosen model can't be switched off", async () => {
    renderSettings();
    expect(await screen.findByRole('switch', { name: 'PROV-A active for the primary model' })).toBeDisabled();
    expect(screen.getByRole('switch', { name: 'PROV-B active for the primary model' })).toBeEnabled();
  });

  it('an active provider that does not answer says so instead of listing models', async () => {
    renderSettings({
      providers: [provider('prov-a'), provider('prov-b', { enabled: false, models: [], baseUrl: 'http://10.0.0.5:8101' })],
      stores: [[useSettingsStore, {
        settings: makeAppSettings({
          activeProviderId: 'prov-a' as ProviderId,
          model: 'prov-a-model',
          providerActivation: { primary: ['prov-a' as ProviderId, 'prov-b' as ProviderId], secondary: ['prov-a' as ProviderId] },
        }),
      }]],
    });
    expect(await screen.findByText(/PROV-B isn't answering at http:\/\/10\.0\.0\.5:8101/)).toBeInTheDocument();
  });

  it('selecting a primary model saves it and switches the default provider', async () => {
    const { bridge } = renderSettings({
      stores: [[useSettingsStore, {
        settings: makeAppSettings({
          activeProviderId: 'prov-a' as ProviderId,
          model: 'prov-a-model',
          providerActivation: { primary: ['prov-a' as ProviderId, 'prov-b' as ProviderId], secondary: ['prov-a' as ProviderId] },
        }),
      }]],
    });
    fireEvent.click(await screen.findByRole('button', { name: /PROV-B-MODEL/ }));
    await waitFor(() => expect(bridge.settings.update).toHaveBeenCalledWith({ model: 'prov-b-model' }));
    await waitFor(() => expect(bridge.providers.setDefault).toHaveBeenCalledWith('prov-b'));
  });

  it('selecting a secondary model never switches the provider', async () => {
    const { bridge } = renderSettings({
      stores: [[useSettingsStore, {
        settings: makeAppSettings({
          activeProviderId: 'prov-a' as ProviderId,
          model: 'prov-a-model',
          providerActivation: { primary: ['prov-a' as ProviderId], secondary: ['prov-a' as ProviderId, 'prov-b' as ProviderId] },
        }),
      }]],
    });
    fireEvent.click(await screen.findByRole('button', { name: /PROV-B-MODEL/ }));
    await waitFor(() => expect(bridge.settings.update).toHaveBeenCalledWith({ secondaryModel: 'prov-b-model' }));
    expect(bridge.providers.setDefault).not.toHaveBeenCalled();
  });

  it('agents use the primary model until given their own, chosen from providers switched on for agents', async () => {
    const { bridge } = renderSettings({
      stores: [[useSettingsStore, {
        settings: makeAppSettings({
          activeProviderId: 'prov-a' as ProviderId,
          model: 'prov-a-model',
          providerActivation: { primary: ['prov-a' as ProviderId], secondary: ['prov-a' as ProviderId], agents: ['prov-b' as ProviderId] },
        }),
      }]],
    });
    const ghostlight = await screen.findByRole('combobox', { name: /^Ghostlight/ });
    expect(ghostlight).toHaveValue('');
    expect(screen.getByRole('switch', { name: 'PROV-B active for agent models' })).toHaveAttribute('aria-checked', 'true');
    // Only providers switched on for agents are offered.
    expect(screen.getAllByRole('option', { name: 'PROV-B-MODEL' }).length).toBeGreaterThan(0);
    expect(screen.queryByRole('option', { name: 'PROV-A-MODEL' })).not.toBeInTheDocument();

    fireEvent.change(ghostlight, { target: { value: 'prov-b-model' } });
    await waitFor(() => expect(bridge.settings.update).toHaveBeenCalledWith({ agentModels: { Ghostlight: 'prov-b-model' } }));
    expect(bridge.providers.setDefault).not.toHaveBeenCalled();
  });

  const renderWithBudgets = () => renderSettings({
    stores: [[useSettingsStore, {
      settings: makeAppSettings({
        activeProviderId: 'prov-a' as ProviderId,
        model: 'prov-a-model',
        agentThinkingBudgets: { Lumen: 24000, Sable: 12345 },
        providerActivation: { primary: ['prov-a' as ProviderId], secondary: ['prov-a' as ProviderId], agents: ['prov-b' as ProviderId] },
      }),
    }]],
  });

  it('each agent can have its own thinking budget beside its model', async () => {
    const { bridge } = renderWithBudgets();
    const sable = await screen.findByRole('combobox', { name: 'Thinking budget for Sable' });
    // A stored value that isn't one of the choices still shows.
    expect(sable).toHaveValue('12345');
    const forge = screen.getByRole('combobox', { name: 'Thinking budget for Forge' });
    expect(forge).toHaveValue('');
    expect(screen.getByRole('option', { name: 'Think: default (8k)' })).toBeInTheDocument();

    fireEvent.change(forge, { target: { value: '16000' } });
    await waitFor(() => expect(bridge.settings.update).toHaveBeenCalledWith({
      agentThinkingBudgets: { Lumen: 24000, Sable: 12345, Forge: 16000 },
    }));
  });

  it("an agent's thinking budget can be set back to its default", async () => {
    const { bridge } = renderWithBudgets();
    fireEvent.change(await screen.findByRole('combobox', { name: 'Thinking budget for Lumen' }), { target: { value: '' } });
    await waitFor(() => expect(bridge.settings.update).toHaveBeenCalledWith({ agentThinkingBudgets: { Sable: 12345 } }));
  });

  it("an agent's thinking budget can be turned off", async () => {
    const { bridge } = renderWithBudgets();
    fireEvent.change(await screen.findByRole('combobox', { name: 'Thinking budget for Sable' }), { target: { value: '0' } });
    await waitFor(() => expect(bridge.settings.update).toHaveBeenCalledWith({ agentThinkingBudgets: { Lumen: 24000, Sable: 0 } }));
  });

  it("a provider an agent's model comes from can't be switched off for agents; an unavailable choice still shows", async () => {
    renderSettings({
      stores: [[useSettingsStore, {
        settings: makeAppSettings({
          activeProviderId: 'prov-a' as ProviderId,
          model: 'prov-a-model',
          agentModels: { Ghostlight: 'prov-b-model', Lumen: 'gone-model' },
          providerActivation: { primary: ['prov-a' as ProviderId], secondary: ['prov-a' as ProviderId], agents: ['prov-b' as ProviderId] },
        }),
      }]],
    });
    expect(await screen.findByRole('switch', { name: 'PROV-B active for agent models' })).toBeDisabled();
    expect(screen.getByRole('combobox', { name: /^Ghostlight/ })).toHaveValue('prov-b-model');
    expect(screen.getByRole('combobox', { name: /^Lumen/ })).toHaveValue('gone-model');
    expect(screen.getByRole('option', { name: 'gone-model (not available right now)' })).toBeInTheDocument();
  });

  it('toggles extended thinking and the thinking budget', async () => {
    const { bridge } = renderSettings();

    fireEvent.click(screen.getByRole('checkbox', { name: 'Show agent thinking' }));
    await waitFor(() =>
      expect(bridge.settings.update).toHaveBeenCalledWith({ enableThinking: false }),
    );

    fireEvent.change(screen.getByRole('slider'), { target: { value: '2048' } });
    await waitFor(() =>
      expect(bridge.settings.update).toHaveBeenCalledWith({ thinkingBudget: 2048 }),
    );
  });

  it('Providers tab shows CLI status rows and re-checks a CLI', async () => {
    const { bridge } = renderSettings();

    fireEvent.click(screen.getByRole('button', { name: /🔌 Providers/ }));

    expect(screen.getByText('Claude CLI')).toBeInTheDocument();
    expect(screen.getByText('Connected')).toBeInTheDocument(); // hasClaudeCli: true
    expect(screen.getAllByText('Not connected')).toHaveLength(2); // codex + ollama

    // Row order: claude, codex, ollama
    fireEvent.click(screen.getAllByRole('button', { name: 'Re-check' })[1]);
    await waitFor(() => expect(bridge.settings.detectCodexCli).toHaveBeenCalled());
  });

  it('Appearance tab reflects the theme and saves changes', async () => {
    const { bridge } = renderSettings();

    fireEvent.click(screen.getByRole('button', { name: /Appearance/ }));

    expect(screen.getByRole('radio', { name: /System/ })).toBeChecked();
    fireEvent.click(screen.getByRole('radio', { name: /Light/ }));
    await waitFor(() => expect(bridge.settings.update).toHaveBeenCalledWith({ theme: 'light' }));

    fireEvent.click(
      screen.getByRole('checkbox', { name: /Show OS notifications when agents finish/ }),
    );
    await waitFor(() =>
      expect(bridge.settings.update).toHaveBeenCalledWith({ enableNotifications: true }),
    );
  });

  it('About shows the real version and checks for updates on demand', async () => {
    const newer = makeUpdateCheckResult({ latestVersion: '0.11.0', updateAvailable: true, releaseUrl: 'https://example.test/r' });
    const check = vi.fn(async () => makeUpdateCheckResult());
    const { bridge } = renderSettings({ bridge: { updates: { check, currentVersion: vi.fn(async () => '0.10.0') } } });

    fireEvent.click(screen.getByRole('button', { name: /Appearance/ }));
    expect(await screen.findByText(/v0\.10\.0 — community fork/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Check for updates' }));
    expect(await screen.findByText("You're up to date (v0.10.0).")).toBeInTheDocument();

    check.mockResolvedValueOnce(newer);
    fireEvent.click(screen.getByRole('button', { name: 'Check for updates' }));
    expect(await screen.findByText(/Version 0\.11\.0 is available/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Download' }));
    expect(bridge.shell.openExternal).toHaveBeenCalledWith('https://example.test/r');

    fireEvent.click(screen.getByRole('checkbox', { name: /Check for updates when Novel Engine starts/ }));
    await waitFor(() => expect(bridge.settings.update).toHaveBeenCalledWith({ checkForUpdates: true }));
  });

  it('Profile tab renders the author profile and saves the author name', async () => {
    const { bridge } = renderSettings({
      bridge: {
        settings: { loadAuthorProfile: vi.fn(async () => '# Voice\n\nGritty prose') },
      },
    });

    fireEvent.click(screen.getByRole('button', { name: /Profile/ }));

    expect(await screen.findByText('Voice')).toBeInTheDocument();
    expect(screen.getByText('Gritty prose')).toBeInTheDocument();

    const nameInput = screen.getByDisplayValue('Test Author');
    fireEvent.change(nameInput, { target: { value: 'New Name' } });
    await waitFor(() =>
      expect(bridge.settings.update).toHaveBeenCalledWith({ authorName: 'New Name' }),
    );
  });

  it('saves a manually edited author profile', async () => {
    const { bridge } = renderSettings({
      bridge: { settings: { loadAuthorProfile: vi.fn(async () => 'Old profile') } },
    });

    fireEvent.click(screen.getByRole('button', { name: /Profile/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Edit Manually' }));

    const textarea = screen.getByPlaceholderText(/What genres do you write/);
    fireEvent.change(textarea, { target: { value: 'New profile text' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() =>
      expect(bridge.settings.saveAuthorProfile).toHaveBeenCalledWith('New profile text'),
    );
    // Edit form closes after save
    await waitFor(() =>
      expect(screen.queryByPlaceholderText(/What genres do you write/)).not.toBeInTheDocument(),
    );
  });

  it('Profile tab shows empty usage and completed tours', async () => {
    const resetTour = vi.fn(async () => undefined);
    // startTour is stubbed too — the real one fires on a 300ms timer after replay
    renderSettings({
      stores: [[useTourStore, { completedTours: new Set(['welcome']), resetTour, startTour: vi.fn() }]],
    });

    fireEvent.click(screen.getByRole('button', { name: /Profile/ }));

    expect(await screen.findByText('No usage data yet')).toBeInTheDocument();
    expect(screen.getByTitle('Tour completed')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Welcome Tour' }));
    await waitFor(() => expect(resetTour).toHaveBeenCalledWith('welcome'));
    expect(useViewStore.getState().currentView).toBe('workspace');
  });
});
