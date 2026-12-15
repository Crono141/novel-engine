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

function memoryHost(): ChatTaskHost & { tasks: ChatTask[] } {
  const tasks: ChatTask[] = [];
  const make = (text: string, createdBy: ChatTask['createdBy']): ChatTask => ({
    id: `t${tasks.length + 1}`, conversationId: 'c', position: tasks.length + 1, text, status: 'open', createdBy,
    note: null, evidence: [], createdAt: '', updatedAt: '',
  });
  return {
    tasks,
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

  it('a done entry carries the edits that landed since the last one was marked done', async () => {
    await call('TaskAdd', { items: ['tense', 'verbs'] });
    executor = new ToolExecutor(dir, [], host); // the author's go-ahead: a new reply
    await call('TaskUpdate', { task: 1, status: 'in-progress' });
    await call('Edit', { file_path: CHAPTER, old_string: 'goes gray', new_string: 'went gray' });
    const first = await call('TaskUpdate', { task: 1, status: 'done' });
    expect(first.content).toContain('Entry 1 is done. Landed: 01-start: "goes gray" → "went gray"');
    expect(host.tasks[0].evidence).toEqual(['01-start: "goes gray" → "went gray"']);

    // Nothing landed since: "done" is recorded as done without a change, and the agent is told so.
    const second = await call('TaskUpdate', { task: 2, status: 'done' });
    expect(second.content).toContain('no edit has landed since the last entry was marked done');
    expect(host.tasks[1]).toMatchObject({ status: 'done', evidence: [] });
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

  it('a reply that listed the plan makes no edits: they wait for the go-ahead', async () => {
    await call('TaskAdd', { items: ['Ch 1: goes → went'] });
    const edit = await call('Edit', { file_path: CHAPTER, old_string: 'goes gray', new_string: 'went gray' });
    expect(edit.isError).toBe(true);
    expect(edit.content).toContain('wait for their go-ahead');
    expect(await fs.readFile(path.join(dir, CHAPTER), 'utf-8')).toContain('goes gray');
    expect(executor.record()).toEqual([]);
  });
});

describe('whole-chapter rewrites on the author\'s turns', () => {
  it('are refused for an existing chapter, pointing to Edit, and recorded as not made', async () => {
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
    expect((await call('Write', { file_path: CHAPTER, content: 'Rewritten.' })).isError).toBe(false);
    executor = new ToolExecutor(dir, [], host);
    expect((await call('Write', { file_path: 'chapters/02-next/draft.md', content: 'New chapter.' })).isError).toBe(false);
    executor = new ToolExecutor(dir);
    expect((await call('Write', { file_path: CHAPTER, content: 'Pipeline step.' })).isError).toBe(false);
  });

  it("reads a rewrite request in the author's words", () => {
    expect(asksForRewrite('Rewrite chapter 3 from the bathroom on.')).toBe(true);
    expect(asksForRewrite('Can you redraft the ending?')).toBe(true);
    expect(asksForRewrite('Start over on the train scene.')).toBe(true);
    expect(asksForRewrite('We need to apply some spit and polish to the manuscript.')).toBe(false);
  });
});
