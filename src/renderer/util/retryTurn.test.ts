import { describe, expect, it } from 'vitest';
import type { Message } from '@domain/types';
import { INTERRUPTED_BEFORE_REPLY, INTERRUPTED_MARKER, STOPPED_BEFORE_REPLY } from '@domain/constants';
import { retryableMessage } from './retryTurn';

const msg = (id: string, role: 'user' | 'assistant', content = 'x'): Message =>
  ({ id, role, content, thinking: '', conversationId: 'c', timestamp: '' }) as Message;

describe('retryableMessage', () => {
  it('is the last user message after an error bubble', () => {
    const last = msg('u2', 'user');
    expect(retryableMessage([msg('u1', 'user'), msg('a1', 'assistant'), last, msg('error-1', 'assistant')], false)).toBe(last);
  });

  it('is the last user message after a stopped reply, either kind', () => {
    const last = msg('u1', 'user');
    expect(retryableMessage([last, msg('a1', 'assistant', 'Half\n\n*[Stopped by the writer]*')], false)).toBe(last);
    expect(retryableMessage([last, msg('a1', 'assistant', STOPPED_BEFORE_REPLY)], false)).toBe(last);
  });

  it('is the last user message after a reply an error cut off (saved, then the error bubble)', () => {
    const last = msg('u1', 'user');
    expect(retryableMessage([last, msg('a1', 'assistant', `Half\n\n${INTERRUPTED_MARKER}`), msg('error-1', 'assistant')], false)).toBe(last);
    expect(retryableMessage([last, msg('a1', 'assistant', INTERRUPTED_BEFORE_REPLY)], false)).toBe(last);
  });

  it('is the last user message when no reply was saved at all', () => {
    const last = msg('u1', 'user');
    expect(retryableMessage([msg('a0', 'assistant'), last], false)).toBe(last);
  });

  it('is nothing after a finished reply, while streaming, or in an empty chat', () => {
    expect(retryableMessage([msg('u1', 'user'), msg('a1', 'assistant', 'Done.')], false)).toBeNull();
    expect(retryableMessage([msg('u1', 'user')], true)).toBeNull();
    expect(retryableMessage([], false)).toBeNull();
  });
});
