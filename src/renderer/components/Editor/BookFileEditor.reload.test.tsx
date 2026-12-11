import { describe, it, expect, vi } from 'vitest';
import { act, screen, fireEvent, waitFor } from '@testing-library/react';
import { BookFileEditor } from './BookFileEditor';
import { useFileChangeStore } from '../../stores/fileChangeStore';
import { useOpenEditorStore } from '../../stores/openEditorStore';
import { renderApp } from '../../../test/renderWithState';
import { resetStoresBeforeEach } from '../../../test/resetStores';

// jsdom has no layout, so the place itself can't be measured here: check that
// the editor captures it before a reload and restores it afterwards.
const PLACE = { block: 7, blocks: 20, fraction: 0.4 };
const anchors = vi.hoisted(() => ({
  capture: vi.fn(),
  restore: vi.fn(),
}));
vi.mock('../../util/scrollAnchor', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../util/scrollAnchor')>()),
  captureScrollAnchor: anchors.capture,
  restoreScrollAnchor: anchors.restore,
}));

resetStoresBeforeEach(useFileChangeStore, useOpenEditorStore);

const PATH = 'chapters/02-the-burger/draft.md';

function open(mode: 'editor' | 'raw') {
  const disk: Record<string, string> = { [PATH]: 'Burger prose.' };
  const files = {
    read: vi.fn(async (_slug: string, path: string) => {
      if (!(path in disk)) throw new Error('ENOENT');
      return disk[path];
    }),
    write: vi.fn(async (_slug: string, path: string, content: string) => {
      disk[path] = content;
    }),
    exists: vi.fn(async () => true),
  };
  renderApp(
    <BookFileEditor
      surface="workspace"
      bookSlug="book-a"
      filePath={PATH}
      mode={mode}
      chapterTitle="Ch 2"
      onPathChange={() => undefined}
      onClose={() => undefined}
    />,
    { bridge: { files } },
  );
  return { disk, files };
}

describe('BookFileEditor keeps your place when the file is reloaded', () => {
  it('an agent writing the open chapter (RAW) reloads it at the same place, not the top', async () => {
    anchors.capture.mockReturnValue(PLACE);
    const { disk } = open('raw');
    const box = await screen.findByPlaceholderText('Start writing...');
    await waitFor(() => expect(box).toHaveValue('Burger prose.'));

    disk[PATH] = 'Verity revised it.';
    act(() => useFileChangeStore.getState().notifyChange());

    await waitFor(() => expect(screen.getByPlaceholderText('Start writing...')).toHaveValue('Verity revised it.'));
    expect(anchors.capture).toHaveBeenCalledTimes(1);
    expect(anchors.restore).toHaveBeenCalledWith(expect.any(Function), PLACE);
    // Restores within this editor's own pane.
    const getView = anchors.restore.mock.calls[0][0] as () => HTMLElement | null;
    expect(getView()?.hasAttribute('data-editor-pane')).toBe(true);
  });

  it('in the Editor too', async () => {
    anchors.capture.mockReturnValue(PLACE);
    const { disk } = open('editor');
    const surface = await screen.findByLabelText('Chapter editor');
    await waitFor(() => expect(surface).toHaveTextContent('Burger prose.'));

    disk[PATH] = 'Verity revised it.';
    act(() => useFileChangeStore.getState().notifyChange());

    await waitFor(() => expect(screen.getByLabelText('Chapter editor')).toHaveTextContent('Verity revised it.'));
    expect(anchors.restore).toHaveBeenCalledWith(expect.any(Function), PLACE);
  });

  it('Reload, after an outside change met unsaved work, keeps the place as well', async () => {
    anchors.capture.mockReturnValue(PLACE);
    const { disk } = open('raw');
    const box = await screen.findByPlaceholderText('Start writing...');
    await waitFor(() => expect(box).toHaveValue('Burger prose.'));
    fireEvent.change(box, { target: { value: 'My own words.' } });

    disk[PATH] = 'Verity revised it.';
    act(() => useFileChangeStore.getState().notifyChange());
    fireEvent.click(await screen.findByRole('button', { name: 'Reload' }));

    await waitFor(() => expect(screen.getByPlaceholderText('Start writing...')).toHaveValue('Verity revised it.'));
    expect(anchors.restore).toHaveBeenCalledWith(expect.any(Function), PLACE);
  });
});
