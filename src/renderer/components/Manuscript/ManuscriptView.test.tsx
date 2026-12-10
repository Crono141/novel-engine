import { describe, it, expect, beforeAll, afterEach, vi } from 'vitest';
import { screen, fireEvent, act, waitFor } from '@testing-library/react';
import type { FileEntry } from '@domain/types';
import { ManuscriptView } from './ManuscriptView';
import { useBookStore } from '../../stores/bookStore';
import { useCliActivityStore } from '../../stores/cliActivityStore';
import { useFileChangeStore } from '../../stores/fileChangeStore';
import { useViewStore } from '../../stores/viewStore';
import { useOpenEditorStore } from '../../stores/openEditorStore';
import { renderApp } from '../../../test/renderWithState';
import { resetStoresBeforeEach } from '../../../test/resetStores';

resetStoresBeforeEach(useBookStore, useCliActivityStore, useFileChangeStore, useViewStore, useOpenEditorStore);

beforeAll(() => {
  if (!Element.prototype.scrollIntoView) {
    Element.prototype.scrollIntoView = () => undefined;
  }
  if (typeof IntersectionObserver === 'undefined') {
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        observe(): void {}
        unobserve(): void {}
        disconnect(): void {}
      },
    );
  }
});

afterEach(() => {
  useCliActivityStore.getState().destroyListener();
});

const CHAPTER_DIRS: FileEntry[] = [
  { name: '00-0-copyright', path: 'chapters/00-0-copyright', isDirectory: true },
  { name: '01-opening', path: 'chapters/01-opening', isDirectory: true },
  { name: '02-the-burger', path: 'chapters/02-the-burger', isDirectory: true },
];

const DRAFTS: Record<string, string> = {
  'chapters/01-opening/draft.md': 'Opening prose.',
  'chapters/02-the-burger/draft.md': 'Burger prose.',
};

function renderView(viewSeed: Record<string, unknown> = {}) {
  return renderApp(<ManuscriptView />, {
    stores: [
      [useBookStore, { activeSlug: 'book-a' }],
      [useViewStore, viewSeed],
    ],
    bridge: {
      files: {
        listDir: vi.fn(async () => CHAPTER_DIRS),
        exists: vi.fn(async (_slug: string, path: string) => path in DRAFTS || CHAPTER_DIRS.some((d) => d.path === path)),
        read: vi.fn(async (_slug: string, path: string) => {
          const content = DRAFTS[path];
          if (content === undefined) throw new Error('ENOENT');
          return content;
        }),
      },
      books: {
        wordCount: vi.fn(async () => [
          { slug: '01-opening', wordCount: 1200 },
          { slug: '02-the-burger', wordCount: 900 },
        ]),
      },
    },
  });
}

