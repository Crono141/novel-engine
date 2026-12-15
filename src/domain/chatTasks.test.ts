import { describe, expect, it } from 'vitest';
import { formatTaskListForAgent, type ChatTask } from './chatTasks';

const task = (text: string, status: ChatTask['status'], extra: Partial<ChatTask> = {}): ChatTask => ({
  id: text, conversationId: 'c', position: 1, text, status, createdBy: 'agent', note: null, evidence: [], createdAt: '', updatedAt: '', ...extra,
});

describe('formatTaskListForAgent', () => {
  it('shows each entry with its number, state, what landed, and dropped entries as do-not-do', () => {
    const text = formatTaskListForAgent([
      task('Ch 1 tense', 'done', { evidence: ['01: "goes" → "went"'] }),
      task('Ch 1 verbs', 'done'),
      task('Ch 2 train', 'in-progress'),
      task('Ch 2 pussy protocol', 'dropped', { createdBy: 'author', note: 'chapter 3 onward only' }),
      task('Ch 3 dream', 'open'),
    ], true);
    expect(text).toContain('1. [x] Ch 1 tense — done; landed: 01: "goes" → "went"');
    expect(text).toContain('2. [x] Ch 1 verbs — marked done, but no change was recorded');
    expect(text).toContain('3. [>] Ch 2 train — in progress');
    expect(text).toContain('4. [-] Ch 2 pussy protocol — dropped by the author (chapter 3 onward only); do not do it');
    expect(text).toContain('5. [ ] Ch 3 dream');
    expect(text).toContain('TaskAdd');
    expect(text).toContain('then tell the author the list is ready and stop');
    expect(text).toContain('never write a whole chapter back unless the author asks for a full rewrite');
  });

  it('leaves out the tool instructions where the agent has no task tools', () => {
    expect(formatTaskListForAgent([], false)).not.toContain('TaskAdd');
  });
});
