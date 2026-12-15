import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ChatTask, ChatTaskHost } from '@domain/chatTasks';
import { ToolExecutor } from './ToolExecutor';
import { EditCheck } from './EditCheck';
import { REWRITE_REFUSED_REASON } from '@domain/changeRecord';
import { asksForRewrite } from '@domain/chatTasks';
import { OLLAMA_TOOLS } from './tools';

const CHAPTER = 'chapters/01-start/draft.md';

function memoryHost(): ChatTaskHost & { tasks: ChatTask[]; archivedCount: number } {
  const tasks: ChatTask[] = [];
  const make = (text: string, createdBy: ChatTask['createdBy']): ChatTask => ({
    id: `t${tasks.length + 1}`, conversationId: 'c', position: tasks.length + 1, text, status: 'open', createdBy,
    note: null, evidence: [], archived: false, createdAt: '', updatedAt: '',
  });
  return {
    tasks,
    archivedCount: 0,
    startNewList() {
      for (let i = tasks.length - 1; i >= 0; i--) {
        if (tasks[i].status === 'done' || tasks[i].status === 'dropped') {
          tasks.splice(i, 1);
          this.archivedCount++;
        }
      }
    },
    list: () => tasks,
    add: (texts) => texts.map((t) => { const task = make(t, 'agent'); tasks.push(task); return task; }),
    update: (n, change) => {
      const task = tasks[n - 1];
      if (!task) return null;
      Object.assign(task, { status: change.status }, change.note !== undefined ? { note: change.note } : {}, change.evidence !== undefined ? { evidence: change.evidence } : {});
      return task;
    },
  };
}

let dir: string;
let host: ReturnType<typeof memoryHost>;
let executor: ToolExecutor;
const call = (name: string, args: Record<string, unknown>) => executor.execute({ function: { name, arguments: args } });

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ne-tasks-'));
  await fs.mkdir(path.join(dir, 'chapters/01-start'), { recursive: true });
  await fs.writeFile(path.join(dir, CHAPTER), 'Pale skin that goes gray.\n\nHeads turned.\n', 'utf-8');
  host = memoryHost();
  executor = new ToolExecutor(dir, [], host);
});

afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true });
});

