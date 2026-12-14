import { describe, expect, it, vi } from 'vitest';
import type { AppSettings, ProviderId } from '@domain/types';
import { ProviderActivator } from './providerActivator';

const id = (s: string) => s as ProviderId;

function setup(initial: Partial<AppSettings>) {
  let stored = { activeProviderId: id('llama-server'), secondaryModel: '', providers: [], ...initial } as unknown as AppSettings;
  const settings = {
    load: vi.fn(async () => stored),
    update: vi.fn(async (partial: Partial<AppSettings>) => { stored = { ...stored, ...partial }; }),
  };
  const registry = { updateProviderConfig: vi.fn(), checkProviderStatus: vi.fn(async () => 'available' as const) };
  const probes = {
    [id('llama-server')]: vi.fn(async () => ({ available: true, models: [{ id: 'g', label: 'g', description: '', providerId: id('llama-server') }] })),
    [id('ollama-cli')]: vi.fn(async () => ({ available: true, models: [] })),
  };
  const stopOllama = vi.fn();
  const activator = new ProviderActivator({ registry, settings, probes, onDeactivated: { [id('ollama-cli')]: stopOllama } });
  return { activator, settings, registry, probes, stopOllama, stored: () => stored };
}

describe('ProviderActivator', () => {
  it('at startup contacts only the active providers, and saves the worked-out activation', async () => {
    const t = setup({});
    await t.activator.startup();
    expect(t.probes[id('llama-server')]).toHaveBeenCalledTimes(1);
    expect(t.probes[id('ollama-cli')]).not.toHaveBeenCalled();
    expect(t.stored().providerActivation).toEqual({ primary: ['llama-server'], secondary: ['llama-server'], agents: [] });
    expect(t.registry.updateProviderConfig).toHaveBeenCalledWith('llama-server', expect.objectContaining({ enabled: true, defaultModel: 'g' }));
  });

  it('switching a provider on contacts it; switching it off everywhere lets it go (Ollama is stopped)', async () => {
    const t = setup({ providerActivation: { primary: [id('llama-server')], secondary: [id('llama-server')] } });
    const on = await t.activator.setActive('secondary', id('ollama-cli'), true);
    expect(on.status).toBe('available');
    expect(t.probes[id('ollama-cli')]).toHaveBeenCalledTimes(1);

    const off = await t.activator.setActive('secondary', id('ollama-cli'), false);
    expect(off.activation.secondary).toEqual(['llama-server']);
    expect(t.registry.updateProviderConfig).toHaveBeenLastCalledWith('ollama-cli', { enabled: false });
    expect(t.stopOllama).toHaveBeenCalledTimes(1);
  });

  it('keeps a provider that is still active in the other section', async () => {
    const t = setup({ providerActivation: { primary: [id('ollama-cli')], secondary: [id('ollama-cli')] } });
    await t.activator.setActive('secondary', id('ollama-cli'), false);
    expect(t.stopOllama).not.toHaveBeenCalled();
  });

  it('a provider switched on only for agent models is contacted, and let go when switched off there', async () => {
    const t = setup({ providerActivation: { primary: [id('llama-server')], secondary: [id('llama-server')], agents: [] } });
    await t.activator.setActive('agents', id('ollama-cli'), true);
    expect(t.probes[id('ollama-cli')]).toHaveBeenCalledTimes(1);
    expect(t.stored().providerActivation?.agents).toEqual(['ollama-cli']);

    await t.activator.setActive('agents', id('ollama-cli'), false);
    expect(t.stopOllama).toHaveBeenCalledTimes(1);
  });

  it("leaves a custom provider's own Enabled switch alone", async () => {
    const t = setup({ providerActivation: { primary: [id('custom-1')], secondary: [] } });
    await t.activator.setActive('primary', id('custom-1'), false);
    expect(t.registry.updateProviderConfig).not.toHaveBeenCalled();
  });
});
