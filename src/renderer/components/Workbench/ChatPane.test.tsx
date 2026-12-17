import { describe, it, expect, beforeAll, afterEach, vi } from 'vitest';
import { act, screen, fireEvent, waitFor } from '@testing-library/react';
import type { PipelinePhase } from '@domain/types';
import { ChatPane } from './ChatPane';
import { useBookStore } from '../../stores/bookStore';
import { useChatStore } from '../../stores/chatStore';
import { useSettingsStore } from '../../stores/settingsStore';
import { useViewStore } from '../../stores/viewStore';
import { useWorkspaceStore } from '../../stores/workspaceStore';
import { renderApp } from '../../../test/renderWithState';
import { resetStoresBeforeEach } from '../../../test/resetStores';
import { makeAppSettings, makeConversation, makeMessage } from '../../../test/novelEngineMock';
import { useChapterSelectionStore } from '../../stores/chapterSelectionStore';
import { useChatLibraryStore } from '../../stores/chatLibraryStore';
import { useMarkupStore } from '../../stores/markupStore';

resetStoresBeforeEach(
  useBookStore,
  useChatStore,
  useSettingsStore,
  useViewStore,
  useWorkspaceStore,
  useChapterSelectionStore,
  useChatLibraryStore,
  useMarkupStore,
);

beforeAll(() => {
  if (!Element.prototype.scrollIntoView) {
    Element.prototype.scrollIntoView = () => undefined;
  }
  if (typeof IntersectionObserver === 'undefined') {
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        observe(): void {}
        unobserve(): void {}
        disconnect(): void {}
      },
    );
  }
});

afterEach(() => {
  useChatStore.getState().destroyStreamListener();
});

const SCAFFOLD: PipelinePhase = {
  id: 'scaffold',
  label: 'Story Scaffold',
  agent: 'Verity',
  status: 'active',
  description: 'Build the scene outline and story bible from the pitch',
};

const scaffoldConv = (overrides: Partial<ReturnType<typeof makeConversation>> = {}) =>
  makeConversation({
    id: 'conv-s1',
    agentName: 'Verity',
    pipelinePhase: 'scaffold',
    bookSlug: 'book-a',
    title: 'Outline work',
    ...overrides,
  });

