import { describe, expect, it, vi } from 'vitest';
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import type { KeptText } from '@domain/types';
import { UnsavedTextBanner } from './UnsavedTextBanner';
import { useUnsavedTextStore } from '../../stores/unsavedTextStore';
import { useFileChangeStore } from '../../stores/fileChangeStore';
import { installNovelEngineMock } from '../../../test/novelEngineMock';
import { renderApp } from '../../../test/renderWithState';
import { resetStoresBeforeEach } from '../../../test/resetStores';

resetStoresBeforeEach(useUnsavedTextStore, useFileChangeStore);

function kept(overrides: Partial<KeptText> = {}): KeptText {
  return {
    id: 'k1',
    bookSlug: 'book',
    path: 'chapters/02-a/draft.md',
    text: 'Kept words.',
    keptAt: '2026-01-01T00:00:00Z',
    recoveryFile: '/data/unsaved-text/book/k1.md',
    ...overrides,
  };
}

describe('UnsavedTextBanner', () => {
  it('loads kept text from disk (so it survives restarts) and says where it is', async () => {
    const { bridge } = renderApp(<UnsavedTextBanner bookSlug="book" />, {
      bridge: { unsaved: { list: vi.fn(async () => [kept(), kept({ id: 'k2', bookSlug: 'other' })]) } },
    });
    expect(await screen.findByText('/data/unsaved-text/book/k1.md')).toBeInTheDocument();
    expect(screen.getByText('Unsaved text kept safe.')).toBeInTheDocument();
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Show in file manager' }));
    expect(bridge.unsaved.showInFolder).toHaveBeenCalledWith('k1');
  });

  it('Save again saves when it is safe', async () => {
    const { bridge } = renderApp(<UnsavedTextBanner bookSlug="book" />, {
      bridge: {
        unsaved: {
          list: vi.fn(async () => [kept()]),
          saveAgain: vi.fn(async () => ({ saved: true as const, path: 'chapters/02-a/draft.md' })),
        },
      },
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Save again' }));
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    expect(bridge.unsaved.saveAgain).toHaveBeenCalledWith('k1');
    expect(useFileChangeStore.getState().revision).toBe(1);
  });

  it('when the original changed, explains why and offers Save as a copy', async () => {
    const { bridge } = renderApp(<UnsavedTextBanner bookSlug="book" />, {
      bridge: {
        unsaved: {
          list: vi.fn(async () => [kept()]),
          saveAgain: vi.fn(async () => ({ saved: false as const, reason: 'The file has changed since you were editing it.', canSaveCopy: true })),
          saveAsCopy: vi.fn(async () => 'chapters/02-a/draft-unsaved-x.md'),
        },
      },
    });
    expect(screen.queryByRole('button', { name: 'Save as a copy' })).toBeNull();
    fireEvent.click(await screen.findByRole('button', { name: 'Save again' }));
    expect(await screen.findByText('The file has changed since you were editing it.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Save as a copy' }));
    expect(await screen.findByText('chapters/02-a/draft-unsaved-x.md')).toBeInTheDocument();
    expect(bridge.unsaved.saveAsCopy).toHaveBeenCalledWith('k1');
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('copies the text and discards it (deleting the recovery file)', async () => {
    const writeText = vi.fn(async () => undefined);
    Object.assign(navigator, { clipboard: { writeText } });
    const { bridge } = renderApp(<UnsavedTextBanner bookSlug="book" />, {
      bridge: { unsaved: { list: vi.fn(async () => [kept()]) } },
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Copy text' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('Kept words.'));
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    expect(bridge.unsaved.discard).toHaveBeenCalledWith('k1');
  });

  it('reports failures in plain words', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    Object.assign(navigator, { clipboard: { writeText: vi.fn(async () => { throw new Error('denied'); }) } });
    renderApp(<UnsavedTextBanner bookSlug="book" />, {
      bridge: {
        unsaved: {
          list: vi.fn(async () => [kept()]),
          saveAgain: vi.fn(async () => { throw new Error("Error invoking remote method 'unsaved:saveAgain': Error: disk full"); }),
          showInFolder: vi.fn(async () => { throw new Error('no file manager'); }),
        },
      },
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Copy text' }));
    expect(await screen.findByText(/Couldn't copy/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Save again' }));
    expect(await screen.findByText('disk full')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Show in file manager' }));
    expect(await screen.findByText('no file manager')).toBeInTheDocument();
  });

  it('if even the recovery file couldn\'t be written, says so and only offers Copy/Discard', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const bridge = installNovelEngineMock({ unsaved: { keep: vi.fn(async () => { throw new Error('EACCES'); }) } });
    await act(() => useUnsavedTextStore.getState().keep('book', 'source/a.md', 'Only in memory.', ''));
    renderApp(<UnsavedTextBanner bookSlug="book" />, { bridge: { unsaved: bridge.unsaved } });
    expect(await screen.findByText('Unsaved text — copy it now.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Save again' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    expect(bridge.unsaved.discard).not.toHaveBeenCalled();
  });
});
