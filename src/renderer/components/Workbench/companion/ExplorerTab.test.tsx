import { describe, it, expect, vi } from 'vitest';
import { screen, fireEvent, waitFor } from '@testing-library/react';
import type { FileEntry } from '@domain/types';
import { ExplorerTab } from './ExplorerTab';
import { useBookStore } from '../../../stores/bookStore';
import { useFileChangeStore } from '../../../stores/fileChangeStore';
import { useViewStore } from '../../../stores/viewStore';
import { useOpenEditorStore } from '../../../stores/openEditorStore';
import { renderApp } from '../../../../test/renderWithState';
import { resetStoresBeforeEach } from '../../../../test/resetStores';

resetStoresBeforeEach(useBookStore, useFileChangeStore, useViewStore, useOpenEditorStore);

const TREE: FileEntry[] = [
  {
    name: 'source',
    path: 'source',
    isDirectory: true,
    children: [{ name: 'pitch.md', path: 'source/pitch.md', isDirectory: false }],
  },
  {
    name: 'chapters',
    path: 'chapters',
    isDirectory: true,
    children: [
      {
        name: '02-the-burger',
        path: 'chapters/02-the-burger',
        isDirectory: true,
        children: [
          {
            name: 'draft.md',
            path: 'chapters/02-the-burger/draft.md',
            isDirectory: false,
          },
        ],
      },
    ],
  },
  { name: 'about.json', path: 'about.json', isDirectory: false },
];

function fakeDisk(initial: Record<string, string>) {
  const disk = { ...initial };
  return {
    disk,
    listDir: vi.fn(async () => TREE),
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

function renderExplorer(initial: Record<string, string> = {}) {
  const files = fakeDisk(initial);
  renderApp(<ExplorerTab />, {
    stores: [[useBookStore, { activeSlug: 'book-a' }]],
    bridge: { files },
  });
  return files;
}

async function openPitch(initial: Record<string, string>) {
  const files = renderExplorer(initial);
  fireEvent.click(await screen.findByText('source'));
  fireEvent.click(await screen.findByText('pitch'));
  return files;
}

describe('ExplorerTab', () => {
  it('renders the root listing with a Book breadcrumb', async () => {
    renderExplorer();

    expect(screen.getByRole('button', { name: 'Book' })).toBeInTheDocument();
    expect(await screen.findByText('source')).toBeInTheDocument();
    expect(screen.getByText('about.json')).toBeInTheDocument();
  });

  it('navigates into a directory and updates the breadcrumb', async () => {
    renderExplorer();

    fireEvent.click(await screen.findByText('source'));

    // Breadcrumb now has the segment; the listing shows the child file
    expect(await screen.findByText('pitch')).toBeInTheDocument();
    const crumbs = screen.getAllByText('source');
    expect(crumbs.length).toBeGreaterThan(0);
  });

  it('opens a Markdown file in the Reader, with Reader / Editor / RAW and History', async () => {
    await openPitch({ 'source/pitch.md': 'A **great** pitch.' });

    expect(await screen.findByText(/great/)).toBeInTheDocument();
    expect(screen.getByTitle('Version history')).toBeInTheDocument();
    for (const name of ['Reader', 'Editor', 'RAW']) expect(screen.getByRole('button', { name })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Reader' })).toHaveAttribute('aria-pressed', 'true');

    // Back returns to the browser at the same directory (source/)
    fireEvent.click(screen.getByRole('button', { name: 'Files' }));
    expect(await screen.findByText('pitch')).toBeInTheDocument();
  });

  it('edits and saves a document in RAW, right in the Explorer', async () => {
    const files = await openPitch({ 'source/pitch.md': 'A pitch.' });
    await screen.findByText('A pitch.');

    fireEvent.click(screen.getByRole('button', { name: 'RAW' }));
    const box = await screen.findByPlaceholderText('Start writing...');
    await waitFor(() => expect(box).toHaveValue('A pitch.'));
    fireEvent.change(box, { target: { value: 'A better pitch.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(files.write).toHaveBeenCalledWith('book-a', 'source/pitch.md', 'A better pitch.'));
    expect(useOpenEditorStore.getState().editorFor('book-a', 'source/pitch.md')?.owner).toBe('explorer');
    expect(useViewStore.getState().currentView).not.toBe('manuscript');
  });

  it('Ctrl+F finds in the document; in the Editor, replace changes the text', async () => {
    await openPitch({ 'source/pitch.md': 'The cat sat.\n\nA cat ran.' });
    const first = await screen.findByText('The cat sat.');
    fireEvent.pointerDown(first);
    fireEvent.keyDown(window, { key: 'f', ctrlKey: true });
    const box = await screen.findByLabelText('Find');
    fireEvent.change(box, { target: { value: 'cat' } });
    await waitFor(() => expect(screen.getByText('1 of 2')).toBeInTheDocument());

    fireEvent.click(screen.getByRole('button', { name: 'Editor' }));
    const surface = await screen.findByLabelText('Chapter editor');
    await waitFor(() => expect(screen.getByText('1 of 2')).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: 'Show replace' }));
    fireEvent.change(screen.getByLabelText('Replace with'), { target: { value: 'dog' } });
    fireEvent.click(screen.getByRole('button', { name: 'Replace all' }));
    await waitFor(() => expect(surface).toHaveTextContent('The dog sat.A dog ran.'));
  });

  it('a JSON file gets Reader and RAW (no rich Editor), and its Reader is searchable', async () => {
    renderExplorer({ 'about.json': '{"title":"Menu Test"}' });
    fireEvent.click(await screen.findByText('about.json'));

    const shown = await screen.findByText(/"title": "Menu Test"/);
    expect(screen.getByRole('button', { name: 'RAW' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Editor' })).toBeNull();

    fireEvent.pointerDown(shown);
    fireEvent.keyDown(window, { key: 'f', ctrlKey: true });
    fireEvent.change(await screen.findByLabelText('Find'), { target: { value: 'Menu' } });
    await waitFor(() => expect(screen.getByText('1 of 1')).toBeInTheDocument());
  });
});
