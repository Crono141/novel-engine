import { describe, expect, it } from 'vitest';
import { codexModelsFromCache, prettifyModelLabel } from './codexModels';

/** Shape of $CODEX_HOME/models_cache.json written by Codex 0.175.0 (trimmed). */
const currentCache = {
  fetched_at: '2026-12-10T14:27:39.348831843Z',
  etag: 'W/"43bf5b69a5193d4fd2838fef82418aab"',
  client_version: '0.175.0',
  identity: '9d9db6b84e085ceb04b9adcdc34c9eec402357f11cf73ceeb5f4adfa6a77c102',
  models: [
    { slug: 'gpt-reserve', display_name: 'GPT-Reserve', description: 'Fast and affordable agentic coding model.', default_reasoning_level: 'medium', visibility: 'hide', priority: 1 },
    { slug: 'gpt-5.6-luna', display_name: 'GPT-5.6-Luna', description: 'Previous model.', visibility: 'list', priority: 4 },
    { slug: 'gpt-6-luna', display_name: 'GPT-6-Luna', description: 'Latest model.', visibility: 'list', priority: 2 },
    { slug: 'codex-auto-review', display_name: 'Codex Auto Review', visibility: 'hide', priority: 5 },
  ],
};

describe('codexModelsFromCache', () => {
  it('lists the visible models by slug, with display names, in Codex priority order', () => {
    expect(codexModelsFromCache(currentCache)).toEqual([
      { id: 'gpt-6-luna', label: 'GPT-6-Luna', description: 'Latest model.' },
      { id: 'gpt-5.6-luna', label: 'GPT-5.6-Luna', description: 'Previous model.' },
    ]);
  });

  it('never lists the fetch timestamp or a display name as a model', () => {
    const ids = codexModelsFromCache(currentCache).map((m) => m.id);
    expect(ids).not.toContain('2026-12-10T14:27:39.348831843Z');
    expect(ids).not.toContain('GPT-6-Luna');
  });

  it('falls back to model-ID-like strings for older cache shapes, skipping timestamps', () => {
    const older = { fetched_at: '2025-06-01T10:00:00Z', data: [{ id: 'gpt-5.3-codex' }, { id: 'o4-mini' }] };
    expect(codexModelsFromCache(older).map((m) => m.id)).toEqual(['gpt-5.3-codex', 'o4-mini']);
  });

  it('returns nothing for an empty or unrelated file', () => {
    expect(codexModelsFromCache({})).toEqual([]);
    expect(codexModelsFromCache(null)).toEqual([]);
  });
});

describe('prettifyModelLabel', () => {
  it('title-cases parts and keeps GPT upper-case', () => {
    expect(prettifyModelLabel('gpt-5.6-luna')).toBe('GPT 5.6 Luna');
  });
});
