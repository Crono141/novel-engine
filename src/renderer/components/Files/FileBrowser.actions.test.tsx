import { describe, it, expect, vi } from 'vitest';
import { screen, fireEvent, waitFor, within } from '@testing-library/react';
import type { ArchivedItem, FileEntry } from '@domain/types';
import { FileBrowser } from './FileBrowser';
import { useBookStore } from '../../stores/bookStore';
import { useCliActivityStore } from '../../stores/cliActivityStore';
import { useFileChangeStore } from '../../stores/fileChangeStore';
import { useOpenEditorStore } from '../../stores/openEditorStore';
import { renderApp } from '../../../test/renderWithState';
import { resetStoresBeforeEach } from '../../../test/resetStores';

resetStoresBeforeEach(useBookStore, useFileChangeStore, useCliActivityStore, useOpenEditorStore);

const TREE: FileEntry[] = [
  {
    name: 'source',
    path: 'source',
    isDirectory: true,
    children: [
      { name: 'pitch.md', path: 'source/pitch.md', isDirectory: false },
      { name: 'ideas.md', path: 'source/ideas.md', isDirectory: false },
    ],
  },
  {
    name: 'chapters',
    path: 'chapters',
    isDirectory: true,
    children: [{ name: '02-one', path: 'chapters/02-one', isDirectory: true, children: [] }],
  },
  { name: 'research', path: 'research', isDirectory: true, children: [] },
];

function at(path: string): FileEntry[] {
  if (!path) return TREE;
  return TREE.find((e) => e.path === path)?.children ?? [];
}

function renderBrowser(
  currentPath: string,
  opts: { archive?: ArchivedItem[]; busy?: boolean; onNavigate?: (p: string) => void } = {},
) {
  const busyCall = {
    'call-1': { isActive: true, callMeta: { bookSlug: 'book-a' } },
  };
  return renderApp(<FileBrowser currentPath={currentPath} onNavigate={opts.onNavigate ?? vi.fn()} onFileSelect={vi.fn()} />, {
    stores: [
      [useBookStore, { activeSlug: 'book-a' }],
      ...(opts.busy ? ([[useCliActivityStore, { calls: busyCall }]] as const) : []),
    ],
    bridge: {
      files: {
        listDir: vi.fn(async (_slug: string, p?: string) => (p ? at(p) : TREE)),
        read: vi.fn(async () => 'text'),
        listArchive: vi.fn(async () => opts.archive ?? []),
        archive: vi.fn(async (_s: string, p: string) => `_archive/${p}`),
      },
    },
  });
}

const openMenuFor = async (name: string) => {
  fireEvent.click(await screen.findByRole('button', { name: `Actions for ${name}` }));
  return screen.getByRole('menu', { name: `Actions for ${name}` });
};

const labels = (menu: HTMLElement) =>
  within(menu)
    .getAllByRole('menuitem')
    .map((b) => b.firstElementChild?.nextElementSibling?.firstElementChild?.textContent);

