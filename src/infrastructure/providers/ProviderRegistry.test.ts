import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { IModelProvider, ISettingsService } from '@domain/interfaces';
import type { ModelInfo, ProviderConfig, StreamEvent } from '@domain/types';
import { ProviderRegistry } from './ProviderRegistry';

function makeModel(id: string, providerId: string): ModelInfo {
  return { id, label: id, description: id, providerId, supportsThinking: false, supportsToolUse: false };
}

function makeConfig(id: string, overrides: Partial<ProviderConfig> = {}): ProviderConfig {
  return {
    id,
    type: 'openai-compatible',
    name: id,
    enabled: true,
    isBuiltIn: false,
    models: [makeModel(`${id}-model`, id)],
    defaultModel: `${id}-model`,
    capabilities: ['text-completion', 'streaming'],
    ...overrides,
  };
}

function makeProvider(id: string): IModelProvider {
  return {
    providerId: id,
    capabilities: ['text-completion', 'streaming'],
    isAvailable: vi.fn(async () => true),
    invalidateAvailabilityCache: vi.fn(),
    sendMessage: vi.fn(async () => undefined),
    abortStream: vi.fn(),
    hasActiveProcesses: vi.fn(() => false),
    hasActiveProcessesForBook: vi.fn(() => false),
  } as unknown as IModelProvider;
}

let settingsUpdate: ReturnType<typeof vi.fn>;
let savedProviders: ProviderConfig[];
let registry: ProviderRegistry;

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  savedProviders = [];
  settingsUpdate = vi.fn(async (partial: { providers?: ProviderConfig[] }) => {
    if (partial.providers) savedProviders = partial.providers;
  });
  registry = new ProviderRegistry({
    update: settingsUpdate,
    load: async () => ({ providers: savedProviders }),
  } as unknown as ISettingsService);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('registration + lookup', () => {
  it('registers providers, the first becoming the default', () => {
    const a = makeProvider('alpha');
    const b = makeProvider('beta');
    registry.registerProvider(a, makeConfig('alpha'));
    registry.registerProvider(b, makeConfig('beta'));

    expect(registry.getProvider('alpha')).toBe(a);
    expect(registry.getProvider('missing')).toBeNull();
    expect(registry.getDefaultProvider()).toBe(a);

    registry.setDefaultProvider('beta');
    expect(registry.getDefaultProvider()).toBe(b);

    registry.setDefaultProvider('ghost'); // unknown → ignored
    expect(registry.getDefaultProvider()).toBe(b);
  });

  it('getDefaultProvider throws when nothing is registered', () => {
    expect(() => registry.getDefaultProvider()).toThrow(/No model providers registered/);
  });

  it('removeProvider deletes custom providers and persists, but protects built-ins', async () => {
    savedProviders = [makeConfig('custom')];
    registry.registerProvider(makeProvider('builtin'), makeConfig('builtin', { isBuiltIn: true }));
    registry.registerProvider(makeProvider('custom'), makeConfig('custom'));

    registry.removeProvider('builtin');
    expect(registry.getProvider('builtin')).not.toBeNull();

    registry.removeProvider('custom');
    expect(registry.getProvider('custom')).toBeNull();
    await registry.whenPersisted();
    expect(settingsUpdate).toHaveBeenCalledWith({ providers: expect.any(Array) });
    // Removed for good: its saved entry is not carried over.
    expect(savedProviders.map((c) => c.id)).toEqual(['builtin']);
  });

  it('a save before every provider has registered keeps the saved ones not registered yet (#63)', async () => {
    // As saved by an earlier run: Claude plus llama-server with the writer's address.
    savedProviders = [
      makeConfig('claude-cli', { isBuiltIn: true }),
      makeConfig('llama-server', { isBuiltIn: true, baseUrl: 'http://192.168.1.50:8101' }),
    ];
    // Startup registers Claude first and saves (adding Fable) before llama-server registers.
    registry.registerProvider(makeProvider('claude-cli'), makeConfig('claude-cli', { isBuiltIn: true }));
    registry.updateProviderConfig('claude-cli', { name: 'Claude CLI (with Fable)' });
    await registry.whenPersisted();

    expect(savedProviders.map((c) => c.id)).toEqual(['claude-cli', 'llama-server']);
    expect(savedProviders.find((c) => c.id === 'llama-server')?.baseUrl).toBe('http://192.168.1.50:8101');
    expect(savedProviders.find((c) => c.id === 'claude-cli')?.name).toBe('Claude CLI (with Fable)');
  });

  it('once registered, a provider is saved as it is now, not as it was saved', async () => {
    savedProviders = [makeConfig('llama-server', { baseUrl: 'http://old:8080' })];
    registry.registerProvider(makeProvider('llama-server'), makeConfig('llama-server', { baseUrl: 'http://old:8080' }));
    registry.updateProviderConfig('llama-server', { baseUrl: 'http://new:8101' });
    await registry.whenPersisted();

    expect(savedProviders).toHaveLength(1);
    expect(savedProviders[0].baseUrl).toBe('http://new:8101');
  });

  it('routes model IDs to providers, preferring built-ins on collisions and skipping disabled configs', () => {
    const custom = makeProvider('custom');
    const builtin = makeProvider('builtin');
    const shared = 'shared-model';
    registry.registerProvider(custom, makeConfig('custom', { models: [makeModel(shared, 'custom')] }));
    registry.registerProvider(builtin, makeConfig('builtin', { isBuiltIn: true, models: [makeModel(shared, 'builtin')] }));

    expect(registry.getProviderForModel(shared)).toBe(builtin);
    expect(registry.getProviderForModel('unknown')).toBeNull();

    registry.registerProvider(makeProvider('off'), makeConfig('off', { enabled: false, models: [makeModel('off-model', 'off')] }));
    expect(registry.getProviderForModel('off-model')).toBeNull();
    expect(registry.listAllModels().map((m) => m.id)).not.toContain('off-model');
  });
});

