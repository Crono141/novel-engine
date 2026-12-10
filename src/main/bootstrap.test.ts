import { access, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SHIPPED_VERSIONS_FILE, bootstrap, ensureAgents, ensureUserGuide, hashAgentContent, needsBootstrap } from './bootstrap';
import { cleanupTempDirs, makeTempDir } from '../test/tempDir';

let userDataPath: string;
let agentsSourceDir: string;

async function exists(p: string): Promise<boolean> {
  try {
    await access(p);
    return true;
  } catch {
    return false;
  }
}

beforeEach(async () => {
  userDataPath = await makeTempDir();
  agentsSourceDir = await makeTempDir();
  await writeFile(path.join(agentsSourceDir, 'SPARK.md'), 'spark prompt', 'utf-8');
  await writeFile(path.join(agentsSourceDir, 'VERITY-CORE.md'), 'verity prompt', 'utf-8');
});

afterEach(async () => {
  await cleanupTempDirs();
  vi.restoreAllMocks();
});

describe('needsBootstrap', () => {
  it('is true before first run and false after bootstrap completes', async () => {
    expect(await needsBootstrap(userDataPath)).toBe(true);
    await bootstrap(userDataPath, agentsSourceDir);
    expect(await needsBootstrap(userDataPath)).toBe(false);
  });
});

describe('bootstrap', () => {
  it('creates directories, copies agents, and writes template files + flag', async () => {
    await bootstrap(userDataPath, agentsSourceDir);

    expect(await exists(path.join(userDataPath, 'books'))).toBe(true);
    expect(await exists(path.join(userDataPath, 'series'))).toBe(true);
    expect(await readdir(path.join(userDataPath, 'custom-agents'))).toEqual(
      expect.arrayContaining(['SPARK.md', 'VERITY-CORE.md'])
    );
    expect(await readFile(path.join(userDataPath, 'author-profile.md'), 'utf-8')).toContain('# Author Profile');
    expect(JSON.parse(await readFile(path.join(userDataPath, 'active-book.json'), 'utf-8'))).toEqual({ book: '' });
    const flag = await readFile(path.join(userDataPath, '.initialized'), 'utf-8');
    expect(new Date(flag).toString()).not.toBe('Invalid Date');
  });

  it('is idempotent and never overwrites user files on a second run', async () => {
    await bootstrap(userDataPath, agentsSourceDir);
    await writeFile(path.join(userDataPath, 'author-profile.md'), 'my custom voice', 'utf-8');
    await writeFile(path.join(userDataPath, 'custom-agents', 'SPARK.md'), 'customized spark', 'utf-8');
    await writeFile(path.join(userDataPath, 'active-book.json'), '{"book":"my-book"}', 'utf-8');

    await bootstrap(userDataPath, agentsSourceDir);

    expect(await readFile(path.join(userDataPath, 'author-profile.md'), 'utf-8')).toBe('my custom voice');
    expect(await readFile(path.join(userDataPath, 'custom-agents', 'SPARK.md'), 'utf-8')).toBe('customized spark');
    expect(await readFile(path.join(userDataPath, 'active-book.json'), 'utf-8')).toBe('{"book":"my-book"}');
  });
});

