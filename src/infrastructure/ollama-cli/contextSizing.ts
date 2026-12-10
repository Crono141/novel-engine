/**
 * How much context to give an Ollama model.
 *
 * Ollama reserves memory for the whole context it is asked for (`num_ctx`),
 * so requesting a model's full advertised window (131K for llama3.2) can need
 * more memory than the machine has — 17 GB for a 3B model, swapped to disk.
 * And Ollama reloads the model whenever `num_ctx` changes, so it shouldn't be
 * resized on every request either. So:
 *
 * - the **window** is the most context this model can have here: the
 *   smallest of its advertised maximum, what fits in free memory next to the
 *   model (local Ollama only), and an optional user maximum;
 * - each request asks for the smallest **step** (8K, 16K, 32K…) that holds
 *   the prompt plus room for the reply, never more than the window — so the
 *   model reloads only when a conversation crosses a step.
 */

/** Requested context sizes, smallest first. */
export const CONTEXT_STEPS = [8_192, 16_384, 32_768, 65_536, 131_072, 262_144] as const;

/**
 * The memory estimate never limits a model below this — agent prompts alone
 * are several thousand tokens, and the estimate is conservative. (A model's
 * own smaller maximum still wins.)
 */
export const MIN_CONTEXT_TOKENS = 4_096;

/** Memory kept free for the system and Ollama's own buffers. */
const MEMORY_MARGIN_BYTES = 768 * 1024 * 1024;
/** Fraction of available memory the model + context may use. */
const MEMORY_USE_FRACTION = 0.85;

function numberOrAverage(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) return value;
  // Some architectures report a per-layer list.
  if (Array.isArray(value) && value.length > 0 && value.every((v) => typeof v === 'number')) {
    return (value as number[]).reduce((a, b) => a + b, 0) / value.length;
  }
  return null;
}

/**
 * Bytes of KV cache per token of context, from `/api/show` `model_info`
 * (f16 cache): 2 bytes × layers × KV heads × (key + value head size).
 * llama3.2 3B: 2 × 28 × 8 × (128 + 128) = 114,688 bytes (~112 KB).
 * Returns null when the model doesn't report enough to tell.
 */
export function kvBytesPerToken(modelInfo: Record<string, unknown>): number | null {
  const arch = typeof modelInfo['general.architecture'] === 'string'
    ? (modelInfo['general.architecture'] as string)
    : Object.keys(modelInfo).find((k) => k.endsWith('.block_count'))?.replace(/\.block_count$/, '');
  if (!arch) return null;
  const get = (key: string) => numberOrAverage(modelInfo[`${arch}.${key}`]);

  const layers = get('block_count');
  const heads = get('attention.head_count');
  const kvHeads = get('attention.head_count_kv') ?? heads;
  const embedding = get('embedding_length');
  const headSize = heads && embedding ? embedding / heads : null;
  const keyLength = get('attention.key_length') ?? headSize;
  const valueLength = get('attention.value_length') ?? keyLength;
  if (!layers || !kvHeads || !keyLength || !valueLength) return null;

  return Math.round(2 * layers * kvHeads * (keyLength + valueLength));
}

/** Most context tokens that fit in `availableBytes` next to a model of `modelBytes`. */
export function memoryCeilingTokens(params: {
  availableBytes: number;
  modelBytes: number;
  bytesPerToken: number;
}): number {
  const usable = params.availableBytes * MEMORY_USE_FRACTION - MEMORY_MARGIN_BYTES - params.modelBytes;
  return Math.max(MIN_CONTEXT_TOKENS, Math.floor(usable / params.bytesPerToken));
}

/** The smallest of the known limits. */
export function contextWindowFrom(limits: Array<number | null | undefined>): number | undefined {
  const known = limits.filter((n): n is number => typeof n === 'number' && Number.isFinite(n) && n > 0);
  if (known.length === 0) return undefined;
  return Math.floor(Math.min(...known));
}

/** The context to request: the smallest step holding `neededTokens`, capped at `windowTokens`. */
export function requestedContext(neededTokens: number, windowTokens: number): number {
  const step = CONTEXT_STEPS.find((s) => s >= neededTokens) ?? CONTEXT_STEPS[CONTEXT_STEPS.length - 1];
  return Math.min(step, windowTokens);
}
