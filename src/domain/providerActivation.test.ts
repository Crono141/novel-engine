import { describe, expect, it } from 'vitest';
import type { ProviderConfig, ProviderId } from './types';
import { activeProviderIds, isProviderSetUp, resolveProviderActivation, withProviderActive } from './providerActivation';

const id = (s: string) => s as ProviderId;
function config(pid: string, overrides: Partial<ProviderConfig> = {}): ProviderConfig {
  return { id: id(pid), type: 'openai-compatible', name: pid, enabled: true, isBuiltIn: false, models: [], capabilities: [], ...overrides };
}
const llama = (models: string[], baseUrl = 'http://192.168.1.10:8101') =>
  config('llama-server', { type: 'llama-server', isBuiltIn: true, baseUrl, models: models.map((m) => ({ id: m, label: m, description: '', providerId: id('llama-server') })) });

describe('resolveProviderActivation', () => {
  it('works out the activation for settings from before it existed, from the current choices', () => {
    const activation = resolveProviderActivation({
      activeProviderId: id('llama-server'),
      secondaryModel: 'gemma-31b',
      providers: [config('claude-cli', { isBuiltIn: true }), llama(['gemma-12b', 'gemma-31b'])],
    });
    expect(activation).toEqual({ primary: ['llama-server'], secondary: ['llama-server'], agents: [] });
  });

  it('puts a Claude secondary model on the Claude CLI', () => {
    const activation = resolveProviderActivation({ activeProviderId: id('llama-server'), secondaryModel: 'sonnet', providers: [llama([])] });
    expect(activation.secondary).toEqual(['claude-cli']);
  });

  it('keeps a saved activation', () => {
    const saved = { primary: [id('a'), id('a')], secondary: [id('b')] };
    expect(resolveProviderActivation({ activeProviderId: id('a'), secondaryModel: '', providers: [], providerActivation: saved }))
      .toEqual({ primary: ['a'], secondary: ['b'], agents: [] });
  });

  it('keeps the providers switched on for agent models', () => {
    const saved = { primary: [id('a')], secondary: [id('a')], agents: [id('c'), id('c')] };
    const activation = resolveProviderActivation({ activeProviderId: id('a'), secondaryModel: '', providers: [], providerActivation: saved });
    expect(activation.agents).toEqual(['c']);
    expect(activeProviderIds(activation)).toEqual(['a', 'c']);
  });
});

describe('withProviderActive / activeProviderIds', () => {
  it('switches one provider in one section and lists every active provider once', () => {
    const start = { primary: [id('a')], secondary: [id('a')], agents: [] };
    const next = withProviderActive(start, 'secondary', id('b'), true);
    expect(next).toEqual({ primary: ['a'], secondary: ['a', 'b'], agents: [] });
    expect(activeProviderIds(next)).toEqual(['a', 'b']);
    expect(withProviderActive(next, 'secondary', id('a'), false).secondary).toEqual(['b']);
  });
});

describe('isProviderSetUp', () => {
  const none = { primary: [], secondary: [], agents: [] };
  const flags = { hasClaudeCli: true, hasCodexCli: false, hasOllamaCli: false };

  it('offers installed CLIs, a llama-server with an address, and custom providers that are switched on', () => {
    expect(isProviderSetUp(config('claude-cli', { isBuiltIn: true }), flags, none)).toBe(true);
    expect(isProviderSetUp(config('codex-cli', { isBuiltIn: true }), flags, none)).toBe(false);
    expect(isProviderSetUp(config('ollama-cli', { isBuiltIn: true }), flags, none)).toBe(false);
    expect(isProviderSetUp(llama([]), flags, none)).toBe(true);
    expect(isProviderSetUp(llama([], 'http://127.0.0.1:8080'), flags, none)).toBe(false);
    expect(isProviderSetUp({ ...llama([], 'http://127.0.0.1:8080'), configured: true }, flags, none)).toBe(true);
    expect(isProviderSetUp(config('custom'), flags, none)).toBe(true);
    expect(isProviderSetUp(config('custom', { enabled: false }), flags, none)).toBe(false);
  });

  it('always offers an active provider, so it can be switched off', () => {
    expect(isProviderSetUp(config('codex-cli', { isBuiltIn: true }), flags, { primary: [], secondary: [id('codex-cli')], agents: [] })).toBe(true);
  });
});