describe('resolveModelSelection', () => {
  it('returns the requested model without fallback when indexed', () => {
    registry.registerProvider(makeProvider('alpha'), makeConfig('alpha'));

    expect(registry.resolveModelSelection('alpha-model')).toEqual({
      requestedModel: 'alpha-model',
      model: 'alpha-model',
      providerId: 'alpha',
      didFallback: false,
      reason: 'requested-model-available',
    });
  });

  it('falls back: preferred provider default → default provider default → first enabled', () => {
    registry.registerProvider(makeProvider('alpha'), makeConfig('alpha'));
    registry.registerProvider(makeProvider('beta'), makeConfig('beta'));

    expect(registry.resolveModelSelection('ghost-model', 'beta')).toMatchObject({
      model: 'beta-model',
      providerId: 'beta',
      didFallback: true,
      reason: 'active-provider-default',
    });

    expect(registry.resolveModelSelection('ghost-model')).toMatchObject({
      model: 'alpha-model',
      reason: 'default-provider-default',
    });
  });

  it('throws when no enabled models exist anywhere', () => {
    registry.registerProvider(makeProvider('empty'), makeConfig('empty', { models: [], defaultModel: undefined }));
    expect(() => registry.resolveModelSelection('anything')).toThrow(/No enabled models are available/);
  });
});

