import { describe, expect, it, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { ChapterStructureResult } from '@domain/interfaces';
import { remapChapterPath, structuralUndoKey, useChapterStructure } from './useChapterStructure';
import { useFileChangeStore } from '../../stores/fileChangeStore';
import { useMotifLedgerStore } from '../../stores/motifLedgerStore';
import { useViewStore } from '../../stores/viewStore';
import { useCliActivityStore } from '../../stores/cliActivityStore';
import { installNovelEngineMock } from '../../../test/novelEngineMock';
import { resetStoresBeforeEach } from '../../../test/resetStores';

resetStoresBeforeEach(useFileChangeStore, useMotifLedgerStore, useViewStore, useCliActivityStore);

function result(overrides: Partial<ChapterStructureResult> = {}): ChapterStructureResult {
  return { label: 'Chapters reordered', renamed: {}, focus: null, warnings: [], canUndo: true, canRedo: false, ...overrides };
}

describe('remapChapterPath', () => {
  it('rewrites paths inside renamed chapter folders only', () => {
    const renamed = { '02-a': '03-a' };
    expect(remapChapterPath('chapters/02-a/notes.md', renamed)).toBe('chapters/03-a/notes.md');
    expect(remapChapterPath('chapters/02-a', renamed)).toBe('chapters/03-a');
    expect(remapChapterPath('chapters/04-b/draft.md', renamed)).toBe('chapters/04-b/draft.md');
    expect(remapChapterPath('source/pitch.md', renamed)).toBe('source/pitch.md');
    expect(remapChapterPath(null, renamed)).toBeNull();
    expect(remapChapterPath('chapters\\02-a\\notes.md', renamed)).toBe('chapters/03-a/notes.md');
  });
});

describe('structuralUndoKey', () => {
  const key = (init: KeyboardEventInit, target: EventTarget = document.body) => {
    const e = new KeyboardEvent('keydown', init);
    Object.defineProperty(e, 'target', { value: target });
    return structuralUndoKey(e);
  };

  it('maps Ctrl+Z / Ctrl+Shift+Z / Ctrl+Y outside text fields', () => {
    expect(key({ key: 'z', ctrlKey: true })).toBe('undo');
    expect(key({ key: 'Z', ctrlKey: true, shiftKey: true })).toBe('redo');
    expect(key({ key: 'y', ctrlKey: true })).toBe('redo');
    expect(key({ key: 'z' })).toBeNull();
    expect(key({ key: 'z', ctrlKey: true, altKey: true })).toBeNull();
    expect(key({ key: 'x', ctrlKey: true })).toBeNull();
  });

  it('ignores Ctrl+Z anywhere inside the editor pane (e.g. on its Save button)', () => {
    const pane = document.createElement('div');
    pane.setAttribute('data-editor-pane', '');
    const save = document.createElement('button');
    pane.appendChild(save);
    expect(key({ key: 'z', ctrlKey: true }, save)).toBeNull();
  });

  it('leaves text undo alone in inputs, textareas, the editor, dialogs and menus', () => {
    expect(key({ key: 'z', ctrlKey: true }, document.createElement('textarea'))).toBeNull();
    expect(key({ key: 'z', ctrlKey: true }, document.createElement('input'))).toBeNull();
    const dialog = document.createElement('div');
    dialog.setAttribute('role', 'dialog');
    const button = document.createElement('button');
    dialog.appendChild(button);
    expect(key({ key: 'z', ctrlKey: true }, button)).toBeNull();
  });
});

describe('useChapterStructure', () => {
  it('runs the change, saves first, leaves the deep link alone and offers Undo', async () => {
    const bridge = installNovelEngineMock({
      chapters: {
        reorder: vi.fn(async () => result({ renamed: { '02-a': '01-a' }, focus: null })),
      },
    });
    useViewStore.setState({ payload: { chapterSlug: '02-a', filePath: 'chapters/02-a/notes.md' } });
    useMotifLedgerStore.setState({ ledger: { systems: [], entries: [], structuralDevices: [], foreshadows: [], minorCharacters: [], flaggedPhrases: [], auditLog: [] } });
    const order: string[] = [];
    const onBeforeChange = vi.fn(async () => {
      order.push('save');
    });
    const onChanged = vi.fn(() => order.push('changed'));
    const { result: hook } = renderHook(() => useChapterStructure('book', { onBeforeChange, onChanged }));

    await act(() => hook.current.reorder('body', ['02-a', '01-b']));

    expect(bridge.chapters.reorder).toHaveBeenCalledWith('book', 'body', ['02-a', '01-b']);
    expect(order).toEqual(['save', 'changed']);
    expect(onChanged).toHaveBeenCalledWith({ '02-a': '01-a' }, null);
    // The deep link is left as it was (re-firing it would move the view).
    expect(useViewStore.getState().payload).toEqual({ chapterSlug: '02-a', filePath: 'chapters/02-a/notes.md' });
    expect(bridge.motifLedger.load).toHaveBeenCalledWith('book');
    expect(useFileChangeStore.getState().revision).toBe(1);
    expect(hook.current.notice).toEqual({
      text: 'Chapters reordered. The outline may still use the old chapter numbers.',
      tone: 'info',
      action: 'undo',
    });
  });

  it('offers Redo after an undo, and says when there is nothing to undo', async () => {
    const bridge = installNovelEngineMock({
      chapters: {
        undo: vi.fn(async () => result({ label: 'Undid: Chapters reordered', canUndo: false, canRedo: true })),
        redo: vi.fn(async () => null),
      },
    });
    const { result: hook } = renderHook(() => useChapterStructure('book'));
    await act(() => hook.current.undo());
    expect(hook.current.notice).toEqual({ text: 'Undid: Chapters reordered', tone: 'info', action: 'redo' });
    await act(() => hook.current.redo());
    expect(hook.current.notice?.text).toBe('Nothing to redo.');
    expect(bridge.chapters.redo).toHaveBeenCalledWith('book');
    bridge.chapters.undo.mockResolvedValue(null);
    await act(() => hook.current.undo());
    expect(hook.current.notice?.text).toBe('Nothing to undo.');
  });

  it('shows warnings and plain error messages', async () => {
    installNovelEngineMock({
      chapters: {
        rename: vi.fn(async () => result({ label: 'Chapter renamed', warnings: ["Couldn't update chapter names in the motif ledger."] })),
        archive: vi.fn(async () => {
          throw new Error("Error invoking remote method 'chapters:archive': Error: An agent is working on this book right now.");
        }),
      },
    });
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { result: hook } = renderHook(() => useChapterStructure('book'));
    await act(() => hook.current.rename('02-a', 'X'));
    expect(hook.current.notice?.text).toBe("Chapter renamed. Couldn't update chapter names in the motif ledger.");
    await act(() => hook.current.archive('02-a'));
    expect(hook.current.notice).toEqual({ text: 'An agent is working on this book right now.', tone: 'error', action: null });
    act(() => hook.current.dismissNotice());
    expect(hook.current.notice).toBeNull();
  });

  it('wires insert and moveToSection, and does nothing without a book', async () => {
    const bridge = installNovelEngineMock({
      chapters: {
        insert: vi.fn(async () => result({ label: 'Chapter inserted', focus: '03-x' })),
        moveToSection: vi.fn(async () => result({ label: 'Moved to back matter' })),
      },
    });
    const onChanged = vi.fn();
    const { result: hook } = renderHook(() => useChapterStructure('book', { onChanged }));
    await act(() => hook.current.insert('02-a', 'after', 'X'));
    expect(onChanged).toHaveBeenCalledWith({}, '03-x');
    await act(() => hook.current.moveToSection('02-a', 'back'));
    expect(bridge.chapters.moveToSection).toHaveBeenCalledWith('book', '02-a', 'back');

    const none = renderHook(() => useChapterStructure(''));
    await act(() => none.result.current.insert('02-a', 'after', 'X'));
    expect(bridge.chapters.insert).toHaveBeenCalledTimes(1);
  });

  it('refuses changes, undo and redo while the book is locked', async () => {
    const bridge = installNovelEngineMock();
    useCliActivityStore.setState({ calls: { c: { isActive: true, callMeta: { bookSlug: 'book' } } } } as never);
    const { result: hook } = renderHook(() => useChapterStructure('book'));
    await act(() => hook.current.undo());
    await act(() => hook.current.reorder('body', ['a']));
    expect(bridge.chapters.undo).not.toHaveBeenCalled();
    expect(bridge.chapters.reorder).not.toHaveBeenCalled();
    expect(hook.current.notice).toEqual({ text: 'Paused while an agent is working on this book.', tone: 'error', action: null });
  });

  it('recovers an interrupted change and reports what it did', async () => {
    const bridge = installNovelEngineMock({ chapters: { recover: vi.fn(async () => ['Put back 2 chapter folder(s).']) } });
    const { result: hook } = renderHook(() => useChapterStructure('book'));
    await act(() => hook.current.recover());
    expect(hook.current.notice?.text).toBe('Put back 2 chapter folder(s).');
    bridge.chapters.recover.mockResolvedValue([]);
    await act(() => hook.current.recover());
    expect(hook.current.notice?.text).toBe('Nothing needed fixing.');
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    bridge.chapters.recover.mockRejectedValue(new Error("Error invoking remote method 'chapters:recover': Error: Still locked."));
    await act(() => hook.current.recover());
    expect(hook.current.notice).toEqual({ text: 'Still locked.', tone: 'error', action: null });
  });

  it('aborts the change when the pre-change save fails, or when text was typed during it', async () => {
    const bridge = installNovelEngineMock({ chapters: { reorder: vi.fn(async () => result()) } });
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const failing = renderHook(() =>
      useChapterStructure('book', { onBeforeChange: async () => { throw new Error('EIO'); } }),
    );
    await act(() => failing.result.current.reorder('body', ['a']));
    expect(bridge.chapters.reorder).not.toHaveBeenCalled();
    expect(failing.result.current.notice?.text).toMatch(/couldn't be saved first, so the chapters weren't changed/);
    expect(failing.result.current.pending).toBe(false);

    const typedDuringSave = renderHook(() =>
      useChapterStructure('book', { onBeforeChange: async () => undefined, hasUnsavedChanges: () => true }),
    );
    await act(() => typedDuringSave.result.current.reorder('body', ['a']));
    expect(bridge.chapters.reorder).not.toHaveBeenCalled();
    expect(typedDuringSave.result.current.notice?.text).toMatch(/You typed while your changes were being saved/);
  });

  it('shows what startup recovery did in this book', async () => {
    installNovelEngineMock({ chapters: { takeStartupNotes: vi.fn(async () => ['Put chapter "01-a" back from a leftover folder.']) } });
    const { result: hook } = renderHook(() => useChapterStructure('book'));
    await waitFor(() => expect(hook.current.notice?.text).toBe('Put chapter "01-a" back from a leftover folder.'));
  });
});

