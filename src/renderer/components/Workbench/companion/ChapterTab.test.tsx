import { describe, it, expect, vi } from 'vitest';
import { act, screen, fireEvent, waitFor } from '@testing-library/react';
import type { BookDashboardData } from '@domain/types';
import { ChapterTab } from './ChapterTab';
import { useBookStore } from '../../../stores/bookStore';
import { useDashboardStore } from '../../../stores/dashboardStore';
import { useFileChangeStore } from '../../../stores/fileChangeStore';
import { useViewStore } from '../../../stores/viewStore';
import { useOpenEditorStore } from '../../../stores/openEditorStore';
import { runBookTurn, useBookTurnStore } from '../../../stores/bookTurnStore';
import { useUnsavedTextStore } from '../../../stores/unsavedTextStore';
import { useChapterSelectionStore } from '../../../stores/chapterSelectionStore';
import { renderApp } from '../../../../test/renderWithState';
import { resetStoresBeforeEach } from '../../../../test/resetStores';

resetStoresBeforeEach(useBookStore, useDashboardStore, useFileChangeStore, useViewStore, useOpenEditorStore, useBookTurnStore, useUnsavedTextStore, useChapterSelectionStore);

const CHAPTERS = [
  { slug: '00-0-copyright', wordCount: 0 },
  { slug: '01-opening', wordCount: 1200 },
  { slug: '02-the-burger', wordCount: 900 },
];

function makeDashboardData(recentPath: string): BookDashboardData {
  return {
    bookSlug: 'book-a',
    pipeline: { currentPhase: null, completedCount: 0, totalCount: 0 },
    wordCount: { current: 2100, target: null, perChapter: [] },
    lastInteraction: null,
    revisionTasks: { total: 0, completed: 0, items: [] },
    recentFiles: [{ path: recentPath, modifiedAt: '2026-03-01T00:00:00.000Z', wordCount: 5 }],
    daysInProgress: 1,
    bookTitle: 'Test Book',
    bookStatus: 'first-draft',
  };
}

function seedBook() {
  return [useBookStore, { activeSlug: 'book-a', chapters: CHAPTERS }] as const;
}

describe('ChapterTab', () => {
  it('shows the empty hint when the book has no chapters', () => {
    renderApp(<ChapterTab />);
    expect(
      screen.getByText('Chapters appear here as Verity drafts them.'),
    ).toBeInTheDocument();
  });

  it('defaults to the last written chapter and renders its draft', async () => {
    const read = vi.fn(async () => 'The prose of the burger chapter.');
    const { bridge } = renderApp(<ChapterTab />, {
      stores: [seedBook()],
      bridge: { files: { read } },
    });

    expect(
      await screen.findByText('The prose of the burger chapter.'),
    ).toBeInTheDocument();
    expect(bridge.files.read).toHaveBeenCalledWith(
      'book-a',
      'chapters/02-the-burger/draft.md',
    );

    // Human-readable labels: body chapters get "Ch N — Title", front matter its plain title
    expect(
      screen.getByRole('option', { name: /Ch 2 — The Burger · 900w/ }),
    ).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Copyright' })).toBeInTheDocument();
  });

  it('prefers the most recently modified chapter from dashboard recents', async () => {
    const { bridge } = renderApp(<ChapterTab />, {
      stores: [
        seedBook(),
        [useDashboardStore, { data: makeDashboardData('chapters/01-opening/draft.md') }],
      ],
    });

    await waitFor(() =>
      expect(bridge.files.read).toHaveBeenCalledWith(
        'book-a',
        'chapters/01-opening/draft.md',
      ),
    );
  });

  it('switches chapters via the dropdown', async () => {
    const { bridge } = renderApp(<ChapterTab />, { stores: [seedBook()] });

    fireEvent.change(screen.getByTitle('Select chapter'), {
      target: { value: '01-opening' },
    });

    await waitFor(() =>
      expect(bridge.files.read).toHaveBeenCalledWith(
        'book-a',
        'chapters/01-opening/draft.md',
      ),
    );
  });

  it('switches chapters via the scrubber dots', async () => {
    const { bridge } = renderApp(<ChapterTab />, { stores: [seedBook()] });

    fireEvent.click(screen.getByTitle('Ch 1 — Opening'));

    await waitFor(() =>
      expect(bridge.files.read).toHaveBeenCalledWith(
        'book-a',
        'chapters/01-opening/draft.md',
      ),
    );
  });

  it('shows the no-draft message when the draft read fails', async () => {
    const read = vi.fn(async () => {
      throw new Error('ENOENT');
    });
    renderApp(<ChapterTab />, {
      stores: [seedBook()],
      bridge: { files: { read } },
    });

    expect(
      await screen.findByText('No draft yet for Ch 2 — The Burger.'),
    ).toBeInTheDocument();
  });

  it('jumps to the manuscript view for the selected chapter', () => {
    renderApp(<ChapterTab />, { stores: [seedBook()] });

    fireEvent.click(screen.getByRole('button', { name: 'Open in Manuscript →' }));

    expect(useViewStore.getState().currentView).toBe('manuscript');
  });
});

