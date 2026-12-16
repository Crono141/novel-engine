import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import type { BookMeta } from '@domain/types';
import { AutoDraftSetup } from './AutoDraftSetup';
import { useAutoDraftStore } from '../../stores/autoDraftStore';
import { renderApp } from '../../../test/renderWithState';
import { resetStoresBeforeEach } from '../../../test/resetStores';

resetStoresBeforeEach(useAutoDraftStore);

const OUTLINE = [
  '## Chapter One: A', '## Chapter Two: B', '## Chapter Three: C',
  '## Chapters 4–5: Middle',
  '### Chapter Four: The Return', 'Length target: 7,000–8,000 words',
  '### Chapter Five: The Bridge',
].join('\n');

const bookMeta = (extra: Partial<BookMeta> = {}): BookMeta => ({ slug: 'b', title: 'B', author: '', status: 'first-draft', created: '', coverImage: '', ...extra });

const bridge = (meta: Partial<BookMeta> = {}) => ({
  books: {
    getMeta: vi.fn(async () => bookMeta(meta)),
    wordCount: vi.fn(async () => [
      { slug: '00-0-copyright', wordCount: 106 },
      { slug: '01-a', wordCount: 3128 },
      { slug: '02-b', wordCount: 5381 },
      { slug: '03-c', wordCount: 4565 },
    ]),
    updateMeta: vi.fn(async () => bookMeta()),
  },
  files: { read: vi.fn(async () => OUTLINE) },
});

afterEach(() => vi.restoreAllMocks());

describe('AutoDraftSetup', () => {
  it('shows nothing until Start Auto Draft opens it', () => {
    renderApp(<AutoDraftSetup />, { bridge: bridge() });
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('lists the chapters left in the outline, suggests a range from the drafted ones, saves it and starts', async () => {
    const start = vi.fn(async () => undefined);
    const { bridge: mock } = renderApp(<AutoDraftSetup />, {
      bridge: bridge(),
      stores: [[useAutoDraftStore, { setupFor: 'b', start }]],
    });

    expect(await screen.findByText('Chapter Four: The Return')).toBeInTheDocument();
    expect(screen.getByText('Chapter Five: The Bridge')).toBeInTheDocument();
    expect(screen.getByText(/· 7,000–8,000 words/)).toBeInTheDocument();
    expect(screen.queryByText('Chapter One: A')).toBeNull();
    expect(screen.getByText(/Your chapters so far: 3,128 – 5,381 \(avg 4,358\)/)).toBeInTheDocument();
    expect(screen.getByLabelText('Fewest words per chapter')).toHaveValue('3000');
    expect(screen.getByLabelText('Most words per chapter')).toHaveValue('5500');

    fireEvent.change(screen.getByLabelText('Most words per chapter'), { target: { value: '6,000' } });
    fireEvent.click(screen.getByRole('button', { name: 'Start' }));

    await waitFor(() => expect(start).toHaveBeenCalledWith('b', { length: { min: 3000, max: 6000 }, newChat: true, autoFix: false }));
    expect(mock.books.updateMeta).toHaveBeenCalledWith('b', { chapterLength: { min: 3000, max: 6000 } });
    expect(useAutoDraftStore.getState().setupFor).toBeNull();
  });

  it("uses the book's saved range, and won't start on a range that doesn't make sense", async () => {
    const start = vi.fn(async () => undefined);
    renderApp(<AutoDraftSetup />, {
      bridge: bridge({ chapterLength: { min: 4000, max: 7000 } }),
      stores: [[useAutoDraftStore, { setupFor: 'b', start }]],
    });
    await waitFor(() => expect(screen.getByLabelText('Fewest words per chapter')).toHaveValue('4000'));
    fireEvent.change(screen.getByLabelText('Fewest words per chapter'), { target: { value: '8000' } });
    expect(screen.getByRole('button', { name: 'Start' })).toBeDisabled();
    fireEvent.click(screen.getByLabelText('Start in a new chat'));
    fireEvent.change(screen.getByLabelText('Fewest words per chapter'), { target: { value: '4000' } });
    fireEvent.click(screen.getByRole('button', { name: 'Start' }));
    await waitFor(() => expect(start).toHaveBeenCalledWith('b', { length: { min: 4000, max: 7000 }, newChat: false, autoFix: false }));
  });

  it('can write just the next chapter', async () => {
    const start = vi.fn(async () => undefined);
    renderApp(<AutoDraftSetup />, { bridge: bridge(), stores: [[useAutoDraftStore, { setupFor: 'b', start }]] });
    await screen.findByText('Chapter Four: The Return');
    expect(screen.getByRole('option', { name: 'All 2 remaining' })).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Chapters to write'), { target: { value: '1' } });
    expect(screen.getByText(/Writes the next chapter of 2 without a draft, then stops/)).toBeInTheDocument();
    expect(screen.queryByText('Chapter Five: The Bridge')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Start' }));
    await waitFor(() => expect(start).toHaveBeenCalledWith('b', { length: { min: 3000, max: 5500 }, newChat: true, autoFix: false, chapters: 1 }));
  });

  it('fixes style-check findings automatically only when asked', async () => {
    const start = vi.fn(async () => undefined);
    renderApp(<AutoDraftSetup />, { bridge: bridge(), stores: [[useAutoDraftStore, { setupFor: 'b', start }]] });
    await screen.findByText('Chapter Four: The Return');
    const box = screen.getByLabelText(/Fix style-check findings automatically/);
    expect(box).not.toBeChecked();
    expect(screen.getByText(/posted in the chat for you to review; nothing is changed/)).toBeInTheDocument();
    fireEvent.click(box);
    fireEvent.click(screen.getByRole('button', { name: 'Start' }));
    await waitFor(() => expect(start).toHaveBeenCalledWith('b', expect.objectContaining({ autoFix: true })));
  });
});