describe('task tools', () => {
  it('are offered only with a task list', () => {
    expect(executor.toolDefinitions().map((t) => t.function.name)).toEqual([...OLLAMA_TOOLS.map((t) => t.function.name), 'TaskAdd', 'TaskUpdate']);
    expect(new ToolExecutor(dir).toolDefinitions()).toBe(OLLAMA_TOOLS);
  });

  it('adds entries and shows the list back', async () => {
    const result = await call('TaskAdd', { items: ['1. Ch 1: goes → went', '- Ch 1: turned → snapped'] });
    expect(result.isError).toBe(false);
    expect(result.content).toContain('1. [ ] Ch 1: goes → went\n2. [ ] Ch 1: turned → snapped');
  });

  it('every change needs an entry in progress; done entries carry the changes made for them', async () => {
    const refused = await call('Edit', { file_path: CHAPTER, old_string: 'goes gray', new_string: 'went gray' });
    expect(refused.isError).toBe(true);
    expect(refused.content).toContain('no entry on the task list is in progress');
    expect(await fs.readFile(path.join(dir, CHAPTER), 'utf-8')).toContain('goes gray');

    await call('TaskAdd', { items: ['tense', 'verbs'] });
    await call('TaskUpdate', { task: 1, status: 'in-progress' });
    await call('Edit', { file_path: CHAPTER, old_string: 'goes gray', new_string: 'went gray' });
    await call('TaskUpdate', { task: 2, status: 'in-progress' });
    await call('Edit', { file_path: CHAPTER, old_string: 'Heads turned', new_string: 'Heads snapped' });
    const first = await call('TaskUpdate', { task: 1, status: 'done' });
    expect(first.content).toContain('Entry 1 is done. Landed: 01-start: "goes gray" → "went gray"');
    expect(first.content).toContain('The task list now:');
    await call('TaskUpdate', { task: 2, status: 'done' });
    expect(host.tasks.map((t) => t.evidence)).toEqual([['01-start: "goes gray" → "went gray"'], ['01-start: "Heads turned" → "Heads snapped"']]);
  });

  it('a done with nothing made for it says so', async () => {
    await call('TaskAdd', { items: ['tense'] });
    const result = await call('TaskUpdate', { task: 1, status: 'done' });
    expect(result.content).toContain('no change has landed for it');
    expect(host.tasks[0]).toMatchObject({ status: 'done', evidence: [] });
  });

  it("shows the author's mid-reply changes to the list when an entry changes state", async () => {
    await call('TaskAdd', { items: ['one', 'two'] });
    host.tasks[1].status = 'dropped'; // the author crosses out entry 2 while the reply runs
    const result = await call('TaskUpdate', { task: 1, status: 'in-progress' });
    expect(result.content).toContain('2. [-] two');
    expect(result.content).toContain('crossed out by the author: skip them');
  });

  it('an entry left in progress keeps what landed for it, and carries it into its later "done"', async () => {
    await call('TaskAdd', { items: ['tense'] });
    await call('TaskUpdate', { task: 1, status: 'in-progress' });
    await call('Edit', { file_path: CHAPTER, old_string: 'goes gray', new_string: 'went gray' });
    expect(executor.openEntries()).toEqual([{ number: 1, text: 'tense', started: true }]);
    executor.recordProgress(); // the reply ends with it still in progress
    expect(host.tasks[0]).toMatchObject({ status: 'in-progress', evidence: ['01-start: "goes gray" → "went gray"'] });

    executor = new ToolExecutor(dir, [], host); // next reply
    await call('Edit', { file_path: CHAPTER, old_string: 'Heads turned', new_string: 'Heads snapped' });
    await call('TaskUpdate', { task: 1, status: 'done' });
    expect(host.tasks[0].evidence).toEqual(['01-start: "goes gray" → "went gray"', '01-start: "Heads turned" → "Heads snapped"']);
  });

  it('a new request\'s list moves finished entries out; adding mid-run does not', async () => {
    await call('TaskAdd', { items: ['old'] });
    host.tasks[0].status = 'done';
    executor = new ToolExecutor(dir, [], host); // a new request
    await call('TaskAdd', { items: ['new A'] });
    expect(host.archivedCount).toBe(1);
    expect(host.tasks.map((t) => t.text)).toEqual(['new A']);

    await call('TaskUpdate', { task: 1, status: 'in-progress' });
    await call('Edit', { file_path: CHAPTER, old_string: 'goes gray', new_string: 'went gray' });
    await call('TaskUpdate', { task: 1, status: 'done' });
    await call('TaskAdd', { items: ['found while working'] }); // mid-run: the done entry stays
    expect(host.archivedCount).toBe(1);
    expect(host.tasks.map((t) => t.text)).toEqual(['new A', 'found while working']);
  });

  it('marking a done entry done again changes nothing, and keeps what landed', async () => {
    await call('TaskAdd', { items: ['tense'] });
    await call('TaskUpdate', { task: 1, status: 'in-progress' });
    await call('Edit', { file_path: CHAPTER, old_string: 'goes gray', new_string: 'went gray' });
    await call('TaskUpdate', { task: 1, status: 'done' });
    const again = await call('TaskUpdate', { task: 1, status: 'done' });
    expect(again.content).toContain('already done');
    expect(host.tasks[0].evidence).toEqual(['01-start: "goes gray" → "went gray"']);
  });

  it('counts entries it added but never started as unfinished, and leaves the author\'s own alone', async () => {
    host.add(['author idea']); // stands in for an entry the author added earlier
    host.tasks[0].createdBy = 'author';
    executor = new ToolExecutor(dir, [], host);
    await call('TaskUpdate', { task: 1, status: 'open' }); // working the existing list: no new list
    await call('TaskAdd', { items: ['Ch 3: shiver', 'Ch 3: curl'] });
    await call('TaskUpdate', { task: 2, status: 'in-progress' });
    expect(executor.openEntries()).toEqual([
      { number: 2, text: 'Ch 3: shiver', started: true },
      { number: 3, text: 'Ch 3: curl', started: false },
    ]);
  });

  it('explains that calls run in order when an edit comes before its entry is in progress', async () => {
    const refused = await call('Edit', { file_path: CHAPTER, old_string: 'goes gray', new_string: 'went gray' });
    expect(refused.content).toContain('Calls run in the order you send them');
  });

  it("refuses to drop (the author's call), unknown entries, and dropped ones", async () => {
    await call('TaskAdd', { items: ['one'] });
    expect((await call('TaskUpdate', { task: 1, status: 'dropped' })).content).toContain('Only the author can drop');
    expect((await call('TaskUpdate', { task: 4, status: 'done' })).content).toContain('There is no entry 4');
    host.tasks[0].status = 'dropped';
    expect((await call('TaskUpdate', { task: 1, status: 'done' })).content).toContain('dropped by the author');
  });

  it('is an unknown tool without a task list', async () => {
    executor = new ToolExecutor(dir);
    expect((await call('TaskAdd', { items: ['x'] })).content).toBe('Unknown tool: TaskAdd');
  });

});

