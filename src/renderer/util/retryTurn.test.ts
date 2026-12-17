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

  it("is the app's check label when its style check or fix-up failed", () => {
    const label = msg('u2', 'user', '[Auto-audit: 04-return]');
    const note = msg('a2', 'assistant', "[Style check didn't finish for 04-return: it timed out after 10 minutes. Try again runs it again.]");
    expect(retryableMessage([msg('u1', 'user'), msg('a1', 'assistant'), label, note], false)).toBe(label);
    const fixLabel = msg('u3', 'user', '[Auto-fix: 3 violations in 04-return]');
    const fixNote = msg('a3', 'assistant', "[Fix-up didn't finish for 04-return: it timed out after 10 minutes. Try again runs the check again and lists what it finds.]");
    expect(retryableMessage([label, msg('a2', 'assistant', '[Audit complete: 3 violations — moderate]'), fixLabel, fixNote], false)).toBe(fixLabel);
  });
});

