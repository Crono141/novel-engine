import { describe, it, expect, vi, afterEach } from 'vitest';
import { startStoryPlanning, openStoryPlanningSession } from './agentActions';
import { useBookStore } from '../stores/bookStore';
import { useChatStore } from '../stores/chatStore';
import { useViewStore } from '../stores/viewStore';
import { useWorkspaceStore } from '../stores/workspaceStore';
import { installNovelEngineMock, makeConversation } from '../../test/novelEngineMock';
import { resetStoresBeforeEach } from '../../test/resetStores';

resetStoresBeforeEach(useBookStore, useChatStore, useViewStore, useWorkspaceStore);

afterEach(() => {
  vi.restoreAllMocks();
});

const planning = makeConversation({
  id: 'plan-1',
  bookSlug: 'book-a',
  agentName: 'Spark',
  pipelinePhase: null,
  purpose: 'story-planning',
  title: '',
});

describe('startStoryPlanning', () => {
  it('creates a Spark story-planning conversation and shows it in the workspace ad-hoc slot', async () => {
    const mock = installNovelEngineMock({ chat: { createConversation: vi.fn(async () => planning) } });
    useBookStore.setState({ activeSlug: 'book-a' });
    useChatStore.setState({ conversations: [makeConversation({ id: 'older' })] });

    await startStoryPlanning();

    expect(mock.chat.createConversation).toHaveBeenCalledWith({
      bookSlug: 'book-a',
      agentName: 'Spark',
      pipelinePhase: null,
      purpose: 'story-planning',
    });
    const chat = useChatStore.getState();
    expect(chat.conversations.map((c) => c.id)).toEqual(['plan-1', 'older']);
    expect(chat.activeConversation?.id).toBe('plan-1');
    expect(useWorkspaceStore.getState().adhocConversationId).toBe('plan-1');
    expect(useViewStore.getState().currentView).toBe('workspace');
  });

  it('reuses an untouched (untitled) planning session instead of creating another', async () => {
    const mock = installNovelEngineMock();
    useBookStore.setState({ activeSlug: 'book-a' });
    useChatStore.setState({
      conversations: [
        makeConversation({ id: 'used', bookSlug: 'book-a', purpose: 'story-planning', title: 'Fix the middle' }),
        makeConversation({ id: 'other-book', bookSlug: 'book-b', purpose: 'story-planning', title: '' }),
        planning,
      ],
    });

    await startStoryPlanning();

    expect(mock.chat.createConversation).not.toHaveBeenCalled();
    expect(useWorkspaceStore.getState().adhocConversationId).toBe('plan-1');
    expect(useChatStore.getState().activeConversation?.id).toBe('plan-1');
  });

  it('does nothing without an active book or while a stream is running', async () => {
    const mock = installNovelEngineMock();

    await startStoryPlanning(); // no book
    useBookStore.setState({ activeSlug: 'book-a' });
    useChatStore.setState({ isStreaming: true });
    await startStoryPlanning(); // streaming

    expect(mock.chat.createConversation).not.toHaveBeenCalled();
    expect(useWorkspaceStore.getState().adhocConversationId).toBeNull();
  });

  it('logs and leaves the workspace alone when the conversation cannot be created', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    installNovelEngineMock({
      chat: { createConversation: vi.fn(async () => { throw new Error('db locked'); }) },
    });
    useBookStore.setState({ activeSlug: 'book-a' });

    await startStoryPlanning();

    expect(error).toHaveBeenCalledWith('Failed to start a story planning session:', expect.any(Error));
    expect(useWorkspaceStore.getState().adhocConversationId).toBeNull();
  });
});

describe('openStoryPlanningSession', () => {
  it('claims the ad-hoc slot before activating the conversation', async () => {
    installNovelEngineMock();
    const order: string[] = [];
    const unsubscribe = useWorkspaceStore.subscribe((s, prev) => {
      if (s.adhocConversationId !== prev.adhocConversationId) order.push('slot');
    });
    useChatStore.setState({
      conversations: [planning],
      setActiveConversation: vi.fn(async () => {
        order.push('activate');
      }),
    });

    await openStoryPlanningSession('plan-1');
    unsubscribe();

    expect(order).toEqual(['slot', 'activate']);
    expect(useWorkspaceStore.getState().adhocConversationId).toBe('plan-1');
  });
});