describe('ensureAgents', () => {
  it('copies only missing .md/.MD files and skips VERITY-LEGACY.md', async () => {
    await writeFile(path.join(agentsSourceDir, 'VERITY-LEGACY.md'), 'legacy', 'utf-8');
    await writeFile(path.join(agentsSourceDir, 'HELPER.MD'), 'helper', 'utf-8');
    await writeFile(path.join(agentsSourceDir, 'notes.txt'), 'not an agent', 'utf-8');
    const agentsDir = path.join(userDataPath, 'custom-agents');

    await ensureAgents(agentsDir, agentsSourceDir);

    const copied = (await readdir(agentsDir)).sort();
    expect(copied).toEqual(['HELPER.MD', 'SPARK.md', 'VERITY-CORE.md']);
  });

  it('renames legacy-cased agent files even on case-insensitive filesystems', async () => {
    // The migration pairs are CASE-ONLY renames. The implementation compares
    // readdir's exact on-disk names (access() would match case-insensitively
    // on APFS/NTFS and skip the rename), so this works on both fs types.
    const agentsDir = path.join(userDataPath, 'custom-agents');
    await mkdir(agentsDir, { recursive: true });
    await writeFile(path.join(agentsDir, 'FORGE.MD'), 'old-cased forge', 'utf-8');
    await writeFile(path.join(agentsDir, 'Quill.md'), 'old-cased quill', 'utf-8');

    await ensureAgents(agentsDir, agentsSourceDir);

    const names = await readdir(agentsDir);
    expect(names).toContain('FORGE.md');
    expect(names).not.toContain('FORGE.MD');
    expect(names).toContain('QUILL.md');
    expect(names).not.toContain('Quill.md');
    // Content survives the rename
    expect(await readFile(path.join(agentsDir, 'FORGE.md'), 'utf-8')).toBe('old-cased forge');
    expect(await readFile(path.join(agentsDir, 'QUILL.md'), 'utf-8')).toBe('old-cased quill');
  });

  it('leaves both files alone when old and new genuinely coexist', async () => {
    const agentsDir = path.join(userDataPath, 'custom-agents');
    await mkdir(agentsDir, { recursive: true });
    await writeFile(path.join(agentsDir, 'probe.md'), 'probe', 'utf-8');
    const caseInsensitive = await exists(path.join(agentsDir, 'PROBE.MD'));
    if (caseInsensitive) return; // both files cannot coexist on this fs

    await writeFile(path.join(agentsDir, 'FORGE.MD'), 'old forge', 'utf-8');
    await writeFile(path.join(agentsDir, 'FORGE.md'), 'new forge', 'utf-8');

    await ensureAgents(agentsDir, agentsSourceDir);

    expect(await readFile(path.join(agentsDir, 'FORGE.MD'), 'utf-8')).toBe('old forge');
    expect(await readFile(path.join(agentsDir, 'FORGE.md'), 'utf-8')).toBe('new forge');
  });

  it('warns and returns when the source directory is missing', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const agentsDir = path.join(userDataPath, 'custom-agents');

    await expect(ensureAgents(agentsDir, path.join(userDataPath, 'no-such-dir'))).resolves.toBeUndefined();

    expect(warn).toHaveBeenCalledWith('[bootstrap] Agent source directory not found:', expect.stringContaining('no-such-dir'));
    expect(await readdir(agentsDir)).toEqual([]); // dir created, nothing copied
  });
});

