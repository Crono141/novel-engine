import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DatabaseService } from './DatabaseService';
import { makeConversation, makeDb } from '../../test/db';
import { chatTaskHost } from '../../application/chatTaskHost';

let db: DatabaseService;

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  db = makeDb();
  makeConversation(db, { id: 'chat-a' });
  makeConversation(db, { id: 'chat-b' });
});

afterEach(() => {
  db.close();
  vi.restoreAllMocks();
});

describe('chat task lists', () => {
  it('keeps one list per chat, in order, with who added each entry', () => {
    db.addChatTasks('chat-a', ['Ch 1: fix tense slips', '  ', 'Ch 2: Mr. Sato → Mr. Ito'], 'agent');
    db.addChatTasks('chat-a', ['Keep "lower belly" in Ch 1'], 'author');
    db.addChatTasks('chat-b', ['Other chat'], 'author');

    const list = db.getChatTasks('chat-a');
    expect(list.map((t) => [t.text, t.status, t.createdBy])).toEqual([
      ['Ch 1: fix tense slips', 'open', 'agent'],
      ['Ch 2: Mr. Sato → Mr. Ito', 'open', 'agent'],
      ['Keep "lower belly" in Ch 1', 'open', 'author'],
    ]);
    expect(db.getChatTasks('chat-b')).toHaveLength(1);
  });

  it('changes an entry: status, wording, note and what landed — entries are never deleted', () => {
    const [task] = db.addChatTasks('chat-a', ['Ch 1: fix tense slips'], 'agent');
    db.updateChatTask(task.id, { status: 'done', evidence: ['01-infection: "goes gray" → "went gray"'] });
    db.updateChatTask(task.id, { text: 'Ch 1: fix all tense slips', note: 'two found' });
    const dropped = db.updateChatTask(task.id, { status: 'dropped' });
    expect(dropped).toMatchObject({
      text: 'Ch 1: fix all tense slips',
      status: 'dropped',
      note: 'two found',
      evidence: ['01-infection: "goes gray" → "went gray"'],
    });
    expect(db.getChatTasks('chat-a')).toHaveLength(1);
    expect(db.updateChatTask('nope', { status: 'done' })).toBeNull();
  });

  it("the agent's handle numbers entries as the list shows them", () => {
    db.addChatTasks('chat-a', ['first', 'second'], 'author');
    const host = chatTaskHost(db, 'chat-a');
    expect(host.update(2, { status: 'in-progress' })?.text).toBe('second');
    expect(host.update(3, { status: 'done' })).toBeNull();
    expect(host.add(['third']).map((t) => t.createdBy)).toEqual(['agent']);
    expect(host.list().map((t) => t.status)).toEqual(['open', 'in-progress', 'open']);
  });

  it('moves finished entries to "Earlier" (kept), and the handle numbers only the current list', () => {
    db.addChatTasks('chat-a', ['done one', 'crossed out', 'still open'], 'agent');
    const [a, b] = db.getChatTasks('chat-a');
    db.updateChatTask(a.id, { status: 'done', evidence: ['x'] });
    db.updateChatTask(b.id, { status: 'dropped' });
    const host = chatTaskHost(db, 'chat-a');
    host.startNewList();
    expect(db.getChatTasks('chat-a').map((t) => [t.text, t.archived])).toEqual([['done one', true], ['crossed out', true], ['still open', false]]);
    host.add(['new one']);
    expect(host.list().map((t) => t.text)).toEqual(['still open', 'new one']);
    expect(host.update(2, { status: 'in-progress' })?.text).toBe('new one');
    expect(db.getChatTasks('chat-a').find((t) => t.text === 'done one')?.evidence).toEqual(['x']);
  });
});