describe('ManuscriptView', () => {
  it('asks for a book when none is active', () => {
    renderApp(<ManuscriptView />);
    expect(
      screen.getByText('Select a book in the Library to read its manuscript'),
    ).toBeInTheDocument();
  });

  it('defaults to the first body chapter and shows its draft with position info', async () => {
    renderView();

    expect(await screen.findByText('Opening prose.')).toBeInTheDocument();
    expect(screen.getByText(/Chapter 1 of 2/)).toBeInTheDocument();
    expect(screen.getByText(/2,100 words/)).toBeInTheDocument();
  });

  it('loads another chapter when selected in the rail', async () => {
    renderView();
    await screen.findByText('Opening prose.');

    fireEvent.click(screen.getByText('The Burger'));

    expect(await screen.findByText('Burger prose.')).toBeInTheDocument();
    expect(screen.getByText(/Chapter 2 of 2/)).toBeInTheDocument();
  });

  it('shows the no-draft message for chapters without a draft', async () => {
    renderView();
    await screen.findByText('Opening prose.');

    fireEvent.click(screen.getByText('Copyright'));

    expect(await screen.findByText('No draft yet for Copyright.')).toBeInTheDocument();
  });

  it('edits an untracked chapter in RAW mode and saves through the bridge', async () => {
    const { bridge } = renderView();
    await screen.findByText('Opening prose.');

    fireEvent.click(screen.getByRole('button', { name: 'RAW' }));

    // Wait until the loaded editor is settled, then always act on the current
    // element (slow CI runners can re-render between steps).
    await waitFor(() => expect(screen.getByPlaceholderText('Start writing...')).toHaveValue('Opening prose.'));
    // Chapter 01 is below the tracked threshold — no tracked-edit banner
    expect(screen.queryByText(/editing Verity's draft/)).toBeNull();

    fireEvent.change(screen.getByPlaceholderText('Start writing...'), { target: { value: 'Opening prose, revised.' } });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(
      () =>
        expect(bridge.files.write).toHaveBeenCalledWith(
          'book-a',
          'chapters/01-opening/draft.md',
          'Opening prose, revised.',
        ),
      { timeout: 5000 },
    );
  });

  it('edits in the WYSIWYG Editor with a formatting toolbar and saves Markdown', async () => {
    const { bridge } = renderView();
    await screen.findByText('Opening prose.');

    fireEvent.click(screen.getByRole('button', { name: 'Editor' }));

    const surface = await screen.findByLabelText('Chapter editor');
    expect(surface).toHaveTextContent('Opening prose.');
    expect(screen.getByRole('toolbar', { name: 'Formatting' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();

    const editor = (surface as HTMLElement & { editor: { commands: { insertContentAt: (pos: number, text: string) => void } } }).editor;
    act(() => editor.commands.insertContentAt(1, 'Revised: '));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() =>
      expect(bridge.files.write).toHaveBeenCalledWith('book-a', 'chapters/01-opening/draft.md', 'Revised: Opening prose.'),
    );
  });

  it('never shows or saves one chapter\'s text under another when switching chapters in the Editor', async () => {
    const { bridge } = renderView();
    await screen.findByText('Opening prose.');
    fireEvent.click(screen.getByRole('button', { name: 'Editor' }));
    expect(await screen.findByLabelText('Chapter editor')).toHaveTextContent('Opening prose.');

    // Hold the next chapter's first read so the switch happens before its text arrives.
    let releaseBurger: () => void = () => undefined;
    let heldOnce = false;
    const readDefault = bridge.files.read.getMockImplementation();
    bridge.files.read.mockImplementation(async (slug: string, path: string) => {
      if (path === 'chapters/02-the-burger/draft.md' && !heldOnce) {
        heldOnce = true;
        await new Promise<void>((resolve) => {
          releaseBurger = resolve;
        });
      }
      return readDefault ? readDefault(slug, path) : '';
    });

    fireEvent.click(screen.getByText('The Burger'));

    // While the new chapter loads, no editor shows the previous chapter's text.
    await waitFor(() => expect(screen.queryByLabelText('Chapter editor')).toBeNull());
    expect(screen.getByText('Loading…')).toBeInTheDocument();

    act(() => releaseBurger());
    const surface = await screen.findByLabelText('Chapter editor');
    expect(surface).toHaveTextContent('Burger prose.');
    expect(surface).not.toHaveTextContent('Opening prose.');

    const editor = (surface as HTMLElement & { editor: { commands: { insertContentAt: (pos: number, text: string) => void } } }).editor;
    act(() => editor.commands.insertContentAt(1, 'More: '));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() =>
      expect(bridge.files.write).toHaveBeenCalledWith('book-a', 'chapters/02-the-burger/draft.md', 'More: Burger prose.'),
    );
    for (const [, path, content] of bridge.files.write.mock.calls as [string, string, string][]) {
      if (path === 'chapters/02-the-burger/draft.md') expect(content).not.toContain('Opening prose.');
    }
  });

  it('carries unsaved RAW edits into the Editor when switching modes', async () => {
    const { bridge } = renderView();
    await screen.findByText('Opening prose.');

    fireEvent.click(screen.getByRole('button', { name: 'RAW' }));
    await waitFor(() => expect(screen.getByPlaceholderText('Start writing...')).toHaveValue('Opening prose.'));
    fireEvent.change(screen.getByPlaceholderText('Start writing...'), { target: { value: 'Typed in **RAW**.' } });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: 'Editor' }));

    const surface = await screen.findByLabelText('Chapter editor');
    expect(surface).toHaveTextContent('Typed in RAW.');
    expect(surface.querySelector('strong')).toHaveTextContent('RAW');
    // Saved once on the way across, not again when the RAW editor unmounted.
    await waitFor(() => expect(bridge.files.write).toHaveBeenCalledTimes(1));
    expect(bridge.files.write).toHaveBeenCalledWith('book-a', 'chapters/01-opening/draft.md', 'Typed in **RAW**.');
  });

  it('shows the tracked-edit banner for Verity drafts (chapter 02+) and opens the edits modal', async () => {
    renderView();
    await screen.findByText('Opening prose.');

    fireEvent.click(screen.getByText('The Burger'));
    fireEvent.click(screen.getByRole('button', { name: 'Editor' }));

    expect(await screen.findByText(/You're editing Verity's draft\./)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'View my changes' }));
    // versions.getUserEdits default → null → no-edits message
    expect(
      await screen.findByText("No edits since Verity's last draft."),
    ).toBeInTheDocument();
  });

  it('pauses tracked-draft editing while an agent call is active for this book', async () => {
    renderView();
    await screen.findByText('Opening prose.');

    act(() => {
      useCliActivityStore.getState().handleStreamEvent({
        type: 'callStart',
        agentName: 'Verity',
        model: 'test-model',
        bookSlug: 'book-a',
        callId: 'call-1',
        conversationId: 'conv-1',
      });
    });

    fireEvent.click(screen.getByText('The Burger'));
    fireEvent.click(screen.getByRole('button', { name: 'Editor' }));

    expect(
      await screen.findByText(/An agent is working on this book — editing is paused\./),
    ).toBeInTheDocument();
    expect(await screen.findByLabelText('Chapter editor')).toHaveAttribute('contenteditable', 'false');

    fireEvent.click(screen.getByRole('button', { name: 'RAW' }));
    expect(await screen.findByPlaceholderText('Start writing...')).toHaveAttribute('readonly');
  });

  it('honours chapter deep links from the view payload', async () => {
    renderView({
      currentView: 'manuscript',
      payload: { chapterSlug: '02-the-burger' },
    });

    expect(await screen.findByText('Burger prose.')).toBeInTheDocument();
  });

  it('assembles the full book in Full book scope', async () => {
    const { bridge } = renderView();
    await screen.findByText('Opening prose.');

    bridge.books.assembleManuscript.mockResolvedValue({
      content: '# Opening\n\nOpening prose.\n\n---\n\n# The Burger\n\nBurger prose.',
      chapterCount: 2,
      wordCount: 2100,
      chapters: [
        { slug: '01-opening', title: 'Opening', wordCount: 1200 },
        { slug: '02-the-burger', title: 'The Burger', wordCount: 900 },
      ],
    });

    fireEvent.click(screen.getByRole('button', { name: 'Full book' }));

    expect(await screen.findByText(/Opening prose\./)).toBeInTheDocument();
    expect(screen.getByText(/Burger prose\./)).toBeInTheDocument();
  });

  it('opens Find & Replace from the toolbar', async () => {
    renderView();
    await screen.findByText('Opening prose.');

    fireEvent.click(screen.getByTitle('Find & Replace'));

    expect(screen.getByText('Find & Replace')).toBeInTheDocument();
    expect(screen.getByPlaceholderText('Find…')).toBeInTheDocument();
  });

  it('skips a draftless body chapter and selects the first drafted one as default', async () => {
    const chapterDirs: FileEntry[] = [
      { name: '00-0-copyright', path: 'chapters/00-0-copyright', isDirectory: true },
      { name: '01-empty', path: 'chapters/01-empty', isDirectory: true },
      { name: '02-written', path: 'chapters/02-written', isDirectory: true },
    ];
    const drafts: Record<string, string> = {
      'chapters/02-written/draft.md': 'Written prose.',
    };
    const readMock = vi.fn(async (_slug: string, path: string) => {
      const content = drafts[path];
      if (content === undefined) throw new Error('ENOENT');
      return content;
    });
    renderApp(<ManuscriptView />, {
      stores: [
        [useBookStore, { activeSlug: 'book-a' }],
        [useViewStore, {}],
      ],
      bridge: {
        files: {
          listDir: vi.fn(async () => chapterDirs),
          exists: vi.fn(async (_slug: string, path: string) => path in drafts || chapterDirs.some((d) => d.path === path)),
          read: readMock,
        },
        books: {
          wordCount: vi.fn(async () => [
            { slug: '01-empty', wordCount: 0 },
            { slug: '02-written', wordCount: 700 },
          ]),
        },
      },
    });

    expect(await screen.findByText('Written prose.')).toBeInTheDocument();
    expect(readMock).not.toHaveBeenCalledWith('book-a', 'chapters/01-empty/draft.md');
    expect(readMock).toHaveBeenCalledWith('book-a', 'chapters/02-written/draft.md');
  });
});

