import { describe, it, expect, beforeAll, afterEach, vi } from 'vitest';
import { act, fireEvent, screen } from '@testing-library/react';
import { MessageList } from './MessageList';
import { useChatStore } from '../../stores/chatStore';
import { renderApp } from '../../../test/renderWithState';
import { resetStoresBeforeEach } from '../../../test/resetStores';
import { makeConversation, makeMessage } from '../../../test/novelEngineMock';

resetStoresBeforeEach(useChatStore);

beforeAll(() => {
  // jsdom gaps used by the auto-scroll machinery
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

describe('MessageList', () => {
  it('renders seeded messages in store order with role-specific alignment', () => {
    renderApp(<MessageList />, {
      stores: [
        [
          useChatStore,
          {
            messages: [
              makeMessage({ id: 'm1', role: 'user', content: 'First question' }),
              makeMessage({ id: 'm2', role: 'assistant', content: 'First answer' }),
            ],
          },
        ],
      ],
    });

    expect(screen.getByText('First question')).toBeInTheDocument();
    expect(screen.getByText('First answer')).toBeInTheDocument();

    const bubbles = document.querySelectorAll('.justify-end, .justify-start');
    expect(bubbles).toHaveLength(2);
    expect(bubbles[0].className).toContain('justify-end'); // user first
    expect(bubbles[1].className).toContain('justify-start'); // assistant second
  });

  it("shows where a compacted conversation's summary takes over, and the summary on click — #52", async () => {
    const summary = {
      id: 's1', conversationId: 'conv-1', coversThroughMessageId: 'm2', messagesCovered: 2,
      content: '## Decisions made\n- Kaori stays home.', model: 'gemma4-31b', createdAt: '2026-12-10 18:00:00',
    };
    renderApp(<MessageList />, {
      stores: [
        [
          useChatStore,
          {
            activeConversation: makeConversation({ id: 'conv-1' }),
            messages: [
              makeMessage({ id: 'm1', role: 'user', content: 'Old question' }),
              makeMessage({ id: 'm2', role: 'assistant', content: 'Old answer' }),
              makeMessage({ id: 'm3', role: 'user', content: 'New question' }),
            ],
          },
        ],
      ],
      bridge: { chat: { getSummary: vi.fn(async () => summary) } },
    });

    const divider = await screen.findByRole('button', { name: /Earlier messages summarized for the agent \(2 above this line\)/ });
    // Right after the last summarized message, before the newer one.
    const order = [...document.querySelectorAll('[data-summary-divider], .justify-end, .justify-start')].map((e) => e.textContent ?? '');
    expect(order.findIndex((t) => t.includes('summarized'))).toBe(2);
    fireEvent.click(divider);
    expect(screen.getByText('Kaori stays home.')).toBeInTheDocument();
    expect(screen.getByText(/Written by gemma4-31b/)).toBeInTheDocument();
  });

  it('attaches tool activity to the matching message id', () => {
    renderApp(<MessageList />, {
      stores: [
        [
          useChatStore,
          {
            messages: [
              makeMessage({ id: 'm1', role: 'assistant', content: 'Wrote the chapter' }),
            ],
            messageToolActivity: { m1: ['chapters/01-a/draft.md'] },
          },
        ],
      ],
    });

    expect(screen.getByText('1 file written')).toBeInTheDocument();
    expect(screen.getByText('chapters/01-a/draft.md')).toBeInTheDocument();
  });

  it('shows the streaming message while the store is streaming', () => {
    renderApp(<MessageList />, {
      stores: [
        [useChatStore, { isStreaming: true, streamBuffer: 'Partial reply text' }],
      ],
    });

    expect(screen.getByText('Partial reply text')).toBeInTheDocument();
  });

  it('hides the streaming message when hideStreaming is set', () => {
    renderApp(<MessageList hideStreaming />, {
      stores: [
        [useChatStore, { isStreaming: true, streamBuffer: 'Partial reply text' }],
      ],
    });

    expect(screen.queryByText('Partial reply text')).toBeNull();
  });

  it('renders an empty list without messages', () => {
    renderApp(<MessageList />);
    expect(document.querySelectorAll('.justify-end, .justify-start')).toHaveLength(0);
  });

  it('offers Try again on the last message when its turn failed, and sends that message back', () => {
    const onRetry = vi.fn();
    renderApp(<MessageList onRetry={onRetry} />, {
      stores: [
        [
          useChatStore,
          {
            messages: [
              makeMessage({ id: 'm1', role: 'user', content: 'Earlier ask' }),
              makeMessage({ id: 'm2', role: 'assistant', content: 'Fine.' }),
              makeMessage({ id: 'temp-3', role: 'user', content: 'Move her to the tabletop' }),
              makeMessage({ id: 'error-4', role: 'assistant', content: 'Error: terminated' }),
            ],
          },
        ],
      ],
    });

    const buttons = screen.getAllByRole('button', { name: /try again/i });
    expect(buttons).toHaveLength(1);
    fireEvent.click(buttons[0]);
    expect(onRetry).toHaveBeenCalledWith(expect.objectContaining({ content: 'Move her to the tabletop' }));
  });

  it('no Try again while a turn runs or after a finished reply', () => {
    const messages = [
      makeMessage({ id: 'm1', role: 'user', content: 'Ask' }),
      makeMessage({ id: 'm2', role: 'assistant', content: 'Answer.' }),
    ];
    const { unmount } = renderApp(<MessageList onRetry={vi.fn()} />, { stores: [[useChatStore, { messages }]] });
    expect(screen.queryByRole('button', { name: /try again/i })).toBeNull();
    unmount();

    renderApp(<MessageList onRetry={vi.fn()} />, {
      stores: [[useChatStore, { messages: [makeMessage({ id: 'm1', role: 'user', content: 'Ask' })], isStreaming: true }]],
    });
    expect(screen.queryByRole('button', { name: /try again/i })).toBeNull();
  });

  it('jumps to the bottom when the writer sends a message, even if they had scrolled up', () => {
    const observers: IntersectionObserverCallback[] = [];
    vi.stubGlobal('IntersectionObserver', class {
      constructor(cb: IntersectionObserverCallback) { observers.push(cb); }
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    });
    try {
      renderApp(<MessageList />, {
        stores: [[useChatStore, { messages: [
          makeMessage({ id: 'm1', role: 'user', content: 'Ask' }),
          makeMessage({ id: 'm2', role: 'assistant', content: 'A long answer' }),
        ] }]],
      });
      const container = document.querySelector('.overflow-y-auto') as HTMLDivElement;
      Object.defineProperty(container, 'scrollHeight', { configurable: true, value: 5000 });
      container.scrollTop = 1200;
      // The writer scrolled up to read; the bottom is out of view.
      act(() => observers.forEach((cb) => cb([{ isIntersecting: false } as IntersectionObserverEntry], {} as IntersectionObserver)));

      act(() => useChatStore.setState((s) => ({ messages: [...s.messages, makeMessage({ id: 'temp-3', role: 'user', content: 'A long new message' })] })));
      expect(container.scrollTop).toBe(5000);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('leaves the reader where they are when a reply lands while they are scrolled up', () => {
    const observers: IntersectionObserverCallback[] = [];
    vi.stubGlobal('IntersectionObserver', class {
      constructor(cb: IntersectionObserverCallback) { observers.push(cb); }
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    });
    try {
      renderApp(<MessageList />, {
        stores: [[useChatStore, { messages: [makeMessage({ id: 'm1', role: 'user', content: 'Ask' })] }]],
      });
      const container = document.querySelector('.overflow-y-auto') as HTMLDivElement;
      Object.defineProperty(container, 'scrollHeight', { configurable: true, value: 5000 });
      container.scrollTop = 1200;
      act(() => observers.forEach((cb) => cb([{ isIntersecting: false } as IntersectionObserverEntry], {} as IntersectionObserver)));

      act(() => useChatStore.setState((s) => ({ messages: [...s.messages, makeMessage({ id: 'm2', role: 'assistant', content: 'Reply' })] })));
      expect(container.scrollTop).toBe(1200);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