describe('ensureAgents — updating existing installs', () => {
  const agentsDir = () => path.join(userDataPath, 'custom-agents');

  async function install(name: string, content: string): Promise<void> {
    await mkdir(agentsDir(), { recursive: true });
    await writeFile(path.join(agentsDir(), name), content, 'utf-8');
  }

  async function ship(versions: Record<string, string[]>): Promise<void> {
    const hashed = Object.fromEntries(
      Object.entries(versions).map(([name, contents]) => [name, contents.map(hashAgentContent)]),
    );
    await writeFile(path.join(agentsSourceDir, SHIPPED_VERSIONS_FILE), JSON.stringify(hashed), 'utf-8');
  }

  const installed = (name: string) => readFile(path.join(agentsDir(), name), 'utf-8');

  it('replaces an untouched earlier default with the new bundled prompt', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    await install('SPARK.md', 'spark v1');
    await ship({ 'spark.md': ['spark v1', 'spark prompt'] });

    await ensureAgents(agentsDir(), agentsSourceDir);

    expect(await installed('SPARK.md')).toBe('spark prompt');
    expect(log).toHaveBeenCalledWith('[bootstrap] Updated agent prompt SPARK.md to the new default.');
  });

  it('recognises an earlier default saved with Windows line endings', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    await install('SPARK.md', 'line one\r\nline two');
    await ship({ 'spark.md': ['line one\nline two'] });

    await ensureAgents(agentsDir(), agentsSourceDir);

    expect(await installed('SPARK.md')).toBe('spark prompt');
  });

  it('keeps a prompt the user edited', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    await install('SPARK.md', 'my own spark');
    await ship({ 'spark.md': ['spark v1', 'spark prompt'] });

    await ensureAgents(agentsDir(), agentsSourceDir);

    expect(await installed('SPARK.md')).toBe('my own spark');
    expect(log).toHaveBeenCalledWith(expect.stringContaining('Keeping customised agent prompt SPARK.md'));
  });

  it('copies new prompts in and leaves current ones as they are', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    await writeFile(path.join(agentsSourceDir, 'STORY-PLANNING.md'), 'planning prompt', 'utf-8');
    await install('SPARK.md', 'spark prompt');
    await ship({ 'spark.md': ['spark prompt'] });

    await ensureAgents(agentsDir(), agentsSourceDir);

    expect(await installed('STORY-PLANNING.md')).toBe('planning prompt');
    expect(await installed('SPARK.md')).toBe('spark prompt');
    expect(log).not.toHaveBeenCalled();
    expect(await readdir(agentsDir())).not.toContain(SHIPPED_VERSIONS_FILE);
  });

  it('never replaces existing prompts when the version list is missing or malformed', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    await install('SPARK.md', 'spark v1');

    await ensureAgents(agentsDir(), agentsSourceDir); // missing
    expect(await installed('SPARK.md')).toBe('spark v1');
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('Could not read shipped-versions.json'), expect.anything());

    await writeFile(path.join(agentsSourceDir, SHIPPED_VERSIONS_FILE), '["not", "an", "object"]', 'utf-8');
    await ensureAgents(agentsDir(), agentsSourceDir); // malformed
    expect(await installed('SPARK.md')).toBe('spark v1');
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('is not an object'));

    await writeFile(path.join(agentsSourceDir, SHIPPED_VERSIONS_FILE), '{"spark.md": "not-a-list"}', 'utf-8');
    await ensureAgents(agentsDir(), agentsSourceDir); // wrong value type
    expect(await installed('SPARK.md')).toBe('spark v1');
  });
});

describe('agents/shipped-versions.json (the bundled list)', () => {
  it('contains the current version of every bundled prompt — run scripts/agent-shipped-versions.mjs after editing agents/', async () => {
    const repoAgents = path.resolve(process.cwd(), 'agents');
    const shipped = JSON.parse(
      await readFile(path.join(repoAgents, SHIPPED_VERSIONS_FILE), 'utf-8'),
    ) as Record<string, string[]>;
    const prompts = (await readdir(repoAgents)).filter((f) => f.toLowerCase().endsWith('.md'));

    expect(prompts.length).toBeGreaterThan(10);
    for (const name of prompts) {
      const current = hashAgentContent(await readFile(path.join(repoAgents, name), 'utf-8'));
      expect(shipped[name.toLowerCase()], `${name} is missing from ${SHIPPED_VERSIONS_FILE}`).toContain(current);
    }
  });
});

describe('ensureUserGuide', () => {
  it('copies the guide and overwrites a stale copy on every call', async () => {
    const guideSource = path.join(agentsSourceDir, 'USER_GUIDE.md');
    await writeFile(guideSource, 'v2 guide', 'utf-8');
    await writeFile(path.join(userDataPath, 'USER_GUIDE.md'), 'v1 guide', 'utf-8');

    await ensureUserGuide(userDataPath, guideSource);

    expect(await readFile(path.join(userDataPath, 'USER_GUIDE.md'), 'utf-8')).toBe('v2 guide');
  });

  it('degrades silently when the source guide is missing', async () => {
    await expect(
      ensureUserGuide(userDataPath, path.join(agentsSourceDir, 'missing-guide.md'))
    ).resolves.toBeUndefined();
    expect(await exists(path.join(userDataPath, 'USER_GUIDE.md'))).toBe(false);
  });
});