describe('ChatPane', () => {
  it('shows the no-phase placeholder', () => {
    renderApp(<ChatPane phase={null} />);
    expect(screen.getByText('No phase selected')).toBeInTheDocument();
    expect(screen.getByText('No conversation for this phase yet')).toBeInTheDocument();
  });

  it('starts a phase conversation from the empty state', () => {
    const createConversation = vi.fn(async () => undefined);
    renderApp(<ChatPane phase={SCAFFOLD} />, {
      stores: [
        [useBookStore, { activeSlug: 'book-a' }],
        [useChatStore, { createConversation }],
      ],
    });

    fireEvent.click(screen.getByRole('button', { name: 'Start with Verity' }));
    expect(createConversation).toHaveBeenCalledWith('Verity', 'book-a', 'scaffold');
  });

  it('renders chat input and sends with the agent default thinking budget', () => {
    const sendMessage = vi.fn(async () => undefined);
    renderApp(<ChatPane phase={SCAFFOLD} />, {
      stores: [
        [useBookStore, { activeSlug: 'book-a' }],
        [useSettingsStore, { settings: makeAppSettings() }],
        [
          useChatStore,
          {
            conversations: [scaffoldConv()],
            activeConversation: scaffoldConv(),
            sendMessage,
          },
        ],
      ],
    });

    const textarea = screen.getByPlaceholderText('Type a message...');
    fireEvent.change(textarea, { target: { value: 'Draft the outline' } });
    fireEvent.keyDown(textarea, { key: 'Enter' });

    // Verity's registry thinking budget (10000)
    expect(sendMessage).toHaveBeenCalledWith('Draft the outline', 10000);
  });

  it('sends a passage held from the chapter pane with the message, then lets it go (#46)', async () => {
    let replyArrives: () => void = () => undefined;
    const sendMessage = vi.fn(() => new Promise<void>((resolve) => { replyArrives = resolve; }));
    renderApp(<ChatPane phase={SCAFFOLD} />, {
      stores: [
        [useBookStore, { activeSlug: 'book-a' }],
        [useSettingsStore, { settings: makeAppSettings() }],
        [
          useChatStore,
          {
            conversations: [scaffoldConv()],
            activeConversation: scaffoldConv(),
            sendMessage,
          },
        ],
      ],
    });

    const held = { bookSlug: 'book-a', path: 'chapters/02-b/draft.md', chapterTitle: 'Ch 2 — B', startBlock: 1, endBlock: 1, blockCount: 3, selectedText: 'This bit.' };
    act(() => useChapterSelectionStore.getState().hold(held));
    const textarea = screen.getByPlaceholderText('Type a message...');
    fireEvent.change(textarea, { target: { value: 'Draft the outline' } });
    fireEvent.keyDown(textarea, { key: 'Enter' });

    // Verity's registry thinking budget (10000)
    expect(sendMessage).toHaveBeenCalledWith('Draft the outline', 10000, held);
    expect(useChapterSelectionStore.getState().held).toBeNull();
    // Still highlighted (as the passage being answered) until the reply has arrived.
    expect(useChapterSelectionStore.getState().sent).toBe(held);
    await act(async () => replyArrives());
    expect(useChapterSelectionStore.getState().sent).toBeNull();
  });

  it('markup from the Manuscript: Revise sends every comment to this chat\'s agent and marks them sent', async () => {
    const sendMessage = vi.fn(async () => undefined);
    const save = vi.fn(async () => undefined);
    const comments = [
      { id: 'a', note: 'Louder.', quote: 'said no.', before: 'She ', after: '', createdAt: '' },
      { id: 'b', note: 'Mara is older than Jon.', quote: '', before: '', after: '', createdAt: '' },
    ];
    renderApp(<ChatPane phase={SCAFFOLD} />, {
      stores: [
        [useBookStore, { activeSlug: 'book-a' }],
        [useSettingsStore, { settings: makeAppSettings() }],
        [useChatStore, { conversations: [scaffoldConv()], activeConversation: scaffoldConv(), sendMessage }],
        [useMarkupStore, { pendingSend: { bookSlug: 'book-a', chapterSlug: '01-one', chapterTitle: 'Ch 1 — One' } }],
      ],
      bridge: {
        markup: { load: vi.fn(async () => ({ comments })), save },
        files: { read: vi.fn(async () => 'He said no.\n\nShe *said* no.') },
      },
    });

    expect(await screen.findByText('Markup on Ch 1 — One')).toBeInTheDocument();
    fireEvent.change(screen.getByRole('textbox', { name: 'Note to go with the markup' }), { target: { value: 'Comment 2 matters most.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Revise' }));

    await waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(1));
    const [message, budget] = sendMessage.mock.calls[0] as unknown as [string, number];
    expect(budget).toBe(10000);
    expect(message).toContain('Markup on Ch 1 — One: 2 comments, to revise.');
    expect(message).toContain('> Comment 2 matters most.');
    expect(message).toContain('1. On the whole chapter: Mara is older than Jon.');
    expect(message).toContain('2. On "said no.": Louder.');
    expect(message).not.toContain('has changed');
    expect(save).toHaveBeenCalledWith('book-a', '01-one', {
      comments: comments.map((c) => expect.objectContaining({ id: c.id, sentTo: 'Verity', sentAt: expect.any(String) })),
    });
    expect(useMarkupStore.getState().pendingSend).toBeNull();
    expect(screen.queryByText('Markup on Ch 1 — One')).not.toBeInTheDocument();
  });

  it('markup waiting for another book is not offered here', () => {
    renderApp(<ChatPane phase={SCAFFOLD} />, {
      stores: [
        [useBookStore, { activeSlug: 'book-a' }],
        [useSettingsStore, { settings: makeAppSettings() }],
        [useChatStore, { conversations: [scaffoldConv()], activeConversation: scaffoldConv() }],
        [useMarkupStore, { pendingSend: { bookSlug: 'book-b', chapterSlug: '01-one', chapterTitle: 'Ch 1' } }],
      ],
    });
    expect(screen.queryByRole('button', { name: 'Revise' })).not.toBeInTheDocument();
  });

  it('auto-activates the most recent phase conversation while the workspace is active', async () => {
    const setActiveConversation = vi.fn(async () => undefined);
    renderApp(<ChatPane phase={SCAFFOLD} />, {
      stores: [
        [useBookStore, { activeSlug: 'book-a' }],
        [useViewStore, { currentView: 'workspace' }],
        [
          useChatStore,
          {
            conversations: [
              scaffoldConv({ id: 'older', updatedAt: '2026-01-01T00:00:00.000Z' }),
              scaffoldConv({ id: 'newer', updatedAt: '2026-02-01T00:00:00.000Z' }),
            ],
            activeConversation: null,
            setActiveConversation,
          },
        ],
      ],
    });

    await waitFor(() => expect(setActiveConversation).toHaveBeenCalledWith('newer'));
  });

  it('does not auto-activate outside the workspace view', () => {
    const setActiveConversation = vi.fn(async () => undefined);
    renderApp(<ChatPane phase={SCAFFOLD} />, {
      stores: [
        [useBookStore, { activeSlug: 'book-a' }],
        [useViewStore, { currentView: 'library' }],
        [
          useChatStore,
          {
            conversations: [scaffoldConv()],
            activeConversation: null,
            setActiveConversation,
          },
        ],
      ],
    });

    expect(setActiveConversation).not.toHaveBeenCalled();
  });

  it('lists phase conversations in the dropdown chip and selects one', () => {
    const setActiveConversation = vi.fn(async () => undefined);
    const active = scaffoldConv({ id: 'a', title: 'Active convo' });
    renderApp(<ChatPane phase={SCAFFOLD} />, {
      stores: [
        [useBookStore, { activeSlug: 'book-a' }],
        [
          useChatStore,
          {
            conversations: [
              active,
              scaffoldConv({ id: 'b', title: 'Other convo' }),
              // Different phase — must NOT appear in the dropdown
              scaffoldConv({ id: 'c', title: 'Pitch convo', pipelinePhase: 'pitch', agentName: 'Spark' }),
            ],
            activeConversation: active,
            setActiveConversation,
          },
        ],
      ],
    });

    fireEvent.click(screen.getByTitle('Switch conversation'));

    expect(screen.getByText('Other convo')).toBeInTheDocument();
    expect(screen.queryByText('Pitch convo')).toBeNull();

    fireEvent.click(screen.getByText('Other convo'));
    expect(setActiveConversation).toHaveBeenCalledWith('b');
  });

  it('dropdown: 3 most recent, then up to 5 for the open chapter (duplicates kept), no archived, and "All chats"', () => {
    const conv = (id: string, updatedAt: string, extra = {}) => scaffoldConv({ id, title: `Chat ${id}`, updatedAt, ...extra });
    const conversations = [
      conv('a', '2026-01-09'), conv('b', '2026-01-08'), conv('c', '2026-01-07'),
      conv('d', '2026-01-06'), conv('e', '2026-01-05'), conv('f', '2026-01-04'),
      conv('g', '2026-01-03'), conv('x', '2026-01-10', { archived: true }),
    ];
    const files = (...ids: string[]) => ids.map((id) => ({
      conversation: conversations.find((c) => c.id === id)!,
      messageCount: 2,
      files: [{ path: 'chapters/03-y/draft.md', source: 'write' as const }],
      tagIds: [],
    }));
    renderApp(<ChatPane phase={SCAFFOLD} />, {
      stores: [
        [useBookStore, { activeSlug: 'book-a' }],
        [useChatStore, { conversations, activeConversation: conversations[0] }],
        [useChatLibraryStore, { bookSlug: 'book-a', entries: files('a', 'c', 'd', 'e', 'f', 'g', 'x') }],
        [useWorkspaceStore, { openChapterKey: 'chapters/03-y' }],
      ],
    });

    fireEvent.click(screen.getByTitle('Switch conversation'));

    expect(screen.getByText('Most recent')).toBeInTheDocument();
    expect(screen.getByText('Ch 3 chats')).toBeInTheDocument();
    const titles = [...document.querySelectorAll('button span.truncate')].map((el) => el.textContent);
    expect(titles).toEqual(expect.arrayContaining(['Chat a', 'Chat b', 'Chat c']));
    // a and c appear in both lists (a also on the chip itself); g is the 6th chapter chat, so it is not listed; x is archived.
    expect(screen.getAllByText('Chat a')).toHaveLength(3);
    expect(screen.getAllByText('Chat c')).toHaveLength(2);
    expect(screen.getByText('Chat f')).toBeInTheDocument();
    expect(screen.queryByText('Chat g')).toBeNull();
    expect(screen.queryByText('Chat x')).toBeNull();

    fireEvent.click(screen.getByText(/All chats \(7\)/));
    expect(useWorkspaceStore.getState().companionTab).toBe('chats');
  });

  it('Try again resends the interrupted message with the passage it carried, not the current selection', () => {
    const sendMessage = vi.fn(async () => undefined);
    const attachment = {
      path: 'chapters/03-saturation/draft.md', chapterTitle: 'Ch 3', startBlock: 2, endBlock: 2, blockCount: 9,
      selectedText: 'the bench', firstParagraph: 3, lastParagraph: 3, paragraphCount: 9, sourceExcerpt: 'the bench',
    };
    renderApp(<ChatPane phase={SCAFFOLD} />, {
      stores: [
        [useBookStore, { activeSlug: 'book-a' }],
        [useSettingsStore, { settings: makeAppSettings() }],
        [
          useChatStore,
          {
            conversations: [scaffoldConv()],
            activeConversation: scaffoldConv(),
            messages: [
              makeMessage({ id: 'u1', role: 'user', content: 'Move her to the tabletop', attachment }),
              makeMessage({ id: 'error-1', role: 'assistant', content: 'Error: terminated' }),
            ],
            sendMessage,
          },
        ],
      ],
    });

    fireEvent.click(screen.getByRole('button', { name: /try again/i }));
    expect(sendMessage).toHaveBeenCalledWith('Move her to the tabletop', 10000, attachment);
  });

  it('runs the style check when its label is sent or pasted as a message, instead of sending it to the agent', async () => {
    const sendMessage = vi.fn(async () => undefined);
    const { bridge } = renderApp(<ChatPane phase={SCAFFOLD} />, {
      stores: [
        [useBookStore, { activeSlug: 'book-a' }],
        [useSettingsStore, { settings: makeAppSettings() }],
        [useChatStore, { conversations: [scaffoldConv()], activeConversation: scaffoldConv(), sendMessage }],
      ],
    });
    bridge.verity.auditChapter.mockResolvedValue(null);

    const textarea = screen.getByPlaceholderText('Type a message...');
    fireEvent.change(textarea, { target: { value: '[Auto-audit: 04-return]' } });
    fireEvent.keyDown(textarea, { key: 'Enter' });

    await waitFor(() => expect(bridge.verity.auditChapter).toHaveBeenCalledWith('book-a', '04-return', expect.objectContaining({ conversationId: 'conv-s1' })));
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it('Try again on a failed style check runs the check again', async () => {
    const sendMessage = vi.fn(async () => undefined);
    const { bridge } = renderApp(<ChatPane phase={SCAFFOLD} />, {
      stores: [
        [useBookStore, { activeSlug: 'book-a' }],
        [useSettingsStore, { settings: makeAppSettings() }],
        [
          useChatStore,
          {
            conversations: [scaffoldConv()],
            activeConversation: scaffoldConv(),
            messages: [
              makeMessage({ id: 'u1', role: 'user', content: '[Auto-audit: 04-return]' }),
              makeMessage({ id: 'a1', role: 'assistant', content: "[Style check didn't finish for 04-return: it timed out after 10 minutes. Try again runs it again.]" }),
            ],
            sendMessage,
          },
        ],
      ],
    });
    bridge.verity.auditChapter.mockResolvedValue(null);

    fireEvent.click(screen.getByRole('button', { name: /try again/i }));
    await waitFor(() => expect(bridge.verity.auditChapter).toHaveBeenCalledWith('book-a', '04-return', expect.objectContaining({ conversationId: 'conv-s1' })));
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it('Style check runs on the chapter open beside the chat and changes nothing', async () => {
    const sendMessage = vi.fn(async () => undefined);
    const { bridge } = renderApp(<ChatPane phase={SCAFFOLD} />, {
      stores: [
        [useBookStore, { activeSlug: 'book-a' }],
        [useSettingsStore, { settings: makeAppSettings() }],
        [useWorkspaceStore, { openChapterKey: 'chapters/04-return' }],
        [useChatStore, { conversations: [scaffoldConv()], activeConversation: scaffoldConv(), sendMessage }],
      ],
    });
    bridge.verity.auditChapter.mockResolvedValue(null);

    fireEvent.click(screen.getByRole('button', { name: /quick actions/i }));
    fireEvent.click(screen.getByText('Style check'));

    await waitFor(() => expect(bridge.verity.auditChapter).toHaveBeenCalledWith('book-a', '04-return', expect.objectContaining({ conversationId: 'conv-s1', report: true })));
    expect(bridge.verity.fixChapter).not.toHaveBeenCalled();
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it('Try again on a failed Style check runs it again', async () => {
    const sendMessage = vi.fn(async () => undefined);
    const { bridge } = renderApp(<ChatPane phase={SCAFFOLD} />, {
      stores: [
        [useBookStore, { activeSlug: 'book-a' }],
        [useSettingsStore, { settings: makeAppSettings() }],
        [
          useChatStore,
          {
            conversations: [scaffoldConv()],
            activeConversation: scaffoldConv(),
            messages: [
              makeMessage({ id: 'u1', role: 'user', content: '[Style check: 04-return]' }),
              makeMessage({ id: 'a1', role: 'assistant', content: "[Style check didn't finish for 04-return: it timed out after 10 minutes. Try again runs it again.]" }),
            ],
            sendMessage,
          },
        ],
      ],
    });
    bridge.verity.auditChapter.mockResolvedValue(null);
    fireEvent.click(screen.getByRole('button', { name: /try again/i }));
    await waitFor(() => expect(bridge.verity.auditChapter).toHaveBeenCalledWith('book-a', '04-return', expect.objectContaining({ report: true })));
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it('no Try again in a read-only phase', () => {
    const conv = scaffoldConv();
    renderApp(<ChatPane phase={{ ...SCAFFOLD, status: 'complete' }} />, {
      stores: [
        [useBookStore, { activeSlug: 'book-a' }],
        [useChatStore, { conversations: [conv], activeConversation: conv, messages: [makeMessage({ id: 'u1', role: 'user', content: 'Ask' })] }],
      ],
    });
    expect(screen.queryByRole('button', { name: /try again/i })).toBeNull();
  });

  it('treats non-active phases as read-only', () => {
    const conv = scaffoldConv();
    renderApp(<ChatPane phase={{ ...SCAFFOLD, status: 'complete' }} />, {
      stores: [
        [useBookStore, { activeSlug: 'book-a' }],
        [useChatStore, { conversations: [conv], activeConversation: conv }],
      ],
    });

    expect(
      screen.getByPlaceholderText('This phase is complete — conversation is read-only'),
    ).toBeInTheDocument();
  });

  it('shows the ad-hoc banner and returns to phase conversations on dismiss', () => {
    const adhoc = makeConversation({
      id: 'adhoc-1',
      agentName: 'Ghostlight',
      pipelinePhase: null,
      title: 'Hot take',
    });
    renderApp(<ChatPane phase={SCAFFOLD} />, {
      stores: [
        [useBookStore, { activeSlug: 'book-a' }],
        [useChatStore, { conversations: [adhoc], activeConversation: adhoc }],
        [useWorkspaceStore, { adhocConversationId: 'adhoc-1' }],
      ],
    });

    expect(screen.getByText('Ghostlight — Hot take')).toBeInTheDocument();

    fireEvent.click(screen.getByTitle('Back to phase conversations'));
    expect(useWorkspaceStore.getState().adhocConversationId).toBeNull();
  });

  describe('story planning sessions', () => {
    const planning = (overrides: Partial<ReturnType<typeof makeConversation>> = {}) =>
      makeConversation({
        id: 'plan-1',
        agentName: 'Spark',
        pipelinePhase: null,
        purpose: 'story-planning',
        bookSlug: 'book-a',
        title: '',
        ...overrides,
      });

    it('is writable even when the selected phase is complete, with planning quick actions', () => {
      const conv = planning();
      const sendMessage = vi.fn(async () => undefined);
      renderApp(<ChatPane phase={{ ...SCAFFOLD, status: 'complete' }} />, {
        stores: [
          [useBookStore, { activeSlug: 'book-a' }],
          [useSettingsStore, { settings: makeAppSettings() }],
          [useChatStore, { conversations: [conv], activeConversation: conv, messages: [], sendMessage }],
          [useWorkspaceStore, { adhocConversationId: 'plan-1' }],
        ],
      });

      expect(screen.getByText('Plan the story — New planning session')).toBeInTheDocument();
      expect(screen.getByText('Plan the story with Spark')).toBeInTheDocument(); // empty-state intro
      expect(screen.queryByPlaceholderText(/read-only/)).toBeNull();

      const textarea = screen.getByPlaceholderText("What's on your mind about the story?");
      fireEvent.change(textarea, { target: { value: 'The middle sags.' } });
      fireEvent.keyDown(textarea, { key: 'Enter' });
      expect(sendMessage).toHaveBeenCalledWith('The middle sags.', expect.any(Number));

      // Planning quick actions replace Spark's pitch actions
      fireEvent.click(screen.getByTitle('Quick actions'));
      expect(screen.getByText("I'm stuck on the middle")).toBeInTheDocument();
      expect(screen.queryByText('Revisit the pitch')).toBeNull();
    });

    it('shows the conversation instead of the intro once it has messages', () => {
      const conv = planning({ title: 'Fix the middle' });
      renderApp(<ChatPane phase={SCAFFOLD} />, {
        stores: [
          [useBookStore, { activeSlug: 'book-a' }],
          [
            useChatStore,
            {
              conversations: [conv],
              activeConversation: conv,
              messages: [
                { id: 'm1', conversationId: 'plan-1', role: 'user', content: 'Fix the middle', thinking: '', timestamp: '2026-01-01T00:00:00.000Z' },
              ],
            },
          ],
          [useWorkspaceStore, { adhocConversationId: 'plan-1' }],
        ],
      });

      expect(screen.getByText('Plan the story — Fix the middle')).toBeInTheDocument();
      expect(screen.queryByText('Plan the story with Spark')).toBeNull();
    });

    it('lists earlier planning sessions in the conversation dropdown and reopens one', async () => {
      const setActiveConversation = vi.fn(async () => undefined);
      const active = scaffoldConv({ id: 'a', title: 'Active convo' });
      renderApp(<ChatPane phase={SCAFFOLD} />, {
        stores: [
          [useBookStore, { activeSlug: 'book-a' }],
          [
            useChatStore,
            {
              conversations: [
                active,
                planning({ id: 'plan-old', title: 'Old plan', updatedAt: '2026-01-01T00:00:00.000Z' }),
                planning({ id: 'plan-new', title: 'New plan', updatedAt: '2026-02-01T00:00:00.000Z' }),
              ],
              activeConversation: active,
              setActiveConversation,
            },
          ],
        ],
      });

      fireEvent.click(screen.getByTitle('Switch conversation'));
      expect(screen.getByText('Planning sessions')).toBeInTheDocument();
      const titles = screen.getAllByText(/ plan$/).map((el) => el.textContent);
      expect(titles).toEqual(['New plan', 'Old plan']); // most recent first

      fireEvent.click(screen.getByText('Old plan'));
      expect(useWorkspaceStore.getState().adhocConversationId).toBe('plan-old');
      await waitFor(() => expect(setActiveConversation).toHaveBeenCalledWith('plan-old'));
    });

    it('omits the planning group when no planning session has been used yet', () => {
      const active = scaffoldConv({ id: 'a', title: 'Active convo' });
      renderApp(<ChatPane phase={SCAFFOLD} />, {
        stores: [
          [useBookStore, { activeSlug: 'book-a' }],
          // An untitled session has no messages yet — not worth listing
          [useChatStore, { conversations: [active, planning({ title: '' })], activeConversation: active }],
        ],
      });

      fireEvent.click(screen.getByTitle('Switch conversation'));
      expect(screen.queryByText('Planning sessions')).toBeNull();
    });
  });

  it('surfaces and dismisses the interrupted-session banner', () => {
    renderApp(<ChatPane phase={SCAFFOLD} />, {
      stores: [
        [useBookStore, { activeSlug: 'book-a' }],
        [
          useChatStore,
          {
            interruptedSession: {
              id: 's1',
              conversationId: 'conv-s1',
              agentName: 'Verity',
              model: 'test-model',
              bookSlug: 'book-a',
              startedAt: '2026-01-01T00:00:00.000Z',
              endedAt: null,
              finalStage: 'drafting',
              filesTouched: {},
              interrupted: true,
            },
          },
        ],
      ],
    });

    expect(screen.getByText(/session was interrupted/)).toBeInTheDocument();
    expect(screen.getByText('drafting')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByText(/session was interrupted/)).toBeNull();
  });
});