describe('whole-chapter rewrites on the author\'s turns', () => {
  const startTask = async () => {
    await call('TaskAdd', { items: ['work'] });
    await call('TaskUpdate', { task: host.tasks.length, status: 'in-progress' });
  };

  it('are refused for an existing chapter, pointing to Edit, and recorded as not made', async () => {
    await startTask();
    const result = await call('Write', { file_path: CHAPTER, content: 'All new.' });
    expect(result.isError).toBe(true);
    expect(result.content).toContain('Change an existing chapter with Edit');
    expect(await fs.readFile(path.join(dir, CHAPTER), 'utf-8')).toContain('goes gray');
    expect(executor.record()).toEqual([{ kind: 'failed', path: CHAPTER, tool: 'Write', reason: REWRITE_REFUSED_REASON }]);
    // Not something the end-of-reply check sends the agent back to retry.
    expect(await new EditCheck(() => executor.record()).next()).toBeNull();
  });

  it('are allowed when the author asked for a rewrite, for a new chapter, and outside the author\'s turns', async () => {
    executor = new ToolExecutor(dir, [], host, { allowChapterRewrite: true });
    await startTask();
    expect((await call('Write', { file_path: CHAPTER, content: 'Rewritten.' })).isError).toBe(false);
    executor = new ToolExecutor(dir, [], host);
    expect((await call('Write', { file_path: 'chapters/02-next/draft.md', content: 'New chapter.' })).isError).toBe(false);
    executor = new ToolExecutor(dir);
    expect((await call('Write', { file_path: CHAPTER, content: 'Pipeline step.' })).isError).toBe(false);
  });

  it("reads a rewrite request in the author's words", () => {
    expect(asksForRewrite('Rewrite chapter 3 from the bathroom on.')).toBe(true);
    expect(asksForRewrite('Can you redraft the ending?')).toBe(true);
    expect(asksForRewrite('Rewrite the whole chapter, it isn\'t working.')).toBe(true);
    expect(asksForRewrite('Write chapter 2 from scratch.')).toBe(true);
    expect(asksForRewrite('We need to apply some spit and polish to the manuscript.')).toBe(false);
    expect(asksForRewrite('Rewrite the awkward sentences in chapter 2.')).toBe(false);
  });

  it("records a garbled call's failure readably", async () => {
    await call('TaskAdd', { items: ['work'] });
    await call('TaskUpdate', { task: 1, status: 'in-progress' });
    await call('Write', { file_path: `chapters/03/draft.md}<tool_call|><|channel>thought\n${'x'.repeat(300)}`, content: 'y' });
    const [failure] = executor.record();
    expect(failure).toMatchObject({ kind: 'failed', path: '(a garbled tool call)', tool: 'Write' });
  });
});
