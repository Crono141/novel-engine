import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { KeptTextStore } from './KeptTextStore';
import { cleanupTempDirs, makeTempDir } from '../../test/tempDir';

let dir: string;
let store: KeptTextStore;
const record = (id: string, keptAt = '2026-01-01') => ({ id, bookSlug: 'my-book', path: 'source/a.md', baseHash: 'h', keptAt });

beforeEach(async () => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  dir = await makeTempDir();
  store = new KeptTextStore(dir);
});

afterEach(async () => {
  await cleanupTempDirs();
  vi.restoreAllMocks();
});

describe('KeptTextStore', () => {
  it('stores text and its record as plain files under unsaved-text/<book>/', async () => {
    expect(await store.list()).toEqual([]);
    const file = await store.save(record('b', '2026-01-02'), 'second');
    await store.save(record('a', '2026-01-01'), 'first');
    expect(file).toBe(path.join(dir, 'unsaved-text', 'my-book', 'b.md'));
    expect(await readFile(file, 'utf-8')).toBe('second');
    expect((await store.list()).map((i) => i.text)).toEqual(['first', 'second']);
    await store.remove('a');
    expect((await store.list()).map((i) => i.record.id)).toEqual(['b']);
  });

  it('keeps names safe and skips unreadable records', async () => {
    const file = await store.save({ ...record('../x'), bookSlug: '../../evil' }, 't');
    expect(path.relative(path.join(dir, 'unsaved-text'), file).startsWith('..')).toBe(false);
    await mkdir(path.join(dir, 'unsaved-text', 'my-book'), { recursive: true });
    await writeFile(path.join(dir, 'unsaved-text', 'my-book', 'broken.json'), '{nope', 'utf-8');
    await writeFile(path.join(dir, 'unsaved-text', 'stray-file.txt'), 'x', 'utf-8');
    await writeFile(path.join(dir, 'unsaved-text', 'my-book', 'odd.json'), JSON.stringify({ id: 5 }), 'utf-8');
    expect((await store.list()).map((i) => i.text)).toEqual(['t']);
  });
});
