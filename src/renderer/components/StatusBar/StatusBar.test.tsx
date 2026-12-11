import { describe, it, expect, afterEach, vi } from 'vitest';
import { screen, fireEvent, act } from '@testing-library/react';
import type { StreamEvent } from '@domain/types';
import { StatusBar } from './StatusBar';
import { useCliActivityStore } from '../../stores/cliActivityStore';
import { useChatStore } from '../../stores/chatStore';
import { makeConversation } from '../../../test/novelEngineMock';
import { renderApp } from '../../../test/renderWithState';
import { resetStoresBeforeEach } from '../../../test/resetStores';

resetStoresBeforeEach(useCliActivityStore, useChatStore);

afterEach(() => {
  useCliActivityStore.getState().destroyListener();
});

type TaggedEvent = StreamEvent & { callId?: string; conversationId?: string };

function handle(event: TaggedEvent): void {
  act(() => useCliActivityStore.getState().handleStreamEvent(event));
}

function startCall(callId: string): void {
  handle({
    type: 'callStart',
    agentName: 'Spark',
    model: 'claude-opus-4-20250514',
    bookSlug: 'book-a',
    callId,
    conversationId: 'conv-1',
  });
}

describe('StatusBar', () => {
  it('shows the idle state; with no turn yet, the context reads "—" and the running total is in the tooltip', () => {
    renderApp(<StatusBar />);
    expect(screen.getByText('Idle')).toBeInTheDocument();
    expect(screen.getByText('Context —')).toHaveAttribute('title', expect.stringContaining('0 tokens sent and received since the app opened'));
  });

  it('shows how full the open conversation is, from its last turn', async () => {
    const conversation = makeConversation({ id: 'conv-1' });
    renderApp(<StatusBar />, {
      stores: [[useChatStore, { activeConversation: conversation }]],
      bridge: {
        context: { getLastDiagnostics: vi.fn(async () => ({
          filesAvailable: [], conversationTurnsSent: 10, conversationTurnsDropped: 0, manifestTokenEstimate: 0,
          contextTokens: 67_400, contextWindowTokens: 250_000,
        })) },
      },
    });

    expect(await screen.findByText('Context 67.4K / 250K')).toBeInTheDocument();
    expect(window.novelEngine.context.getLastDiagnostics).toHaveBeenCalledWith('conv-1');
  });

  it('shows the active agent while a call is running', () => {
    renderApp(<StatusBar />);
    startCall('call-1');

    expect(screen.queryByText('Idle')).toBeNull();
    expect(screen.getByText('Spark')).toBeInTheDocument();
  });

  it('returns to idle and totals session tokens after the call completes', () => {
    renderApp(<StatusBar />);
    startCall('call-1');
    handle({
      type: 'done',
      inputTokens: 1000,
      outputTokens: 400,
      thinkingTokens: 100,
      filesTouched: {},
      callId: 'call-1',
    });

    expect(screen.getByText('Idle')).toBeInTheDocument();
    expect(screen.getByText('Context —')).toHaveAttribute('title', expect.stringContaining('1.5K tokens sent and received'));
  });

  it('toggles the activity drawer', () => {
    renderApp(<StatusBar />);
    const toggle = screen.getByRole('button', { name: /Activity/ });
    expect(useCliActivityStore.getState().drawerOpen).toBe(false);

    fireEvent.click(toggle);
    expect(useCliActivityStore.getState().drawerOpen).toBe(true);
    expect(toggle).toHaveAttribute('title', 'Hide activity drawer');

    fireEvent.click(toggle);
    expect(useCliActivityStore.getState().drawerOpen).toBe(false);
  });
});
