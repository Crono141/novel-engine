import { describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { UnsavedTextBanner } from './UnsavedTextBanner';
import { useUnsavedTextStore } from '../../stores/unsavedTextStore';
import { useFileChangeStore } from '../../stores/fileChangeStore';
import { renderApp } from '../../../test/renderWithState';
import { resetStoresBeforeEach } from '../../../test/resetStores';

resetStoresBeforeEach(useUnsavedTextStore, useFileChangeStore);

describe('UnsavedTextBanner', () => {
  it('shows kept text for this book only, and lets the writer copy, save again or discard it', async () => {
    useUnsavedTextStore.getState().keep('book', 'chapters/02-a/draft.md', 'Kept words.');
    useUnsavedTextStore.getState().keep('other', 'x.md', 'Not shown.');
    useUnsavedTextStore.getState().keep('book', 'chapters/02-a/draft.md', 'Newer kept words.'); // newest wins
    const writeText = vi.fn(async () => undefined);
    Object.assign(navigator, { clipboard: { writeText } });
    const { bridge } = renderApp(<UnsavedTextBanner bookSlug="book" />, {
      bridge: { files: { exists: vi.fn(async () => true) } },
    });

    expect(screen.getAllByRole('alert')).toHaveLength(1);
    expect(screen.getByRole('textbox', { name: 'Unsaved text for chapters/02-a/draft.md' })).toHaveValue('Newer kept words.');

    fireEvent.click(screen.getByRole('button', { name: 'Copy text' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('Newer kept words.'));
    expect(screen.getByText(/Copied/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Save again' }));
    await waitFor(() => expect(bridge.files.write).toHaveBeenCalledWith('book', 'chapters/02-a/draft.md', 'Newer kept words.'));
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    expect(useUnsavedTextStore.getState().items.map((i) => i.bookSlug)).toEqual(['other']);
  });

  it('won\'t save into a chapter folder that moved away, and can be discarded', async () => {
    useUnsavedTextStore.getState().keep('book', 'chapters/02-a/draft.md', 'Kept.');
    const { bridge } = renderApp(<UnsavedTextBanner bookSlug="book" />, {
      bridge: { files: { exists: vi.fn(async () => false) } },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save again' }));
    expect(await screen.findByText(/isn't there any more/)).toBeInTheDocument();
    expect(bridge.files.write).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('reports copy and save failures', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    useUnsavedTextStore.getState().keep('book', 'notes.md', 'Kept.');
    Object.assign(navigator, { clipboard: { writeText: vi.fn(async () => { throw new Error('denied'); }) } });
    renderApp(<UnsavedTextBanner bookSlug="book" />, {
      bridge: { files: { write: vi.fn(async () => { throw new Error('disk full'); }) } },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Copy text' }));
    expect(await screen.findByText(/Couldn't copy/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Save again' }));
    expect(await screen.findByText('disk full')).toBeInTheDocument();
  });
});
