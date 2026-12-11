import { describe, it, expect, vi } from 'vitest';
import { screen, fireEvent, waitFor, within } from '@testing-library/react';
import type { ChatListEntry } from '@domain/chatLibrary';
import { ChatsTab } from './ChatsTab';
import { useBookStore } from '../../../stores/bookStore';
import { useChatStore } from '../../../stores/chatStore';
import { useChatLibraryStore } from '../../../stores/chatLibraryStore';
import { useWorkspaceStore } from '../../../stores/workspaceStore';
import { renderApp } from '../../../../test/renderWithState';
import { resetStoresBeforeEach } from '../../../../test/resetStores';
import { makeConversation } from '../../../../test/novelEngineMock';

resetStoresBeforeEach(useBookStore, useChatStore, useChatLibraryStore, useWorkspaceStore);

function entry(id: string, title: string, updatedAt: string, files: string[], extra: Record<string, unknown> = {}, tagIds: string[] = []): ChatListEntry {
  return {
    conversation: makeConversation({ id, title, updatedAt, bookSlug: 'book-a', agentName: 'Verity', pipelinePhase: 'first-draft', purpose: 'pipeline', ...extra }),
    messageCount: 4,
    files: files.map((path) => ({ path, source: 'write' as const })),
    tagIds,
  };
}

const ENTRIES = [
  entry('c1', 'Dream ending', '2026-12-10 22:00:00', ['chapters/03-saturation/draft.md', 'chapters/02-old-name/draft.md', 'source/story-bible.md'], {}, ['t1']),
  entry('c2', 'Rewrite opening', '2026-12-11 01:00:00', ['chapters/01-infection/draft.md']),
  entry('c3', 'Old idea', '2026-12-09 10:00:00', [], { archived: true }),
  { ...entry('c4', 'Untitled', '2026-12-11 02:00:00', []), messageCount: 0 },
];
const TAGS = [{ id: 't1', bookSlug: 'book-a', name: 'Dreams' }];

function renderTab(bridge: Record<string, unknown> = {}) {
  return renderApp(<ChatsTab />, {
    stores: [
      [useBookStore, { activeSlug: 'book-a', chapters: [{ slug: '01-infection', wordCount: 900 }, { slug: '03-saturation', wordCount: 900 }] }],
      [useChatLibraryStore, { bookSlug: 'book-a', entries: ENTRIES, tags: TAGS }],
    ],
    bridge: {
      chats: {
        list: vi.fn(async () => ENTRIES),
        listTags: vi.fn(async () => TAGS),
        search: vi.fn(async () => ['c2']),
        update: vi.fn(async () => null),
        setTags: vi.fn(async () => undefined),
        createTag: vi.fn(async (bookSlug: string, name: string) => ({ id: 't-new', bookSlug, name })),
        ...bridge,
      },
    },
  });
}

const rows = (): string[] => [...document.querySelectorAll('[data-chat-row]')].map((r) => r.getAttribute('data-chat-row')!);

