import { describe, expect, it, vi } from 'vitest';
import { isAtOrInside, remapMovedPath, useOpenEditorStore } from './openEditorStore';
import { resetStoresBeforeEach } from '../../test/resetStores';

resetStoresBeforeEach(useOpenEditorStore);

describe('openEditorStore', () => {
  it('saves the open file before a move that touches it, and only then', async () => {
    const save = vi.fn(async () => undefined);
    useOpenEditorStore.getState().register('book', 'research/notes.md', save);
    await useOpenEditorStore.getState().saveIfAffected('book', 'source/other.md');
    await useOpenEditorStore.getState().saveIfAffected('other-book', 'research');
    expect(save).not.toHaveBeenCalled();
    await useOpenEditorStore.getState().saveIfAffected('book', 'research');
    expect(save).toHaveBeenCalledTimes(1);
  });

  it('records moves that touch the open file, with an increasing sequence', () => {
    const store = useOpenEditorStore.getState();
    store.register('book', 'research/notes.md', vi.fn(async () => undefined));
    store.notifyMoved('book', 'source/x.md', 'source/y.md');
    expect(useOpenEditorStore.getState().moved).toBeNull();
    store.notifyMoved('book', 'research', 'ideas');
    expect(useOpenEditorStore.getState().moved).toEqual({ from: 'research', to: 'ideas', seq: 1 });
    store.notifyMoved('book', 'research/notes.md', null);
    expect(useOpenEditorStore.getState().moved?.seq).toBe(2);
  });

  it('unregisters only the path it registered', () => {
    const store = useOpenEditorStore.getState();
    store.register('book', 'a.md', vi.fn(async () => undefined));
    store.unregister('b.md');
    expect(useOpenEditorStore.getState().path).toBe('a.md');
    store.unregister('a.md');
    expect(useOpenEditorStore.getState().path).toBeNull();
  });

  it('remaps paths through a move', () => {
    expect(isAtOrInside('research/a.md', 'research')).toBe(true);
    expect(isAtOrInside('researcher/a.md', 'research')).toBe(false);
    expect(remapMovedPath('research/a.md', { from: 'research', to: 'notes/research' })).toBe('notes/research/a.md');
    expect(remapMovedPath('research/a.md', { from: 'research/a.md', to: null })).toBeNull();
    expect(remapMovedPath('other.md', { from: 'research', to: 'x' })).toBe('other.md');
  });

  it('treats Windows-style backslash paths like forward-slash ones', async () => {
    const save = vi.fn(async () => undefined);
    const store = useOpenEditorStore.getState();
    store.register('book', 'chapters\\03-a\\notes.md', save);
    expect(useOpenEditorStore.getState().path).toBe('chapters/03-a/notes.md');
    await store.saveIfAffected('book', 'chapters/03-a');
    expect(save).toHaveBeenCalledTimes(1);
    store.notifyMoved('book', 'chapters\\03-a', 'chapters/04-a');
    expect(useOpenEditorStore.getState().moved).toMatchObject({ from: 'chapters/03-a', to: 'chapters/04-a' });
    expect(remapMovedPath('chapters\\03-a\\notes.md', { from: 'chapters/03-a', to: 'chapters/04-a' })).toBe('chapters/04-a/notes.md');
    expect(isAtOrInside('chapters\\03-a\\notes.md', 'chapters/03-a')).toBe(true);
  });

  it('reports a failed pre-move save in plain words so the move is abandoned', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    useOpenEditorStore.getState().register('book', 'source/ideas.md', async () => {
      throw new Error('EIO');
    });
    await expect(useOpenEditorStore.getState().saveIfAffected('book', 'source/ideas.md')).rejects.toThrow(
      /couldn't be saved first, so nothing was moved/,
    );
  });
});

