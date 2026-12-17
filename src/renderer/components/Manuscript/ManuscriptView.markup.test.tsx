import { describe, it, expect, beforeAll, afterEach, vi } from 'vitest';
import { screen, fireEvent, act, waitFor, within } from '@testing-library/react';
import type { FileEntry } from '@domain/types';
import type { MarkupComment } from '@domain/markup';
import { ManuscriptView } from './ManuscriptView';
import { useBookStore } from '../../stores/bookStore';
import { useCliActivityStore } from '../../stores/cliActivityStore';
import { useFileChangeStore } from '../../stores/fileChangeStore';
import { useViewStore } from '../../stores/viewStore';
import { useOpenEditorStore } from '../../stores/openEditorStore';
import { useMarkupStore } from '../../stores/markupStore';
import { useChapterSelectionStore } from '../../stores/chapterSelectionStore';
import { renderApp } from '../../../test/renderWithState';
import { resetStoresBeforeEach } from '../../../test/resetStores';

resetStoresBeforeEach(useBookStore, useCliActivityStore, useFileChangeStore, useViewStore, useOpenEditorStore, useMarkupStore, useChapterSelectionStore);

beforeAll(() => {
  if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = () => undefined;
  if (typeof IntersectionObserver === 'undefined') {
    vi.stubGlobal('IntersectionObserver', class {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    });
  }
});

afterEach(() => {
  useCliActivityStore.getState().destroyListener();
});

const CHAPTER_DIRS: FileEntry[] = [{ name: '01-opening', path: 'chapters/01-opening', isDirectory: true }];
const DRAFT = 'He said no.\n\nShe said no. Then the door opened.';

const comment = (over: Partial<MarkupComment>): MarkupComment => ({
  id: 'c', note: 'note', quote: '', before: '', after: '', createdAt: '2026-12-17T00:00:00Z', ...over,
});

function renderView(saved: MarkupComment[] = []) {
  const save = vi.fn(async () => undefined);
  renderApp(<ManuscriptView />, {
    stores: [[useBookStore, { activeSlug: 'book-a' }]],
    bridge: {
      files: {
        listDir: vi.fn(async () => CHAPTER_DIRS),
        exists: vi.fn(async (_s: string, path: string) => path === 'chapters/01-opening/draft.md' || path === 'chapters/01-opening'),
        read: vi.fn(async (_s: string, path: string) => {
          if (path === 'chapters/01-opening/draft.md') return DRAFT;
          throw new Error('ENOENT');
        }),
      },
      books: { wordCount: vi.fn(async () => [{ slug: '01-opening', wordCount: 10 }]) },
      markup: { load: vi.fn(async () => ({ comments: saved })), save },
    },
  });
  return { save };
}

async function openMarkup(): Promise<HTMLElement> {
  await screen.findByText('He said no.');
  fireEvent.click(await screen.findByRole('button', { name: /^Markup/ }));
  return screen.getByRole('complementary', { name: 'Markup' });
}

/** Select characters [from, to) of the chapter's second paragraph, as the writer would. */
function selectInSecondParagraph(from: number, to: number): void {
  const text = document.querySelectorAll('[data-prose-root] p')[1].firstChild as Text;
  const range = document.createRange();
  range.setStart(text, from);
  range.setEnd(text, to);
  const selection = window.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
  act(() => {
    document.dispatchEvent(new Event('selectionchange'));
  });
}

describe('Markup in the Manuscript', () => {
  it('shows saved comments in reading order; one whose words were edited away is kept and marked', async () => {
    renderView([
      comment({ id: 'gone', quote: 'the window', note: 'Gone one' }),
      comment({ id: 'door', quote: 'Then the door', note: 'Door note' }),
      comment({ id: 'whole', note: 'Whole-chapter note' }),
    ]);
    expect(await screen.findByRole('button', { name: 'Markup · 3' })).toBeInTheDocument();
    const panel = await openMarkup();
    const notes = within(panel).getAllByText(/^(Whole-chapter note|Door note|Gone one)$/).map((el) => el.textContent);
    expect(notes).toEqual(['Whole-chapter note', 'Door note', 'Gone one']);
    expect(within(panel).getAllByText('Passage changed')).toHaveLength(1);
  });

  it('a comment on a selected passage keeps its words (and enough around them to tell repeats apart)', async () => {
    const { save } = renderView();
    const panel = await openMarkup();
    selectInSecondParagraph(4, 12); // "said no." — the second one in the chapter
    fireEvent.click(within(panel).getByRole('button', { name: /Comment/ }));
    fireEvent.change(within(panel).getByRole('textbox', { name: 'Comment' }), { target: { value: 'Say it louder.' } });
    fireEvent.click(within(panel).getByRole('button', { name: 'Add comment' }));

    await waitFor(() => expect(save).toHaveBeenCalled());
    expect(save).toHaveBeenLastCalledWith('book-a', '01-opening', {
      comments: [expect.objectContaining({ note: 'Say it louder.', quote: 'said no.', before: 'He said no. She ', after: ' Then the door opened.' })],
    });
    expect(await within(panel).findByText('Say it louder.')).toBeInTheDocument();
  });

  it('a note on the whole chapter, and Clear all only after confirming', async () => {
    const { save } = renderView([comment({ id: 'a', quote: 'Then the door', note: 'Old' })]);
    const panel = await openMarkup();
    fireEvent.click(within(panel).getByRole('button', { name: 'Chapter note' }));
    fireEvent.change(within(panel).getByRole('textbox', { name: 'Comment' }), { target: { value: 'The middle sags.' } });
    fireEvent.keyDown(within(panel).getByRole('textbox', { name: 'Comment' }), { key: 'Enter', ctrlKey: true });
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    expect((save.mock.calls[0] as unknown[])[2]).toEqual({
      comments: [expect.objectContaining({ id: 'a' }), expect.objectContaining({ note: 'The middle sags.', quote: '' })],
    });

    fireEvent.click(within(panel).getByRole('button', { name: 'Clear all…' }));
    expect(save).toHaveBeenCalledTimes(1);
    fireEvent.click(within(panel).getByRole('button', { name: 'Clear all' }));
    await waitFor(() => expect(save).toHaveBeenLastCalledWith('book-a', '01-opening', { comments: [] }));
  });

  it('Send… opens the chapter in the Workspace with the markup waiting to be sent', async () => {
    renderView([comment({ id: 'a', note: 'Note' })]);
    const panel = await openMarkup();
    await within(panel).findByText('Note');
    fireEvent.click(within(panel).getByRole('button', { name: /Send/ }));
    expect(useMarkupStore.getState().pendingSend).toEqual({ bookSlug: 'book-a', chapterSlug: '01-opening', chapterTitle: expect.stringContaining('Ch 1') });
    expect(useChapterSelectionStore.getState().focus).toMatchObject({ bookSlug: 'book-a', slug: '01-opening' });
    expect(useViewStore.getState().currentView).toBe('workspace');
  });
});
