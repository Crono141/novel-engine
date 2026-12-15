import { describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import type { ChatTask } from '@domain/chatTasks';
import { ChatTaskList } from './ChatTaskList';
import { useChatStore } from '../../stores/chatStore';
import { renderApp } from '../../../test/renderWithState';
import { resetStoresBeforeEach } from '../../../test/resetStores';

resetStoresBeforeEach(useChatStore);

const task = (id: string, text: string, status: ChatTask['status'], extra: Partial<ChatTask> = {}): ChatTask => ({
  id, conversationId: 'chat-1', position: 1, text, status, createdBy: 'agent', note: null, evidence: [], archived: false, createdAt: '', updatedAt: '', ...extra,
});

function renderList(tasks: ChatTask[]) {
  return renderApp(<ChatTaskList conversationId="chat-1" />, {
    bridge: { tasks: { list: vi.fn(async () => tasks), add: vi.fn(async () => []), update: vi.fn(async () => null) } },
  });
}

describe('ChatTaskList', () => {
  it('shows the entries, what landed, and a done with no change recorded', async () => {
    renderList([
      task('a', 'Ch 1 tense', 'done', { evidence: ['01: "goes" → "went"'] }),
      task('b', 'Ch 1 verbs', 'done'),
      task('c', 'Ch 2 train', 'in-progress', { evidence: ['02: "a" → "b"'] }),
      task('d', 'Ch 2 wording', 'dropped', { createdBy: 'author' }),
    ]);
    expect(await screen.findByText('1 to do · 2 done', { exact: false })).toBeInTheDocument();
    // What landed is one line until opened, then one change per line.
    const landed = screen.getByRole('button', { name: /1 change landed/ });
    expect(screen.queryByText('01: "goes" → "went"')).not.toBeInTheDocument();
    fireEvent.click(landed);
    expect(screen.getByText('01: "goes" → "went"').tagName).toBe('LI');
    expect(screen.getByText('Marked done, but no change was recorded')).toBeInTheDocument();
    expect(screen.getByText('working')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /1 change so far/ })).toBeInTheDocument();
    expect(screen.getByText('Ch 2 wording').className).toContain('line-through');
  });

  it('lets the author tick, cross out, restore, reword and add entries', async () => {
    const { bridge } = renderList([task('a', 'Ch 1 tense', 'open'), task('d', 'Old idea', 'dropped')]);
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Mark done: Ch 1 tense' }));
    await waitFor(() => expect(bridge.tasks.update).toHaveBeenCalledWith('a', { status: 'done' }));

    fireEvent.click(screen.getByRole('button', { name: 'Cross out: Ch 1 tense' }));
    await waitFor(() => expect(bridge.tasks.update).toHaveBeenCalledWith('a', { status: 'dropped' }));
    fireEvent.click(screen.getByRole('button', { name: 'Restore: Old idea' }));
    await waitFor(() => expect(bridge.tasks.update).toHaveBeenCalledWith('d', { status: 'open' }));

    fireEvent.click(screen.getByText('Ch 1 tense'));
    const box = screen.getByRole('textbox', { name: 'Edit task' });
    fireEvent.change(box, { target: { value: 'Ch 1: every tense slip' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    await waitFor(() => expect(bridge.tasks.update).toHaveBeenCalledWith('a', { text: 'Ch 1: every tense slip' }));

    const add = screen.getByRole('textbox', { name: 'Add a task' });
    fireEvent.change(add, { target: { value: 'Keep "lower belly" in Ch 1' } });
    fireEvent.keyDown(add, { key: 'Enter' });
    await waitFor(() => expect(bridge.tasks.add).toHaveBeenCalledWith('chat-1', 'Keep "lower belly" in Ch 1'));
  });

  it('keeps earlier finished entries out of the way, under a collapsed "Earlier"', async () => {
    renderList([
      task('old', 'Ch 1 texture audit', 'done', { archived: true, evidence: ['01: "a" → "b"'] }),
      task('new', 'Ch 3: shiver', 'open'),
    ]);
    expect(await screen.findByText('1 to do · 0 done', { exact: false })).toBeInTheDocument();
    expect(screen.queryByText('Ch 1 texture audit', { exact: false })).not.toBeInTheDocument();
    expect(screen.getByText('1.')).toBeInTheDocument(); // the current list is numbered from 1
    fireEvent.click(screen.getByRole('button', { name: /Earlier · 1 finished/ }));
    expect(screen.getByText('Ch 1 texture audit', { exact: false })).toBeInTheDocument();
  });
});
