import { describe, expect, it } from 'vitest';
import { formatTaskListForAgent, type ChatTask } from './chatTasks';

const task = (text: string, status: ChatTask['status'], extra: Partial<ChatTask> = {}): ChatTask => ({
  id: text, conversationId: 'c', position: 1, text, status, createdBy: 'agent', note: null, evidence: [], archived: false, createdAt: '', updatedAt: '', ...extra,
});

describe('formatTaskListForAgent', () => {
  it('shows each entry with its number and state, and dropped entries as do-not-do', () => {
    const text = formatTaskListForAgent([
      task('Ch 1 tense', 'done', { evidence: ['01: "goes" → "went"'] }),
      task('Ch 1 verbs', 'done'),
      task('Ch 2 train', 'in-progress'),
      task('Ch 2 pussy protocol', 'dropped', { createdBy: 'author', note: 'chapter 3 onward only' }),
      task('Ch 3 dream', 'open'),
    ], true);
    expect(text).toMatch(/^1\. \[x\] Ch 1 tense — done$/m);
    expect(text).toContain('2. [x] Ch 1 verbs — marked done, but no change was recorded');
    expect(text).toContain('3. [>] Ch 2 train — in progress');
    expect(text).toContain('4. [-] Ch 2 pussy protocol — dropped by the author (chapter 3 onward only); do not do it');
    expect(text).toContain('5. [ ] Ch 3 dream');
    expect(text).toContain('TaskAdd');
    expect(text).toContain('leave the list and the files alone');
    expect(text).toContain('first put the steps on the list with TaskAdd');
    expect(text).toContain('Every change belongs to an entry in progress');
    expect(text).toContain('never write a whole chapter back unless the author asks for a full rewrite');
  });

  it('leaves out the tool instructions where the agent has no task tools', () => {
    expect(formatTaskListForAgent([], false)).not.toContain('TaskAdd');
  });
});

describe('a long task list', () => {
  it('sums up older done entries so the list stays short', () => {
    const tasks = Array.from({ length: 20 }, (_, i) => task(`entry ${i + 1}`, i < 18 ? 'done' : 'open'));
    const text = formatTaskListForAgent(tasks, true);
    expect(text).toContain('(6 earlier entries are done and not shown: 1, 2, 3, 4, 5, 6.)');
    expect(text).not.toMatch(/^1\. \[x\]/m);
    expect(text).toContain('7. [x] entry 7');
    expect(text).toContain('20. [ ] entry 20');
  });
});

describe('what landed, in the agent\'s copy', () => {
  it('lists the first three changes so far for an entry in progress, and counts the rest', () => {
    const text = formatTaskListForAgent([task('Ch 1 polish', 'in-progress', { evidence: ['a', 'b', 'c', 'd', 'e'] })], true);
    expect(text).toContain('1. [>] Ch 1 polish — in progress; landed so far: a; b; c (+2 more)');
  });

  it("keeps a done entry short: the agent's own note, not the app's list of what didn't land", () => {
    const text = formatTaskListForAgent([
      task('Ch 4 scent', 'done', { evidence: ['a'], note: 'kept the pear' + " — didn't land: `chapters/04/draft.md` replacing \"x — y\" (the text it replaces wasn't found in the file)" }),
      task('Ch 4 seating', 'done', { evidence: ['b'], note: "didn't land: `chapters/04/draft.md` replacing \"z\" (the text it replaces wasn't found in the file)" }),
    ], true);
    expect(text).toContain('1. [x] Ch 4 scent — done (note: kept the pear)\n');
    expect(text).toMatch(/^2\. \[x\] Ch 4 seating — done$/m);
    expect(text).not.toContain("didn't land");
  });
});
