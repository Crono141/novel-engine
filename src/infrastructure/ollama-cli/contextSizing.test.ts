import { describe, expect, it } from 'vitest';
import { CONTEXT_STEPS, contextWindowFrom, kvBytesPerToken, MIN_CONTEXT_TOKENS, memoryCeilingTokens, requestedContext } from './contextSizing';

/** llama3.2 3B `model_info`, as reported by Ollama 0.40 /api/show (trimmed). */
const llama32 = {
  'general.architecture': 'llama',
  'llama.attention.head_count': 24,
  'llama.attention.head_count_kv': 8,
  'llama.attention.key_length': 128,
  'llama.attention.value_length': 128,
  'llama.block_count': 28,
  'llama.context_length': 131_072,
  'llama.embedding_length': 3072,
};
const GiB = 1024 ** 3;

describe('kvBytesPerToken', () => {
  it('computes llama3.2 at ~112 KB per token (2 × 28 layers × 8 KV heads × 256)', () => {
    expect(kvBytesPerToken(llama32)).toBe(114_688);
  });

  it('derives head size from embedding / heads when key_length is missing', () => {
    const { ['llama.attention.key_length']: _k, ['llama.attention.value_length']: _v, ...rest } = llama32;
    expect(kvBytesPerToken(rest)).toBe(114_688); // 3072 / 24 = 128
  });

  it('finds the architecture without general.architecture and averages per-layer lists', () => {
    const info = { 'qwen3.block_count': 2, 'qwen3.attention.head_count_kv': [4, 8], 'qwen3.attention.key_length': 64, 'qwen3.attention.value_length': 64 };
    expect(kvBytesPerToken(info)).toBe(2 * 2 * 6 * 128);
  });

  it('returns null when the model does not report enough', () => {
    expect(kvBytesPerToken({ 'general.architecture': 'llama' })).toBeNull();
    expect(kvBytesPerToken({})).toBeNull();
  });
});

describe('memoryCeilingTokens', () => {
  it('fits ~18K tokens of llama3.2 next to the 2 GB model in 5.7 GB of free RAM (the reporter’s machine)', () => {
    const tokens = memoryCeilingTokens({ availableBytes: 5.7 * GiB, modelBytes: 2.02e9, bytesPerToken: 114_688 });
    expect(tokens).toBeGreaterThan(16_000);
    expect(tokens).toBeLessThan(25_000);
  });

  it('never drops below the minimum, even when memory looks full', () => {
    expect(memoryCeilingTokens({ availableBytes: 1 * GiB, modelBytes: 4 * GiB, bytesPerToken: 114_688 })).toBe(MIN_CONTEXT_TOKENS);
  });
});

describe('contextWindowFrom', () => {
  it('takes the smallest known limit', () => {
    expect(contextWindowFrom([131_072, 19_000, undefined, 250_000])).toBe(19_000);
    expect(contextWindowFrom([1_000, 250_000])).toBe(1_000); // a model's own small maximum wins
    expect(contextWindowFrom([undefined, null])).toBeUndefined();
  });
});

describe('requestedContext', () => {
  it('asks for the smallest step that holds what is needed, capped at the window', () => {
    expect(requestedContext(4_200, 250_000)).toBe(8_192);
    expect(requestedContext(17_000, 250_000)).toBe(32_768);
    expect(requestedContext(17_000, 19_000)).toBe(19_000);
    expect(requestedContext(400_000, 250_000)).toBe(250_000);
  });

  it('only changes size when a conversation crosses a step (so Ollama rarely reloads)', () => {
    const sizes = new Set([9_000, 10_500, 12_000, 15_000, 16_000].map((n) => requestedContext(n, 250_000)));
    expect([...sizes]).toEqual([CONTEXT_STEPS[1]]);
  });
});