describe('config updates', () => {
  it('merges partials, protects immutable fields, and persists', async () => {
    registry.registerProvider(makeProvider('alpha'), makeConfig('alpha', { isBuiltIn: true }));

    registry.updateProviderConfig('alpha', {
      name: 'Renamed',
      id: 'hacked',
      type: 'claude-cli',
      isBuiltIn: false,
    } as Partial<ProviderConfig>);

    const config = registry.getProviderConfig('alpha');
    expect(config).toMatchObject({ id: 'alpha', type: 'openai-compatible', isBuiltIn: true, name: 'Renamed' });
    await registry.whenPersisted();
    expect(settingsUpdate).toHaveBeenCalled();
    expect(registry.getProviderConfig('nope')).toBeNull();
  });

  it('a baseUrl change notifies the provider instance via setBaseUrl', () => {
    const provider = Object.assign(makeProvider('alpha'), { setBaseUrl: vi.fn() });
    registry.registerProvider(provider, makeConfig('alpha', { baseUrl: 'http://old' }));

    registry.updateProviderConfig('alpha', { baseUrl: 'http://new' });

    expect((provider as unknown as { setBaseUrl: ReturnType<typeof vi.fn> }).setBaseUrl).toHaveBeenCalledWith('http://new');
  });

  it('an ollama baseUrl change refreshes the model list from /api/tags', async () => {
    vi.stubGlobal('fetch', (async (input: string | URL | Request) => {
      expect(String(input)).toBe('http://newhost:11434/api/tags');
      return new Response(JSON.stringify({ models: [{ name: 'llama3.2:latest' }] }), { status: 200 });
    }) as typeof fetch);

    registry.registerProvider(
      makeProvider('ollama-cli'),
      makeConfig('ollama-cli', { type: 'ollama-cli', enabled: false, models: [], defaultModel: undefined, baseUrl: 'http://old' })
    );

    registry.updateProviderConfig('ollama-cli', { baseUrl: 'newhost:11434' });

    await vi.waitFor(() => {
      const config = registry.getProviderConfig('ollama-cli');
      expect(config?.models.map((m) => m.id)).toEqual(['llama3.2:latest']);
    });
    const config = registry.getProviderConfig('ollama-cli');
    expect(config).toMatchObject({ enabled: true, defaultModel: 'llama3.2:latest' });
    expect(config?.models[0].label).toBe('llama3.2'); // :latest stripped
  });

  it('a llama-server baseUrl change refreshes models from /v1/models', async () => {
    vi.stubGlobal('fetch', (async () =>
      new Response(JSON.stringify({ data: [{ id: 'models/qwen-32b.gguf' }] }), { status: 200 })) as typeof fetch);

    registry.registerProvider(
      makeProvider('llama-server'),
      makeConfig('llama-server', { type: 'llama-server', enabled: false, models: [], defaultModel: undefined, baseUrl: 'http://old' })
    );

    registry.updateProviderConfig('llama-server', { baseUrl: 'http://new:8080' });

    await vi.waitFor(() => {
      expect(registry.getProviderConfig('llama-server')?.models.length).toBe(1);
    });
    expect(registry.getProviderConfig('llama-server')?.models[0].label).toBe('qwen-32b.gguf'); // path tail
  });
});

describe('delegates', () => {
  it('checkProviderStatus maps availability, errors, and missing providers', async () => {
    const healthy = makeProvider('ok');
    const broken = Object.assign(makeProvider('broken'), {
      isAvailable: vi.fn(async () => {
        throw new Error('boom');
      }),
    });
    registry.registerProvider(healthy, makeConfig('ok'));
    registry.registerProvider(broken as unknown as IModelProvider, makeConfig('broken'));

    expect(await registry.checkProviderStatus('ok')).toBe('available');
    expect(await registry.checkProviderStatus('broken')).toBe('error');
    expect(await registry.checkProviderStatus('ghost')).toBe('unavailable');
  });

  it('sendMessage forwards the chosen model, and refuses rather than substitutes an unavailable one', async () => {
    const alpha = makeProvider('alpha');
    registry.registerProvider(alpha, makeConfig('alpha'));
    const send = (model: string) =>
      registry.sendMessage({ model, systemPrompt: 's', messages: [], maxTokens: 100, onEvent: () => undefined });

    await send('alpha-model');
    expect(alpha.sendMessage).toHaveBeenCalledWith(expect.objectContaining({ model: 'alpha-model' }));

    await expect(send('ghost-model')).rejects.toThrow(/ghost-model isn't available right now, so nothing was sent/);
    expect(alpha.sendMessage).toHaveBeenCalledTimes(1);
  });

  it("re-reads a local server's model list before refusing (it may have loaded the model since startup)", async () => {
    const llama = makeProvider('llama-server');
    registry.registerProvider(llama, { ...makeConfig('llama-server'), type: 'llama-server', baseUrl: 'http://127.0.0.1:8080' });
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ data: [{ id: 'gemma4-31b' }] }), { status: 200 })));
    try {
      await expect(registry.requireModel('gemma4-31b')).resolves.toEqual({ model: 'gemma4-31b', providerId: 'llama-server' });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('abortStream broadcasts and active-process checks aggregate across providers', () => {
    const a = makeProvider('a');
    const b = Object.assign(makeProvider('b'), {
      hasActiveProcesses: vi.fn(() => true),
      hasActiveProcessesForBook: vi.fn((slug: string) => slug === 'busy-book'),
    });
    registry.registerProvider(a, makeConfig('a'));
    registry.registerProvider(b as unknown as IModelProvider, makeConfig('b'));

    registry.abortStream('conv-9');
    expect(a.abortStream).toHaveBeenCalledWith('conv-9');
    expect((b as unknown as IModelProvider).abortStream).toHaveBeenCalledWith('conv-9');

    expect(registry.hasActiveProcesses()).toBe(true);
    expect(registry.hasActiveProcessesForBook('busy-book')).toBe(true);
    expect(registry.hasActiveProcessesForBook('idle-book')).toBe(false);
  });
});