describe('FileBrowser ⋯ menu', () => {
  it('replaces the old open/delete icons with one menu for ordinary files', async () => {
    renderBrowser('source');
    expect(screen.queryByTitle(/Delete/)).toBeNull();
    const menu = await openMenuFor('ideas.md');
    expect(labels(menu)).toEqual([
      'Open with default app',
      'Rename',
      'Duplicate',
      'Move to…',
      'Show in file manager',
      'Copy path',
      'Archive',
    ]);
  });

  it('agent files can be duplicated, shown, copied or archived — not renamed or moved', async () => {
    renderBrowser('source');
    const menu = await openMenuFor('pitch.md');
    expect(labels(menu)).toEqual(['Open with default app', 'Duplicate', 'Show in file manager', 'Copy path', 'Archive']);
  });

  it('chapter folders only get Show in file manager and Copy path', async () => {
    renderBrowser('chapters');
    const menu = await openMenuFor('02-one');
    expect(labels(menu)).toEqual(['Show in file manager', 'Copy path']);
  });

  it('choosing a menu item does not also open the card underneath', async () => {
    const onFileSelect = vi.fn();
    renderApp(<FileBrowser currentPath="source" onNavigate={vi.fn()} onFileSelect={onFileSelect} />, {
      stores: [[useBookStore, { activeSlug: 'book-a' }]],
      bridge: { files: { listDir: vi.fn(async (_s: string, p?: string) => (p ? at(p) : TREE)) } },
    });
    const menu = await openMenuFor('ideas.md');
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Rename' }));
    expect(onFileSelect).not.toHaveBeenCalled();
    expect(screen.getByRole('textbox', { name: 'New name for ideas.md' })).toHaveFocus();
  });

  it('right-click and Shift+F10 open the same menu', async () => {
    renderBrowser('source');
    const card = await screen.findByRole('button', { name: 'ideas.md' });
    fireEvent.contextMenu(card);
    expect(screen.getByRole('menu', { name: 'Actions for ideas.md' })).toBeInTheDocument();
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBeNull();
    fireEvent.keyDown(card, { key: 'F10', shiftKey: true });
    expect(screen.getByRole('menu', { name: 'Actions for ideas.md' })).toBeInTheDocument();
  });

  it('Enter on a focused card opens it', async () => {
    const onNavigate = vi.fn();
    renderBrowser('', { onNavigate });
    fireEvent.keyDown(await screen.findByRole('button', { name: 'research' }), { key: 'Enter' });
    expect(onNavigate).toHaveBeenCalledWith('research');
  });

  it('saves a file open in the editor before renaming or archiving it, then tells the editor where it went', async () => {
    const order: string[] = [];
    const { bridge } = renderBrowser('source');
    bridge.files.rename.mockImplementation(async () => {
      order.push('rename');
      return 'source/brainstorm.md';
    });
    useOpenEditorStore.getState().register({
      owner: 'manuscript',
      bookSlug: 'book-a',
      path: 'source/ideas.md',
      save: async () => {
        order.push('save');
      },
      isDirty: () => true,
      keepUnsaved: () => undefined,
      release: async () => undefined,
    });
    fireEvent.click(within(await openMenuFor('ideas.md')).getByRole('menuitem', { name: 'Rename' }));
    const box = screen.getByRole('textbox', { name: 'New name for ideas.md' });
    fireEvent.change(box, { target: { value: 'brainstorm.md' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    await waitFor(() => expect(order).toEqual(['save', 'rename']));
    expect(useOpenEditorStore.getState().moves.at(-1)?.moves).toEqual([{ from: 'source/ideas.md', to: 'source/brainstorm.md' }]);

    fireEvent.click(within(await openMenuFor('ideas.md')).getByRole('menuitem', { name: 'Archive' }));
    await waitFor(() => expect(useOpenEditorStore.getState().moves.at(-1)?.moves).toEqual([{ from: 'source/ideas.md', to: null }]));
    expect(order).toEqual(['save', 'rename', 'save']);
  });

  it('does nothing (and says why) when the open file can\'t be saved first', async () => {
    const { bridge } = renderBrowser('source');
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    useOpenEditorStore.getState().register({
      owner: 'manuscript',
      bookSlug: 'book-a',
      path: 'source/ideas.md',
      save: async () => {
        throw new Error('EIO');
      },
      isDirty: () => true,
      keepUnsaved: () => undefined,
      release: async () => undefined,
    });
    fireEvent.click(within(await openMenuFor('ideas.md')).getByRole('menuitem', { name: 'Archive' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/couldn't be saved first, so nothing was moved/);
    expect(bridge.files.archive).not.toHaveBeenCalled();
  });

  it('renames inline: Enter commits, Escape cancels', async () => {
    const { bridge } = renderBrowser('source');
    let menu = await openMenuFor('ideas.md');
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Rename' }));
    let box = screen.getByRole('textbox', { name: 'New name for ideas.md' });
    fireEvent.keyDown(box, { key: 'Escape' });
    expect(bridge.files.rename).not.toHaveBeenCalled();

    menu = await openMenuFor('ideas.md');
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Rename' }));
    box = screen.getByRole('textbox', { name: 'New name for ideas.md' });
    fireEvent.change(box, { target: { value: 'brainstorm.md' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    await waitFor(() => expect(bridge.files.rename).toHaveBeenCalledWith('book-a', 'source/ideas.md', 'brainstorm.md'));
  });

  it('F2 starts a rename on a focused card', async () => {
    renderBrowser('source');
    fireEvent.keyDown(await screen.findByRole('button', { name: 'ideas.md' }), { key: 'F2' });
    expect(screen.getByRole('textbox', { name: 'New name for ideas.md' })).toBeInTheDocument();
  });

  it('shows rename errors in plain words', async () => {
    const { bridge } = renderBrowser('source');
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    bridge.files.rename.mockRejectedValue(new Error('Type a name.'));
    const menu = await openMenuFor('ideas.md');
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Rename' }));
    const box = screen.getByRole('textbox', { name: 'New name for ideas.md' });
    fireEvent.change(box, { target: { value: 'x' } });
    fireEvent.blur(box);
    expect(await screen.findByRole('alert')).toHaveTextContent('Type a name.');
  });

  it('archives ordinary files straight away, with an Undo that restores', async () => {
    const { bridge } = renderBrowser('source');
    const menu = await openMenuFor('ideas.md');
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Archive' }));
    await waitFor(() => expect(bridge.files.archive).toHaveBeenCalledWith('book-a', 'source/ideas.md'));
    const notice = await screen.findByRole('status');
    expect(notice).toHaveTextContent('Archived “ideas.md”');
    fireEvent.click(within(notice).getByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(bridge.files.restore).toHaveBeenCalledWith('book-a', '_archive/source/ideas.md'));
  });

  it('asks first, with a plain warning, before archiving a file agents rely on', async () => {
    const { bridge } = renderBrowser('source');
    const menu = await openMenuFor('pitch.md');
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Archive' }));
    const dialog = screen.getByRole('dialog', { name: 'Archive “pitch.md”?' });
    expect(dialog).toHaveTextContent(/Agents look for this file by name/);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Archive' }));
    await waitFor(() => expect(bridge.files.archive).toHaveBeenCalledWith('book-a', 'source/pitch.md'));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('moves through the folder picker', async () => {
    const { bridge } = renderBrowser('source');
    const menu = await openMenuFor('ideas.md');
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Move to…' }));
    const dialog = screen.getByRole('dialog', { name: 'Move “ideas.md” to…' });
    const options = await within(dialog).findAllByRole('option');
    // the current folder (source) and chapters/ (and its chapter folders) aren't offered
    expect(options.map((o) => o.textContent)).toEqual(['Book (top level)', 'research']);
    fireEvent.click(within(dialog).getByRole('option', { name: 'research' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Move here' }));
    await waitFor(() => expect(bridge.files.move).toHaveBeenCalledWith('book-a', 'source/ideas.md', 'research'));
    expect(await screen.findByRole('status')).toHaveTextContent('Moved “ideas.md” to research.');
  });

  it('duplicates, copies the path and shows in the file manager', async () => {
    const { bridge } = renderBrowser('source');
    bridge.files.duplicate.mockResolvedValue('source/ideas (copy).md');
    fireEvent.click(within(await openMenuFor('ideas.md')).getByRole('menuitem', { name: 'Duplicate' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Made a copy: ideas (copy).md.');

    fireEvent.click(within(await openMenuFor('ideas.md')).getByRole('menuitem', { name: 'Copy path' }));
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Path copied.'));
    expect(bridge.files.copyPath).toHaveBeenCalledWith('book-a', 'source/ideas.md');

    fireEvent.click(within(await openMenuFor('ideas.md')).getByRole('menuitem', { name: 'Show in file manager' }));
    expect(bridge.files.showInFolder).toHaveBeenCalledWith('book-a', 'source/ideas.md');
  });

  it('opens files with the default app', async () => {
    const { bridge } = renderBrowser('source');
    bridge.books.getAbsolutePath.mockResolvedValue('/abs/source/ideas.md');
    fireEvent.click(within(await openMenuFor('ideas.md')).getByRole('menuitem', { name: 'Open with default app' }));
    await waitFor(() => expect(bridge.shell.openPath).toHaveBeenCalledWith('/abs/source/ideas.md'));
  });

  it('pauses rename, move and archive while an agent is writing to the book', async () => {
    renderBrowser('source', { busy: true });
    const menu = await openMenuFor('ideas.md');
    for (const name of ['Rename', 'Move to…', 'Archive']) {
      expect(within(menu).getByRole('menuitem', { name: new RegExp(`^${name}`) })).toBeDisabled();
    }
    expect(within(menu).getByRole('menuitem', { name: 'Duplicate' })).toBeEnabled();
    expect(within(menu).getAllByText('Paused while an agent is working on this book')).toHaveLength(3);
  });
});

describe('Archive group', () => {
  const ARCHIVED: ArchivedItem[] = [
    { archivedPath: '_archive/source/old.md', originalPath: 'source/old.md', isDirectory: false, archivedAt: '2026-01-02' },
  ];

  it('appears collapsed at the bottom of the book view and offers only Restore and Delete permanently', async () => {
    const { bridge } = renderBrowser('', { archive: ARCHIVED });
    const toggle = await screen.findByRole('button', { name: 'ARCHIVE (1)' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText('old.md')).toBeNull();
    fireEvent.click(toggle);
    expect(screen.getByText('old.md')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Actions for archived old.md' }));
    const menu = screen.getByRole('menu');
    expect(labels(menu)).toEqual(['Restore', 'Delete permanently']);
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Restore' }));
    await waitFor(() => expect(bridge.files.restore).toHaveBeenCalledWith('book-a', '_archive/source/old.md'));
  });

  it('confirms before deleting permanently', async () => {
    const { bridge } = renderBrowser('', { archive: ARCHIVED });
    fireEvent.click(await screen.findByRole('button', { name: 'ARCHIVE (1)' }));
    fireEvent.click(screen.getByRole('button', { name: 'Actions for archived old.md' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Delete permanently' }));
    const dialog = screen.getByRole('dialog', { name: 'Delete permanently?' });
    expect(dialog).toHaveTextContent("This can't be undone.");
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete permanently' }));
    await waitFor(() => expect(bridge.files.deleteArchived).toHaveBeenCalledWith('book-a', '_archive/source/old.md'));
  });

  it('reports restore failures', async () => {
    const { bridge } = renderBrowser('', { archive: ARCHIVED });
    bridge.files.restore.mockRejectedValue(new Error('An agent is working on this book right now.'));
    fireEvent.click(await screen.findByRole('button', { name: 'ARCHIVE (1)' }));
    fireEvent.click(screen.getByRole('button', { name: 'Actions for archived old.md' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Restore' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('An agent is working');
  });

  it('restores archived chapters through the chapter service (free slot + references)', async () => {
    const chapterItem: ArchivedItem = {
      archivedPath: '_archive/chapters/02-the-map', originalPath: 'chapters/02-the-map', isDirectory: true, archivedAt: '2026-01-03',
    };
    const { bridge } = renderBrowser('', { archive: [chapterItem] });
    bridge.chapters.restore.mockResolvedValue({
      label: 'Chapter restored', renamed: {}, focus: '05-the-map', warnings: [], canUndo: true, canRedo: false,
    });
    fireEvent.click(await screen.findByRole('button', { name: 'ARCHIVE (1)' }));
    fireEvent.click(screen.getByRole('button', { name: 'Actions for archived 02-the-map' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Restore' }));
    await waitFor(() => expect(bridge.chapters.restore).toHaveBeenCalledWith('book-a', '_archive/chapters/02-the-map'));
    expect(bridge.files.restore).not.toHaveBeenCalled();
    expect(await screen.findByRole('status')).toHaveTextContent('Restored to chapters/05-the-map.');
  });

  it('is hidden when nothing is archived and inside subfolders', async () => {
    renderBrowser('source', { archive: ARCHIVED });
    await screen.findByRole('button', { name: 'ideas.md' });
    expect(screen.queryByRole('button', { name: /ARCHIVE/ })).toBeNull();
  });
});
