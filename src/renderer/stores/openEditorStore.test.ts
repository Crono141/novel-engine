import { describe, expect, it, vi } from 'vitest';
import { isAtOrInside, remapMovedPath, remapThroughBatch, useOpenEditorStore, type OpenEditor } from './openEditorStore';
import { resetStoresBeforeEach } from '../../test/resetStores';

resetStoresBeforeEach(useOpenEditorStore);

function editor(overrides: Partial<OpenEditor> & Pick<OpenEditor, 'path'>): OpenEditor {
  return {
    owner: 'manuscript',
    bookSlug: 'book',
    save: vi.fn(async () => undefined),
    isDirty: () => true,
    keepUnsaved: vi.fn(),
    release: vi.fn(async () => undefined),
    ...overrides,
  };
}

describe('openEditorStore', () => {
  it('saves open files before a move that touches them, and only then', async () => {
    const notes = editor({ path: 'research/notes.md' });
    const draft = editor({ owner: 'workspace', path: 'chapters/02-b/draft.md' });
    useOpenEditorStore.getState().register(notes);
    useOpenEditorStore.getState().register(draft);
    await useOpenEditorStore.getState().saveIfAffected('book', 'source/other.md');
    await useOpenEditorStore.getState().saveIfAffected('other-book', 'research');
    expect(notes.save).not.toHaveBeenCalled();
    await useOpenEditorStore.getState().saveIfAffected('book', 'research');
    expect(notes.save).toHaveBeenCalledTimes(1);
    await useOpenEditorStore.getState().saveIfAffected('book', 'chapters');
    expect(draft.save).toHaveBeenCalledTimes(1);
  });

  it('opens a file in only one editor at a time', () => {
    const store = useOpenEditorStore.getState();
    expect(store.register(editor({ owner: 'manuscript', path: 'chapters/02-b/draft.md' }))).toBe(true);
    expect(store.register(editor({ owner: 'workspace', path: 'chapters\\02-b\\draft.md' }))).toBe(false);
    expect(store.register(editor({ owner: 'workspace', path: 'chapters/03-c/draft.md' }))).toBe(true);
    expect(useOpenEditorStore.getState().editorFor('book', 'chapters/02-b/draft.md')?.owner).toBe('manuscript');
    useOpenEditorStore.getState().unregister('manuscript');
    expect(useOpenEditorStore.getState().register(editor({ owner: 'workspace', path: 'chapters/02-b/draft.md' }))).toBe(true);
  });

  it('records moves that touch an open file, with an increasing sequence', () => {
    const store = useOpenEditorStore.getState();
    store.register(editor({ path: 'research/notes.md' }));
    store.notifyMoved('book', 'source/x.md', 'source/y.md');
    expect(useOpenEditorStore.getState().moves).toEqual([]);
    store.notifyMoved('book', 'research', 'ideas');
    expect(useOpenEditorStore.getState().moves).toEqual([{ bookSlug: 'book', seq: 1, moves: [{ from: 'research', to: 'ideas' }] }]);
    store.notifyMoved('book', 'research/notes.md', null);
    expect(useOpenEditorStore.getState().moves.at(-1)?.seq).toBe(2);
  });

  it('applies a restructure as one batch, so each file follows at most one rename', () => {
    const store = useOpenEditorStore.getState();
    store.register(editor({ owner: 'workspace', path: 'chapters/02-untitled/draft.md' }));
    // Inserting before chapter 2 shifts 02 → 03 and 03 → 04 in one go.
    store.notifyMovedBatch('book', [
      { from: 'chapters/02-untitled', to: 'chapters/03-untitled' },
      { from: 'chapters/03-untitled', to: 'chapters/04-untitled' },
    ]);
    const batch = useOpenEditorStore.getState().moves.at(-1)!;
    expect(batch.moves).toHaveLength(2);
    expect(remapThroughBatch('chapters/02-untitled/draft.md', batch.moves)).toBe('chapters/03-untitled/draft.md');
    expect(remapThroughBatch('chapters/03-untitled/notes.md', batch.moves)).toBe('chapters/04-untitled/notes.md');
    expect(remapThroughBatch('source/other.md', batch.moves)).toBe('source/other.md');
  });

  it('unregisters only the owner it is asked to', () => {
    const store = useOpenEditorStore.getState();
    store.register(editor({ owner: 'manuscript', path: 'a.md' }));
    store.register(editor({ owner: 'workspace', path: 'b.md' }));
    store.unregister('workspace');
    expect(useOpenEditorStore.getState().editors.map((e) => e.path)).toEqual(['a.md']);
  });

  it('before an agent turn, saves dirty editors of that book and keeps work it cannot save', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const clean = editor({ path: 'a.md', isDirty: () => false });
    const failing = editor({ owner: 'workspace', path: 'b.md', save: vi.fn(async () => { throw new Error('EIO'); }) });
    const otherBook = editor({ owner: 'other', bookSlug: 'other-book', path: 'c.md' });
    const store = useOpenEditorStore.getState();
    store.register(clean);
    store.register(failing);
    store.register(otherBook);

    await expect(store.saveAllBeforeAgent('book')).resolves.toBeUndefined();

    expect(clean.save).not.toHaveBeenCalled();
    expect(failing.save).toHaveBeenCalledTimes(1);
    expect(failing.keepUnsaved).toHaveBeenCalledTimes(1);
    expect(otherBook.save).not.toHaveBeenCalled();
  });

  it('remaps paths through a move', () => {
    expect(isAtOrInside('research/a.md', 'research')).toBe(true);
    expect(isAtOrInside('researcher/a.md', 'research')).toBe(false);
    expect(remapMovedPath('research/a.md', { from: 'research', to: 'notes/research' })).toBe('notes/research/a.md');
    expect(remapMovedPath('research/a.md', { from: 'research/a.md', to: null })).toBeNull();
    expect(remapMovedPath('other.md', { from: 'research', to: 'x' })).toBe('other.md');
  });

  it('treats Windows-style backslash paths like forward-slash ones', async () => {
    const draftNotes = editor({ path: 'chapters\\03-a\\notes.md' });
    const store = useOpenEditorStore.getState();
    store.register(draftNotes);
    expect(useOpenEditorStore.getState().editors[0].path).toBe('chapters/03-a/notes.md');
    await store.saveIfAffected('book', 'chapters/03-a');
    expect(draftNotes.save).toHaveBeenCalledTimes(1);
    store.notifyMoved('book', 'chapters\\03-a', 'chapters/04-a');
    expect(useOpenEditorStore.getState().moves.at(-1)?.moves).toEqual([{ from: 'chapters/03-a', to: 'chapters/04-a' }]);
    expect(remapMovedPath('chapters\\03-a\\notes.md', { from: 'chapters/03-a', to: 'chapters/04-a' })).toBe('chapters/04-a/notes.md');
    expect(isAtOrInside('chapters\\03-a\\notes.md', 'chapters/03-a')).toBe(true);
  });

  it('reports a failed pre-move save in plain words so the move is abandoned', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    useOpenEditorStore.getState().register(editor({ path: 'source/ideas.md', save: async () => { throw new Error('EIO'); } }));
    await expect(useOpenEditorStore.getState().saveIfAffected('book', 'source/ideas.md')).rejects.toThrow(
      /couldn't be saved first, so nothing was moved/,
    );
  });

  it('hands a file over: the holder saves and closes so another surface can open it', async () => {
    const holder = editor({ owner: 'manuscript', path: 'chapters/02-b/draft.md' });
    holder.release = vi.fn(async () => useOpenEditorStore.getState().unregister('manuscript'));
    useOpenEditorStore.getState().register(holder);
    await useOpenEditorStore.getState().takeOver('workspace', 'book', 'chapters\\02-b\\draft.md');
    expect(holder.release).toHaveBeenCalledTimes(1);
    expect(useOpenEditorStore.getState().register(editor({ owner: 'workspace', path: 'chapters/02-b/draft.md' }))).toBe(true);
  });
});
