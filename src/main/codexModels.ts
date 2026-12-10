/**
 * Reads the model list Codex caches in $CODEX_HOME/models_cache.json.
 *
 * Current Codex writes `{ fetched_at, ..., models: [{ slug, display_name,
 * description, visibility, priority, ... }] }`. Older versions used other
 * shapes, so anything without that `models` list falls back to collecting
 * model-ID-like strings.
 */

export interface CodexModelEntry {
  id: string;
  label: string;
  description: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Human label for a model ID: `gpt-5.6-luna` → `GPT 5.6 Luna`. */
export function prettifyModelLabel(id: string): string {
  return id
    .split(/[-_:]+/)
    .filter(Boolean)
    .map((part) => part.toUpperCase() === 'GPT' ? 'GPT' : part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

/** A string that could be a model ID: has a dash and a letter, isn't a timestamp. */
function looksLikeModelId(value: string): boolean {
  if (!/^[a-z0-9][a-z0-9._:-]*$/i.test(value) || !value.includes('-')) return false;
  if (!/[a-z]/i.test(value)) return false;
  if (/^\d{4}-\d{2}-\d{2}/.test(value)) return false; // ISO date/timestamp
  return true;
}

function collectModelIds(value: unknown, ids: Set<string>, depth: number): void {
  if (depth > 4 || value === null || value === undefined) return;
  if (typeof value === 'string') {
    if (looksLikeModelId(value)) ids.add(value);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectModelIds(item, ids, depth + 1);
    return;
  }
  if (!isRecord(value)) return;
  for (const key of ['id', 'model', 'name']) {
    const candidate = value[key];
    if (typeof candidate === 'string' && looksLikeModelId(candidate)) ids.add(candidate);
  }
  for (const nested of Object.values(value)) collectModelIds(nested, ids, depth + 1);
}

/** The models a parsed models_cache.json offers, in Codex's own order; [] if none. */
export function codexModelsFromCache(parsed: unknown): CodexModelEntry[] {
  const listed = isRecord(parsed) && Array.isArray(parsed.models)
    ? parsed.models.filter((m): m is Record<string, unknown> => isRecord(m) && typeof m.slug === 'string' && m.slug !== '')
    : [];

  if (listed.length > 0) {
    return listed
      // Codex hides internal and superseded models from its own picker.
      .filter((m) => m.visibility !== 'hide')
      .map((m, index) => ({ m, index, priority: typeof m.priority === 'number' ? m.priority : Number.MAX_SAFE_INTEGER }))
      .sort((a, b) => a.priority - b.priority || a.index - b.index)
      .map(({ m }) => {
        const id = m.slug as string;
        return {
          id,
          label: typeof m.display_name === 'string' && m.display_name.trim() ? m.display_name.trim() : prettifyModelLabel(id),
          description: typeof m.description === 'string' && m.description.trim() ? m.description.trim() : `Codex model — ${id}`,
        };
      });
  }

  const ids = new Set<string>();
  collectModelIds(parsed, ids, 0);
  return [...ids].map((id) => ({ id, label: prettifyModelLabel(id), description: `Codex model — ${id}` }));
}