describe('ManuscriptView structural undo', () => {
  it('Ctrl+Z / Ctrl+Shift+Z undo and redo chapter changes outside text fields only', async () => {
    const { bridge } = renderView({ currentView: 'manuscript' });
    await screen.findByText('Opening prose.');

    fireEvent.keyDown(document.body, { key: 'z', ctrlKey: true });
    await waitFor(() => expect(bridge.chapters.undo).toHaveBeenCalledWith('book-a'));
    fireEvent.keyDown(document.body, { key: 'Z', ctrlKey: true, shiftKey: true });
    await waitFor(() => expect(bridge.chapters.redo).toHaveBeenCalledWith('book-a'));

    const box = document.createElement('textarea');
    document.body.appendChild(box);
    fireEvent.keyDown(box, { key: 'z', ctrlKey: true });
    expect(bridge.chapters.undo).toHaveBeenCalledTimes(1); // typing-undo stays with the text box
    box.remove();
  });

  it('ignores the shortcut while another view is showing', async () => {
    const { bridge } = renderView({ currentView: 'workspace' });
    await screen.findByText('Opening prose.');
    fireEvent.keyDown(document.body, { key: 'z', ctrlKey: true });
    expect(bridge.chapters.undo).not.toHaveBeenCalled();
  });

  it('follows a renamed chapter after an undo', async () => {
    const { bridge } = renderView({ currentView: 'manuscript' });
    await screen.findByText('Opening prose.');
    bridge.chapters.undo.mockResolvedValue({
      label: 'Undid: Chapter renamed', renamed: { '01-opening': '01-the-opening' }, focus: null,
      warnings: [], canUndo: false, canRedo: true,
    });
    fireEvent.keyDown(document.body, { key: 'z', ctrlKey: true });
    expect(await screen.findByRole('status')).toHaveTextContent('Undid: Chapter renamed');
    expect(screen.getByRole('button', { name: 'Redo' })).toBeInTheDocument();
  });

  it('selects a newly inserted chapter once the chapter list catches up', async () => {
    const dirs: FileEntry[] = [...CHAPTER_DIRS];
    const { bridge } = renderView({ currentView: 'manuscript' });
    bridge.files.listDir.mockImplementation(async () => dirs);
    bridge.chapters.insert.mockImplementation(async () => {
      dirs.push({ name: '03-interlude', path: 'chapters/03-interlude', isDirectory: true });
      return { label: 'Chapter inserted', renamed: {}, focus: '03-interlude', warnings: [], canUndo: true, canRedo: false };
    });
    await screen.findByText('Opening prose.');

    fireEvent.click(screen.getByRole('button', { name: 'Actions for The Burger' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Insert chapter after' }));
    const input = screen.getByRole('textbox', { name: 'Chapter title' });
    fireEvent.change(input, { target: { value: 'Interlude' } });
    fireEvent.keyDown(input, { key: 'Enter' });

    expect(await screen.findByText('No draft yet for Interlude.')).toBeInTheDocument();
  });
});

describe('ManuscriptView and Explorer moves', () => {
  it('saves unsaved editor work on request, follows a rename, and closes on archive', async () => {
    const { bridge } = renderView();
    await screen.findByText('Opening prose.');
    fireEvent.click(screen.getByRole('button', { name: 'RAW' }));
    await waitFor(() => expect(screen.getByPlaceholderText('Start writing...')).toHaveValue('Opening prose.'));
    fireEvent.change(screen.getByPlaceholderText('Start writing...'), { target: { value: 'Unsaved words.' } });

    expect(useOpenEditorStore.getState().editorFor('book-a', 'chapters/01-opening/draft.md')?.owner).toBe('manuscript');
    await act(() => useOpenEditorStore.getState().saveIfAffected('book-a', 'chapters/01-opening'));
    expect(bridge.files.write).toHaveBeenCalledWith('book-a', 'chapters/01-opening/draft.md', 'Unsaved words.');

    bridge.files.read.mockImplementation(async (_slug: string, path: string) => `content of ${path}`);
    act(() => useOpenEditorStore.getState().notifyMoved('book-a', 'chapters/01-opening/draft.md', 'chapters/01-opening/draft-moved.md'));
    await waitFor(() => expect(screen.getByPlaceholderText('Start writing...')).toHaveValue('content of chapters/01-opening/draft-moved.md'));

    act(() => useOpenEditorStore.getState().notifyMoved('book-a', 'chapters/01-opening/draft-moved.md', null));
    await waitFor(() => expect(screen.queryByPlaceholderText('Start writing...')).toBeNull());
    // Saved once (on request) — never again to a path that moved away.
    expect(bridge.files.write).toHaveBeenCalledTimes(1);
  });
});

describe('Windows-style paths from the Explorer', () => {
  it('opens a backslash file path under its forward-slash name', async () => {
    const { bridge } = renderView({ currentView: 'manuscript', payload: { filePath: 'chapters\\02-the-burger\\draft.md', manuscriptMode: 'raw' } });
    await waitFor(() => expect(screen.getByPlaceholderText('Start writing...')).toHaveValue('Burger prose.'));
    expect(bridge.files.read).toHaveBeenCalledWith('book-a', 'chapters/02-the-burger/draft.md');
    expect(useOpenEditorStore.getState().editorFor('book-a', 'chapters/02-the-burger/draft.md')?.owner).toBe('manuscript');
  });
});