describe('ChapterTab editing (the Manuscript editor, in the Workspace)', () => {
  // A small fake disk the editor reads and writes.
  function fakeDisk(initial: Record<string, string>) {
    const disk = { ...initial };
    return {
      disk,
      read: vi.fn(async (_slug: string, path: string) => {
        if (!(path in disk)) throw new Error('ENOENT');
        return disk[path];
      }),
      write: vi.fn(async (_slug: string, path: string, content: string) => {
        disk[path] = content;
      }),
      exists: vi.fn(async () => true),
    };
  }
  const BURGER = 'chapters/02-the-burger/draft.md';

  async function openRaw(files: ReturnType<typeof fakeDisk>) {
    renderApp(<ChapterTab />, { stores: [seedBook()], bridge: { files } });
    await screen.findByText('Burger prose.');
    fireEvent.click(screen.getByRole('button', { name: 'RAW' }));
    const box = await screen.findByPlaceholderText('Start writing...');
    await waitFor(() => expect(box).toHaveValue('Burger prose.'));
    return box;
  }

  it('edits and saves the chapter beside the chat', async () => {
    const files = fakeDisk({ [BURGER]: 'Burger prose.' });
    const box = await openRaw(files);
    fireEvent.change(box, { target: { value: 'Burger prose, revised.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(files.write).toHaveBeenCalledWith('book-a', BURGER, 'Burger prose, revised.'));
    expect(useOpenEditorStore.getState().editorFor('book-a', BURGER)?.owner).toBe('workspace');
  });

  it('locks as soon as a turn is sent, after saving unsaved work first', async () => {
    const files = fakeDisk({ [BURGER]: 'Burger prose.' });
    const box = await openRaw(files);
    fireEvent.change(box, { target: { value: 'Typed before sending.' } });

    let finishTurn: () => void = () => undefined;
    const turn = runBookTurn('book-a', () => new Promise<void>((r) => { finishTurn = r; }));

    await waitFor(() => expect(files.write).toHaveBeenCalledWith('book-a', BURGER, 'Typed before sending.'));
    expect(await screen.findByText(/An agent is working on this book — editing is paused\./)).toBeInTheDocument();
    expect(screen.getByPlaceholderText('Start writing...')).toHaveAttribute('readonly');

    act(() => finishTurn());
    await turn;
    await waitFor(() => expect(screen.getByPlaceholderText('Start writing...')).not.toHaveAttribute('readonly'));
  });

  it('never silently overwrites a version an agent wrote meanwhile', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const files = fakeDisk({ [BURGER]: 'Burger prose.' });
    const box = await openRaw(files);
    fireEvent.change(box, { target: { value: 'My edit.' } });
    files.disk[BURGER] = 'Verity rewrote this.'; // written behind the editor's back

    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText(/changed outside the editor/)).toBeInTheDocument();
    expect(files.disk[BURGER]).toBe('Verity rewrote this.');

    // Keep mine is the explicit choice to replace it.
    fireEvent.click(screen.getByRole('button', { name: 'Keep mine' }));
    await waitFor(() => expect(screen.queryByText(/changed outside the editor/)).toBeNull());
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(files.disk[BURGER]).toBe('My edit.'));
  });

  it('takes the chapter over when it is open for editing in the Manuscript: that one saves and closes', async () => {
    const files = fakeDisk({ [BURGER]: 'Burger prose.' });
    const release = vi.fn(async () => {
      files.disk[BURGER] = 'Saved by the Manuscript on hand-over.';
      useOpenEditorStore.getState().unregister('manuscript');
    });
    useOpenEditorStore.getState().register({
      owner: 'manuscript', bookSlug: 'book-a', path: BURGER,
      save: async () => undefined, isDirty: () => true, keepUnsaved: () => undefined, release,
    });
    renderApp(<ChapterTab />, { stores: [seedBook()], bridge: { files } });
    await screen.findByText('Burger prose.');
    fireEvent.click(screen.getByRole('button', { name: 'RAW' }));
    await waitFor(() => expect(screen.getByPlaceholderText('Start writing...')).toHaveValue('Saved by the Manuscript on hand-over.'));
    expect(release).toHaveBeenCalledTimes(1);
    expect(useOpenEditorStore.getState().editorFor('book-a', BURGER)?.owner).toBe('workspace');
  });

  it('follows the chapter when it is renumbered, and closes the editor when it is archived', async () => {
    const files = fakeDisk({ [BURGER]: 'Burger prose.', 'chapters/03-the-burger/draft.md': 'Burger prose.' });
    await openRaw(files);
    act(() => {
      useBookStore.setState({ chapters: [...CHAPTERS, { slug: '03-the-burger', wordCount: 900 }] });
      useOpenEditorStore.getState().notifyMoved('book-a', 'chapters/02-the-burger', 'chapters/03-the-burger');
    });
    await waitFor(() => expect(files.read).toHaveBeenCalledWith('book-a', 'chapters/03-the-burger/draft.md'));
    await waitFor(() => expect(useOpenEditorStore.getState().editorFor('book-a', 'chapters/03-the-burger/draft.md')?.owner).toBe('workspace'));

    act(() => useOpenEditorStore.getState().notifyMoved('book-a', 'chapters/03-the-burger', null));
    await waitFor(() => expect(screen.queryByPlaceholderText('Start writing...')).toBeNull());
  });

  it('keeps unsaved RAW text when switching to the Editor while locked (review #1)', async () => {
    const files = fakeDisk({ [BURGER]: 'Burger prose.' });
    const box = await openRaw(files);
    fireEvent.change(box, { target: { value: 'Unsaved while locked.' } });
    act(() => useBookTurnStore.getState().begin('book-a')); // locked without a save first
    fireEvent.click(screen.getByRole('button', { name: 'Editor' }));
    expect(await screen.findByLabelText('Chapter editor')).toHaveTextContent('Unsaved while locked.');
    // Still counts as unsaved, so it will be saved (or kept), never dropped.
    expect(useOpenEditorStore.getState().editorFor('book-a', BURGER)?.isDirty()).toBe(true);
    act(() => useBookTurnStore.getState().end('book-a'));
    fireEvent.click(await screen.findByRole('button', { name: 'Save' }));
    await waitFor(() => expect(files.disk[BURGER]).toBe('Unsaved while locked.'));
  });

  it('hands the chapter back to the Manuscript when it opens it: saves unsaved Workspace edits and returns to the reader', async () => {
    const files = fakeDisk({ [BURGER]: 'Burger prose.' });
    const box = await openRaw(files);
    fireEvent.change(box, { target: { value: 'Unsaved Workspace edit.' } });
    await act(() => useOpenEditorStore.getState().takeOver('manuscript', 'book-a', BURGER));
    expect(files.disk[BURGER]).toBe('Unsaved Workspace edit.');
    await waitFor(() => expect(screen.queryByPlaceholderText('Start writing...')).toBeNull());
    expect(useOpenEditorStore.getState().editorFor('book-a', BURGER)).toBeUndefined();
    // The reader shows the saved text.
    expect(await screen.findByText('Unsaved Workspace edit.')).toBeInTheDocument();
  });

  it('stays on the followed chapter while the chapter list catches up after a reorder (review #3)', async () => {
    const files = fakeDisk({ [BURGER]: 'Burger prose.', 'chapters/03-the-burger/draft.md': 'Burger prose.' });
    await openRaw(files);
    act(() => useOpenEditorStore.getState().notifyMovedBatch('book-a', [{ from: 'chapters/02-the-burger', to: 'chapters/03-the-burger' }]));
    await waitFor(() => expect(files.read).toHaveBeenCalledWith('book-a', 'chapters/03-the-burger/draft.md'));
    act(() => useBookStore.setState({ chapters: [...CHAPTERS.slice(0, 2), { slug: '03-the-burger', wordCount: 900 }] }));
    await waitFor(() => expect(screen.getByTitle('Select chapter')).toHaveValue('03-the-burger'));
    expect(files.read).not.toHaveBeenCalledWith('book-a', 'chapters/01-opening/draft.md');
  });

  it('shows a new version straight away when there are no unsaved edits (review #5)', async () => {
    const files = fakeDisk({ [BURGER]: 'Burger prose.' });
    await openRaw(files);
    files.disk[BURGER] = 'Verity revised it.';
    act(() => useFileChangeStore.getState().notifyChange());
    await waitFor(() => expect(screen.getByPlaceholderText('Start writing...')).toHaveValue('Verity revised it.'));
    expect(screen.queryByText(/changed outside the editor/)).toBeNull();
  });

  it('never recreates a file that was moved or removed from under the editor (review #7)', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const files = fakeDisk({ [BURGER]: 'Burger prose.' });
    const box = await openRaw(files);
    fireEvent.change(box, { target: { value: 'Edit after the move.' } });
    delete files.disk[BURGER];
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await new Promise((r) => setTimeout(r, 50));
    expect(BURGER in files.disk).toBe(false);
    expect(files.write).not.toHaveBeenCalled();
  });

  it('pauses "Save again" for kept text while an agent works on the book (re-review A)', async () => {
    useUnsavedTextStore.setState({
      loaded: true,
      items: [{ id: 'k1', bookSlug: 'book-a', path: BURGER, text: 'Kept words.', keptAt: '2026-12-10T00:00:00Z', recoveryFile: '/tmp/k1.md' }],
    });
    const files = fakeDisk({ [BURGER]: 'Burger prose.' });
    renderApp(<ChapterTab />, { stores: [seedBook()], bridge: { files, unsaved: { list: vi.fn(async () => []) } } });
    const saveAgain = await screen.findByRole('button', { name: 'Save again' });
    expect(saveAgain).not.toBeDisabled();
    act(() => useBookTurnStore.getState().begin('book-a'));
    expect(screen.getByRole('button', { name: 'Save again' })).toBeDisabled();
  });

  it('clears a recovery copy once that same text is saved (re-review B)', async () => {
    const discard = vi.fn(async () => undefined);
    useUnsavedTextStore.setState({
      loaded: true,
      items: [{ id: 'k2', bookSlug: 'book-a', path: BURGER, text: 'Kept words.', keptAt: '2026-12-10T00:00:00Z', recoveryFile: '/tmp/k2.md' }],
    });
    const files = fakeDisk({ [BURGER]: 'Burger prose.' });
    renderApp(<ChapterTab />, { stores: [seedBook()], bridge: { files, unsaved: { list: vi.fn(async () => []), discard } } });
    await screen.findByText('Burger prose.');
    fireEvent.click(screen.getByRole('button', { name: 'RAW' }));
    const box = await screen.findByPlaceholderText('Start writing...');
    await waitFor(() => expect(box).toHaveValue('Burger prose.'));
    fireEvent.change(box, { target: { value: 'Kept words.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(discard).toHaveBeenCalledWith('k2'));
    await waitFor(() => expect(useUnsavedTextStore.getState().items).toEqual([]));
  });

  it('keeps a drag-selection that ends in the margin (no jump to the end) — #42', async () => {
    const files = fakeDisk({ [BURGER]: 'First paragraph here.\n\nSecond paragraph.' });
    renderApp(<ChapterTab />, { stores: [seedBook()], bridge: { files } });
    await screen.findByText('First paragraph here.');
    fireEvent.click(screen.getByRole('button', { name: 'Editor' }));
    const surface = await screen.findByLabelText('Chapter editor');
    type Tiptap = { state: { selection: { from: number; to: number; empty: boolean }; doc: { content: { size: number } } }; commands: { setTextSelection: (r: { from: number; to: number }) => void } };
    const editor = (surface as HTMLElement & { editor: Tiptap }).editor;
    const scrollArea = surface.closest('.overflow-y-auto') as HTMLElement;

    // Drag from inside the text, released in the margin: the click lands on the scroll area.
    act(() => editor.commands.setTextSelection({ from: 2, to: 9 }));
    fireEvent.mouseDown(surface.parentElement as HTMLElement); // pressed inside the text area, not the margin
    fireEvent.click(scrollArea);
    expect(editor.state.selection).toMatchObject({ from: 2, to: 9 });

    // A plain click in the empty margin still places the caret (here: the end, as jsdom has no layout).
    act(() => editor.commands.setTextSelection({ from: 3, to: 3 }));
    fireEvent.mouseDown(scrollArea);
    fireEvent.click(scrollArea);
    expect(editor.state.selection.from).toBe(editor.state.doc.content.size - 1);
  });

  it('holds a passage selected in the Reader for the next chat message, and lets it go on a click in the chapter — #46', async () => {
    const files = fakeDisk({ [BURGER]: 'First paragraph.\n\nSecond paragraph.\n\nThird paragraph.' });
    renderApp(<ChapterTab />, { stores: [seedBook()], bridge: { files } });
    const second = await screen.findByText('Second paragraph.');

    const range = document.createRange();
    range.selectNodeContents(second);
    act(() => {
      window.getSelection()!.removeAllRanges();
      window.getSelection()!.addRange(range);
      document.dispatchEvent(new Event('selectionchange'));
    });
    expect(useChapterSelectionStore.getState().held).toMatchObject({
      bookSlug: 'book-a', path: BURGER, startBlock: 1, endBlock: 1, blockCount: 3, selectedText: 'Second paragraph.',
    });
    // No notice above the chapter (it pushed the text down); the highlight says it.
    expect(screen.queryByText(/goes with your next message/)).toBeNull();

    // A plain click (caret) in the chapter lets it go.
    act(() => {
      const caret = document.createRange();
      caret.setStart(second.firstChild!, 3);
      caret.collapse(true);
      window.getSelection()!.removeAllRanges();
      window.getSelection()!.addRange(caret);
      document.dispatchEvent(new Event('selectionchange'));
    });
    expect(useChapterSelectionStore.getState().held).toBeNull();
  });

  it('puts the editor header in a ribbon over the text, and slides it away before showing the Reader again', async () => {
    const files = fakeDisk({ [BURGER]: 'First paragraph here.' });
    renderApp(<ChapterTab />, { stores: [seedBook()], bridge: { files } });
    await screen.findByText('First paragraph here.');
    fireEvent.click(screen.getByRole('button', { name: 'Editor' }));
    await screen.findByLabelText('Chapter editor');
    const ribbon = document.querySelector('[data-editor-ribbon]') as HTMLElement;
    expect(ribbon).toContainElement(screen.getByRole('button', { name: 'Save' }));
    expect(ribbon).toContainElement(screen.getByRole('button', { name: 'Close' }));
    // The text's scroll area is not below the ribbon in the layout: the ribbon floats over it.
    expect(ribbon.contains(document.querySelector('[data-scroll-root]'))).toBe(false);

    fireEvent.click(screen.getByRole('button', { name: 'Reader' }));
    await waitFor(() => expect(ribbon.className).toContain('ne-ribbon-out'));
    expect(await screen.findByText('First paragraph here.')).toBeInTheDocument();
    await waitFor(() => expect(document.querySelector('[data-editor-ribbon]')).toBeNull());
  });

  it('Ctrl+F finds in the chapter; in the Editor, replace changes the text — #51', async () => {
    const files = fakeDisk({ [BURGER]: 'The cat sat.\n\nA cat ran.' });
    renderApp(<ChapterTab />, { stores: [seedBook()], bridge: { files } });
    const first = await screen.findByText('The cat sat.');
    fireEvent.pointerDown(first);
    fireEvent.keyDown(window, { key: 'f', ctrlKey: true });
    const box = await screen.findByLabelText('Find');
    fireEvent.change(box, { target: { value: 'cat' } });
    await waitFor(() => expect(screen.getByText('1 of 2')).toBeInTheDocument());
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(screen.getByText('2 of 2')).toBeInTheDocument();

    // The bar follows into the Editor, where replace works.
    fireEvent.click(screen.getByRole('button', { name: 'Editor' }));
    const surface = await screen.findByLabelText('Chapter editor');
    await waitFor(() => expect(screen.getByText('2 of 2')).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: 'Show replace' }));
    fireEvent.change(screen.getByLabelText('Replace with'), { target: { value: 'dog' } });
    fireEvent.click(screen.getByRole('button', { name: 'Replace all' }));
    await waitFor(() => expect(surface).toHaveTextContent('The dog sat.A dog ran.'));
    expect(screen.getByText('Replaced 2 in this chapter.')).toBeInTheDocument();
  });

  it("Ctrl+F from outside the chapter pane (e.g. the chat) doesn't open the chapter's find — #51", async () => {
    const files = fakeDisk({ [BURGER]: 'The cat sat.' });
    renderApp(
      <div>
        <textarea aria-label="Chat box" />
        <ChapterTab />
      </div>,
      { stores: [seedBook()], bridge: { files } },
    );
    await screen.findByText('The cat sat.');
    const chat = screen.getByLabelText('Chat box');
    fireEvent.pointerDown(chat);
    chat.focus();
    fireEvent.keyDown(chat, { key: 'f', ctrlKey: true });
    expect(screen.queryByLabelText('Find')).toBeNull();
  });
});
