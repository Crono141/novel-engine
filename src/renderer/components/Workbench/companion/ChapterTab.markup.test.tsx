import { describe, it, expect, vi } from 'vitest';
import { act, screen, fireEvent, waitFor, within } from '@testing-library/react';
import type { MarkupComment } from '@domain/markup';
import { ChapterTab } from './ChapterTab';
import { useBookStore } from '../../../stores/bookStore';
import { useDashboardStore } from '../../../stores/dashboardStore';
import { useFileChangeStore } from '../../../stores/fileChangeStore';
import { useViewStore } from '../../../stores/viewStore';
import { useOpenEditorStore } from '../../../stores/openEditorStore';
import { useChapterSelectionStore } from '../../../stores/chapterSelectionStore';
import { useMarkupStore } from '../../../stores/markupStore';
import { useWorkspaceStore } from '../../../stores/workspaceStore';
import { renderApp } from '../../../../test/renderWithState';
import { resetStoresBeforeEach } from '../../../../test/resetStores';

resetStoresBeforeEach(useBookStore, useDashboardStore, useFileChangeStore, useViewStore, useOpenEditorStore, useChapterSelectionStore, useMarkupStore, useWorkspaceStore);

const DRAFT = 'He said no.\n\nShe said no. Then the door opened.';

function renderTab(saved: MarkupComment[] = []) {
  const save = vi.fn(async () => undefined);
  renderApp(<ChapterTab />, {
    stores: [
      [useBookStore, { activeSlug: 'book-a', chapters: [{ slug: '01-opening', wordCount: 10 }] }],
      [useViewStore, { currentView: 'workspace' }],
    ],
    bridge: {
      files: { read: vi.fn(async () => DRAFT) },
      markup: { load: vi.fn(async () => ({ comments: saved })), save },
    },
  });
  return { save };
}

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

describe('Markup in the Workspace chapter pane', () => {
  it('shows the same saved comments as the Manuscript', async () => {
    renderTab([{ id: 'a', note: 'Door note', quote: 'Then the door', before: '', after: '', createdAt: '' }]);
    await screen.findByText('He said no.');
    fireEvent.click(await screen.findByRole('button', { name: 'Markup · 1' }));
    const panel = screen.getByRole('complementary', { name: 'Markup' });
    expect(within(panel).getByText('Door note')).toBeInTheDocument();
  });

  it('a comment on a selected passage is saved, and the passage is not also held for the next chat message', async () => {
    const { save } = renderTab();
    await screen.findByText('He said no.');
    fireEvent.click(screen.getByRole('button', { name: /^Markup/ }));
    const panel = screen.getByRole('complementary', { name: 'Markup' });
    selectInSecondParagraph(4, 12);
    expect(useChapterSelectionStore.getState().held).not.toBeNull();

    fireEvent.click(within(panel).getByRole('button', { name: /Comment/ }));
    fireEvent.change(within(panel).getByRole('textbox', { name: 'Comment' }), { target: { value: 'Louder.' } });
    fireEvent.click(within(panel).getByRole('button', { name: 'Add comment' }));

    await waitFor(() => expect(save).toHaveBeenCalled());
    expect(save).toHaveBeenLastCalledWith('book-a', '01-opening', {
      comments: [expect.objectContaining({ note: 'Louder.', quote: 'said no.', before: 'He said no. She ' })],
    });
    expect(useChapterSelectionStore.getState().held).toBeNull();
  });

  it('Send to chat puts the markup on the chat beside, without leaving the Workspace', async () => {
    renderTab([{ id: 'a', note: 'Note', quote: '', before: '', after: '', createdAt: '' }]);
    await screen.findByText('He said no.');
    fireEvent.click(await screen.findByRole('button', { name: 'Markup · 1' }));
    fireEvent.click(screen.getByRole('button', { name: /Send to chat/ }));
    expect(useMarkupStore.getState().pendingSend).toEqual({ bookSlug: 'book-a', chapterSlug: '01-opening', chapterTitle: 'Ch 1 — Opening' });
    expect(useViewStore.getState().currentView).toBe('workspace');
  });

  it('no markup in RAW (the Markdown source has no passages to highlight)', async () => {
    renderTab();
    await screen.findByText('He said no.');
    expect(screen.getByRole('button', { name: /^Markup/ })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'RAW' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: /^Markup/ })).not.toBeInTheDocument());
  });
});
