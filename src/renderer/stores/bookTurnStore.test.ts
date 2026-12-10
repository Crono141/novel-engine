import { describe, expect, it, vi } from 'vitest';
import { runBookTurn, runBookTurnUntilCallEnds, useBookTurnStore, waitForCallToEnd } from './bookTurnStore';
import { useCliActivityStore } from './cliActivityStore';
import { useOpenEditorStore, type OpenEditor } from './openEditorStore';
import { resetStoresBeforeEach } from '../../test/resetStores';

resetStoresBeforeEach(useBookTurnStore, useOpenEditorStore, useCliActivityStore);

const turns = (book: string): number => useBookTurnStore.getState().turns[book] ?? 0;

function openEditor(overrides: Partial<OpenEditor> = {}): OpenEditor {
  const editor: OpenEditor = {
    owner: 'workspace',
    bookSlug: 'book',
    path: 'chapters/02-b/draft.md',
    save: vi.fn(async () => undefined),
    isDirty: () => true,
    keepUnsaved: vi.fn(),
    release: vi.fn(async () => undefined),
    ...overrides,
  };
  useOpenEditorStore.getState().register(editor);
  return editor;
}

function setCall(callId: string, isActive: boolean): void {
  useCliActivityStore.setState((s) => ({
    calls: { ...s.calls, [callId]: { ...(s.calls[callId] ?? {}), callId, isActive } as never },
  }));
}

describe('runBookTurn', () => {
  it('saves unsaved editor work before the agent starts, and locks the book for the whole turn', async () => {
    const order: string[] = [];
    const editor = openEditor({ save: vi.fn(async () => { order.push('save'); }) });
    let release: () => void = () => undefined;

    const turn = runBookTurn('book', async () => {
      order.push(`agent (locked: ${turns('book') > 0})`);
      await new Promise<void>((r) => { release = r; });
    });
    await vi.waitFor(() => expect(order).toEqual(['save', 'agent (locked: true)']));
    expect(editor.save).toHaveBeenCalledTimes(1);
    expect(turns('book')).toBe(1);

    release();
    await turn;
    expect(turns('book')).toBe(0);
  });

  it('locks at once when nothing needs saving (no gap before the agent starts)', () => {
    openEditor({ isDirty: () => false });
    void runBookTurn('book', () => new Promise(() => undefined));
    expect(turns('book')).toBe(1);
  });

  it('keeps work it cannot save for recovery, and still runs the turn', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const editor = openEditor({ save: vi.fn(async () => { throw new Error('EIO'); }) });
    const work = vi.fn(async () => 'done');
    await expect(runBookTurn('book', work)).resolves.toBe('done');
    expect(editor.keepUnsaved).toHaveBeenCalledTimes(1);
    expect(work).toHaveBeenCalled();
  });

  it('unlocks when the turn fails', async () => {
    await expect(runBookTurn('book', async () => { throw new Error('boom'); })).rejects.toThrow('boom');
    expect(turns('book')).toBe(0);
  });

  it('does not lock without a book (helper, pitch room)', async () => {
    await runBookTurn('', async () => expect(useBookTurnStore.getState().turns).toEqual({}));
  });
});

describe('runBookTurnUntilCallEnds', () => {
  it('returns once the background call has started, but stays locked until it finishes', async () => {
    const started = await runBookTurnUntilCallEnds('book', async () => {
      setCall('call-1', true);
      return { callId: 'call-1', conversationId: 'conv-1' };
    });
    expect(started).toEqual({ callId: 'call-1', conversationId: 'conv-1' });
    expect(turns('book')).toBe(1);

    setCall('call-1', false);
    await vi.waitFor(() => expect(turns('book')).toBe(0));
  });
});

describe('waitForCallToEnd', () => {
  it('waits for a call that has not appeared yet', async () => {
    let done = false;
    void waitForCallToEnd('late').then(() => { done = true; });
    await Promise.resolve();
    setCall('late', true);
    await Promise.resolve();
    expect(done).toBe(false);
    setCall('late', false);
    await vi.waitFor(() => expect(done).toBe(true));
  });
});