describe('ChatsTab', () => {
  it('lists the book\'s chats newest first with their chapter, file and own tags; archived hidden', () => {
    renderTab();
    expect(rows()).toEqual(['c2', 'c1']);
    const dream = document.querySelector('[data-chat-row="c1"]') as HTMLElement;
    expect(within(dream).getByText('Ch 3')).toBeInTheDocument();
    expect(within(dream).getByText('Story bible')).toBeInTheDocument();
    expect(within(dream).getByText('#Dreams')).toBeInTheDocument();
    expect(within(dream).getByText(/4 msgs/)).toBeInTheDocument();
    // A chapter folder that no longer exists (renamed long ago) gets no tag; empty chats aren't listed.
    expect(within(dream).queryByText('Ch 2')).toBeNull();
    expect(rows()).not.toContain('c4');
  });

  it('filters by chapter (also by clicking a chat\'s chapter tag), by tag, and shows archived on request', () => {
    renderTab();
    fireEvent.change(screen.getByLabelText('Filter by chapter or file'), { target: { value: 'chapters/01-infection' } });
    expect(rows()).toEqual(['c2']);
    fireEvent.change(screen.getByLabelText('Filter by chapter or file'), { target: { value: '' } });

    fireEvent.click(within(document.querySelector('[data-chat-row="c1"]') as HTMLElement).getByText('Ch 3'));
    expect(rows()).toEqual(['c1']);
    fireEvent.click(screen.getByText('Clear filters'));

    fireEvent.change(screen.getByLabelText('Filter by tag'), { target: { value: 't1' } });
    expect(rows()).toEqual(['c1']);
    fireEvent.click(screen.getByText('Clear filters'));

    fireEvent.click(screen.getByLabelText(/Archived/));
    expect(rows()).toContain('c3');
  });

  it('searches titles and messages through the main process', async () => {
    renderTab();
    fireEvent.change(screen.getByLabelText('Search chats'), { target: { value: 'tabletop' } });
    await waitFor(() => expect(rows()).toEqual(['c2']));
    expect(window.novelEngine.chats.search).toHaveBeenCalledWith('book-a', 'tabletop');
  });

  it('renames, pins and archives from the ⋯ menu; Delete only for archived chats, after confirming', async () => {
    const update = vi.fn(async () => null);
    const del = vi.fn(async () => undefined);
    renderTab({ update, delete: del });

    fireEvent.click(screen.getByLabelText('Actions for Dream ending'));
    expect(screen.queryByRole('menuitem', { name: 'Delete…' })).toBeNull();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Rename' }));
    const input = screen.getByLabelText('Chat name');
    fireEvent.change(input, { target: { value: 'Dream sequence ending' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(update).toHaveBeenCalledWith('c1', { title: 'Dream sequence ending' }));

    fireEvent.click(screen.getByLabelText('Actions for Dream ending'));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Pin to top' }));
    await waitFor(() => expect(update).toHaveBeenCalledWith('c1', { pinned: true }));

    fireEvent.click(screen.getByLabelText(/Archived/));
    fireEvent.click(screen.getByLabelText('Actions for Old idea'));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Delete…' }));
    expect(screen.getByText(/can’t be undone/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(del).toHaveBeenCalledWith('c3'));
  });

  it('tags a chat with existing tags and new ones (added to the book\'s list)', async () => {
    const setTags = vi.fn(async () => undefined);
    renderTab({ setTags });
    fireEvent.click(screen.getByLabelText('Actions for Rewrite opening'));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Tags…' }));
    const picker = document.querySelector('[data-tag-picker]') as HTMLElement;
    fireEvent.click(within(picker).getByText('#Dreams'));
    await waitFor(() => expect(setTags).toHaveBeenCalledWith('c2', ['t1']));

    fireEvent.change(within(picker).getByLabelText('New tag'), { target: { value: 'Kaori arc' } });
    fireEvent.click(within(picker).getByText('Add'));
    await waitFor(() => expect(window.novelEngine.chats.createTag).toHaveBeenCalledWith('book-a', 'Kaori arc'));
    await waitFor(() => expect(setTags).toHaveBeenCalledWith('c2', ['t-new']));
  });

  it('opens a chat in its phase in the chat pane', async () => {
    const setActiveConversation = vi.fn(async () => undefined);
    useChatStore.setState({ setActiveConversation });
    renderTab();
    fireEvent.click(screen.getByText('Rewrite opening'));
    await waitFor(() => expect(setActiveConversation).toHaveBeenCalledWith('c2'));
    expect(useWorkspaceStore.getState().selectedPhaseId).toBe('first-draft');
  });

  it('opens a chat from anywhere on its row, but not from its tag chips or ⋯ menu', async () => {
    const setActiveConversation = vi.fn(async () => undefined);
    useChatStore.setState({ setActiveConversation });
    renderTab();
    const row = document.querySelector('[data-chat-row="c1"]') as HTMLElement;

    fireEvent.click(within(row).getByText('Ch 3'));
    fireEvent.click(within(row).getByText('#Dreams'));
    fireEvent.click(within(row).getByLabelText('Actions for Dream ending'));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Pin to top' }));
    expect(setActiveConversation).not.toHaveBeenCalled();

    fireEvent.click(within(row).getByText('Verity'));
    await waitFor(() => expect(setActiveConversation).toHaveBeenCalledWith('c1'));
    expect(setActiveConversation).toHaveBeenCalledTimes(1);
  });
});
