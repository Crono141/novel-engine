import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ChatTask, ChatTaskHost } from '@domain/chatTasks';
import { TASK_FIRST, ToolExecutor, autoTaskText } from './ToolExecutor';
import { EditCheck } from './EditCheck';
import { REWRITE_REFUSED_REASON, formatChangeRecord } from '@domain/changeRecord';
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

  it('done entries carry the changes made for them', async () => {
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

  it('a done before anything landed keeps the entry in progress, and the change sent after it still counts for it', async () => {
    await call('TaskAdd', { items: ['tense'] });
    const early = await call('TaskUpdate', { task: 1, status: 'done' });
    expect(early.isError).toBe(true);
    expect(early.content).toContain('Entry 1 stays in progress: no change has landed for it yet');
    expect(host.tasks[0].status).toBe('in-progress');
    await call('Edit', { file_path: CHAPTER, old_string: 'goes gray', new_string: 'went gray' });
    const done = await call('TaskUpdate', { task: 1, status: 'done' });
    expect(done.content).toContain('Landed: 01-start: "goes gray" → "went gray"');
    expect(host.tasks[0]).toMatchObject({ status: 'done', evidence: ['01-start: "goes gray" → "went gray"'] });
  });

  it('an entry that needs no change is done with a note saying why', async () => {
    await call('TaskAdd', { items: ['check the tense'] });
    const result = await call('TaskUpdate', { task: 1, status: 'done', note: 'already past tense' });
    expect(result.content).toContain('Entry 1 is done with no change (already past tense)');
    expect(host.tasks[0]).toMatchObject({ status: 'done', evidence: [], note: 'already past tense' });
  });

  it("a change made for an entry that didn't land keeps it in progress until it is made", async () => {
    await call('TaskAdd', { items: ['rename Hana'] });
    await call('TaskUpdate', { task: 1, status: 'in-progress' });
    await call('Edit', { file_path: CHAPTER, old_string: 'Heads turned.', new_string: 'Heads snapped.' });
    await call('Edit', { file_path: CHAPTER, old_string: 'Pale skin that goes grey.', new_string: 'Pale skin that went gray.' });
    const refused = await call('TaskUpdate', { task: 1, status: 'done' });
    expect(refused.isError).toBe(true);
    expect(refused.content).toContain('Entry 1 stays in progress: a change made for it didn\'t land');
    expect(refused.content).toContain('replacing "Pale skin that goes grey."');
    expect(host.tasks[0].status).toBe('in-progress');

    await call('Edit', { file_path: CHAPTER, old_string: 'Pale skin that goes gray.', new_string: 'Pale skin that went gray.' });
    const done = await call('TaskUpdate', { task: 1, status: 'done' });
    expect(done.isError).toBe(false);
    expect(host.tasks[0].evidence).toHaveLength(2);
    expect(host.tasks[0].note).toBeNull();
  });

  it("is held only once: a second done is taken, with what didn't land noted for the author", async () => {
    await call('TaskAdd', { items: ['rename Hana'] });
    await call('TaskUpdate', { task: 1, status: 'in-progress' });
    await call('Edit', { file_path: CHAPTER, old_string: 'The Diver', new_string: 'The Enabler' });
    expect((await call('TaskUpdate', { task: 1, status: 'done' })).isError).toBe(true);
    const again = await call('TaskUpdate', { task: 1, status: 'done' });
    expect(again.isError).toBe(false);
    expect(again.content).toContain("The list notes for the author what didn't land");
    expect(host.tasks[0].status).toBe('done');
    expect(host.tasks[0].note).toContain(`didn't land: \`${CHAPTER}\` replacing "The Diver"`);
  });

  it("a retry that lands after the model moved on to the next entry counts for the entry it was made for", async () => {
    await fs.writeFile(path.join(dir, 'bible.md'), '- **Role:** The Clinical Witness → **The Diver**. Daughter of a doctor.\n', 'utf-8');
    await call('TaskAdd', { items: ['Hana is the Enabler', 'Passenger and Driver, never Pilot'] });
    await call('TaskUpdate', { task: 1, status: 'in-progress' });
    // First try leaves off the "- **" markup, so it isn't found.
    await call('Edit', { file_path: 'bible.md', old_string: 'Role: The Clinical Witness → **The Diver**. Daughter of a doctor.', new_string: 'Role: The Clinical Witness → **The Enabler**. Daughter of a doctor.' });
    expect((await call('TaskUpdate', { task: 1, status: 'done' })).isError).toBe(true);
    await call('TaskUpdate', { task: 2, status: 'in-progress' });
    await call('Edit', { file_path: 'bible.md', old_string: '- **Role:** The Clinical Witness → **The Diver**.', new_string: '- **Role:** The Clinical Witness → **The Enabler**.' });
    const first = await call('TaskUpdate', { task: 1, status: 'done' });
    expect(first.content).toContain('Entry 1 is done. Landed: bible.md');
    expect(host.tasks[0].note).toBeNull();
    expect((await call('TaskUpdate', { task: 2, status: 'done', note: 'already Passenger and Driver' })).isError).toBe(false);
    expect(host.tasks[1]).toMatchObject({ status: 'done', evidence: [] });
  });

  it('a done with a note is taken at once, even when its change failed (no longer needed)', async () => {
    await call('TaskAdd', { items: ['rename Hana'] });
    await call('TaskUpdate', { task: 1, status: 'in-progress' });
    await call('Edit', { file_path: CHAPTER, old_string: 'The Diver', new_string: 'The Enabler' });
    const result = await call('TaskUpdate', { task: 1, status: 'done', note: 'the bible already says The Enabler' });
    expect(result.isError).toBe(false);
    expect(host.tasks[0].note).toMatch(/^the bible already says The Enabler — didn't land: /);
  });

  it('matches an old_string that has LaTeX arrows where the file has plain ones', async () => {
    await fs.writeFile(path.join(dir, 'source.md'), '- **Role:** The Clinical Witness → **The Diver**. Daughter of a doctor.\n', 'utf-8');
    await call('TaskAdd', { items: ['Hana is the Enabler'] });
    await call('TaskUpdate', { task: 1, status: 'in-progress' });
    const result = await call('Edit', {
      file_path: 'source.md',
      old_string: '- **Role:** The Clinical Witness $\\rightarrow$ **The Diver**.',
      new_string: '- **Role:** The Clinical Witness $\\rightarrow$ **The Enabler**.',
    });
    expect(result.isError).toBe(false);
    expect(result.content).toContain('old_string had LaTeX symbols');
    expect(await fs.readFile(path.join(dir, 'source.md'), 'utf-8')).toBe('- **Role:** The Clinical Witness → **The Enabler**. Daughter of a doctor.\n');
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
    await call('TaskAdd', { items: ['tense'] });
    const result = await call('Edit', { file_path: CHAPTER, old_string: 'goes gray', new_string: 'went gray' });
    expect(result.content).toContain('Calls run in the order you send them');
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

describe('a change made with no entry in progress', () => {
  it('lands, and the app adds an entry for it, done with what landed', async () => {
    host.add(['old request']);
    host.tasks[0].status = 'done';
    const result = await call('Edit', { file_path: CHAPTER, old_string: 'goes gray', new_string: 'went gray' });
    expect(result.isError).toBe(false);
    expect(await fs.readFile(path.join(dir, CHAPTER), 'utf-8')).toContain('went gray');
    expect(host.archivedCount).toBe(1); // a new request: the finished list moved to Earlier
    expect(host.tasks).toHaveLength(1);
    expect(host.tasks[0]).toMatchObject({ text: 'Ch 1: change "goes gray"', status: 'done', evidence: ['01-start: "goes gray" → "went gray"'] });
    expect(result.content).toContain('the app added entry 1 "Ch 1: change "goes gray"" for this change and marked it done');
    expect(executor.openEntries()).toEqual([]);

    // The next one gets its own entry; the list isn't started over within the reply.
    await call('Edit', { file_path: CHAPTER, old_string: 'Heads turned', new_string: 'Heads snapped' });
    expect(host.tasks.map((t) => [t.text, t.status])).toEqual([
      ['Ch 1: change "goes gray"', 'done'],
      ['Ch 1: change "Heads turned"', 'done'],
    ]);
    expect(host.archivedCount).toBe(1);
  });

  it("a change that didn't land adds nothing", async () => {
    const result = await call('Edit', { file_path: CHAPTER, old_string: 'not in the file', new_string: 'x' });
    expect(result.isError).toBe(true);
    expect(host.tasks).toEqual([]);
  });

  it('a refused whole-chapter rewrite adds nothing', async () => {
    await call('Write', { file_path: CHAPTER, content: 'All new.' });
    expect(host.tasks).toEqual([]);
  });

  it('starts the next entry this reply added but did not start', async () => {
    await call('TaskAdd', { items: ['tense', 'verbs'] });
    const result = await call('Edit', { file_path: CHAPTER, old_string: 'goes gray', new_string: 'went gray' });
    expect(result.content).toContain('the app started entry 1 "tense" for this change');
    expect(host.tasks.map((t) => t.status)).toEqual(['in-progress', 'open']);
    const done = await call('TaskUpdate', { task: 1, status: 'done' });
    expect(done.content).toContain('Landed: 01-start: "goes gray" → "went gray"');
  });

  it("doesn't pick up an open entry left from an earlier request", async () => {
    host.add(['Ch 9: something from yesterday']);
    await call('Edit', { file_path: CHAPTER, old_string: 'goes gray', new_string: 'went gray' });
    expect(host.tasks.map((t) => [t.text, t.status])).toEqual([
      ['Ch 9: something from yesterday', 'open'],
      ['Ch 1: change "goes gray"', 'done'],
    ]);
  });

  it('Edit and Write say the task step comes first, only with a task list', () => {
    const described = (e: ToolExecutor, name: string) => e.toolDefinitions().find((t) => t.function.name === name)?.function.description ?? '';
    expect(described(executor, 'Edit')).toContain(TASK_FIRST);
    expect(described(executor, 'Write')).toContain(TASK_FIRST);
    expect(described(executor, 'Read')).not.toContain(TASK_FIRST);
    expect(described(new ToolExecutor(dir), 'Edit')).not.toContain(TASK_FIRST);
  });

  it('names the entry after the change', () => {
    expect(autoTaskText('Edit', { file_path: 'chapters/03-saturation/draft.md', old_string: 'She  lay\non the tile' })).toBe('Ch 3: change "She lay on the tile"');
    expect(autoTaskText('Write', { file_path: 'chapters/04-return/draft.md' })).toBe('Ch 4: write the chapter');
    expect(autoTaskText('Write', { file_path: 'source/story-bible.md' })).toBe('Write source/story-bible.md');
    expect(autoTaskText('Edit', { file_path: './source/story-bible.md' })).toBe('Edit source/story-bible.md');
  });
});

describe('Write with append', () => {
  it('adds to the end of a chapter (even one that exists, with a task list) and records what was added', async () => {
    await call('TaskAdd', { items: ['next scene'] });
    await call('TaskUpdate', { task: 1, status: 'in-progress' });
    const result = await call('Write', { file_path: CHAPTER, content: '\n\nThe next scene starts here.\n', append: true });
    expect(result.isError).toBe(false);
    expect(result.content).toContain('Added 5 words to the end of chapters/01-start/draft.md (now 12 words)');
    expect(await fs.readFile(path.join(dir, CHAPTER), 'utf-8')).toBe('Pale skin that goes gray.\n\nHeads turned.\n\nThe next scene starts here.\n');
    expect(formatChangeRecord(executor.record())).toContain('`chapters/01-start/draft.md`: added to (5 words)');
    expect(host.tasks[0].status).toBe('in-progress');
  });

  it('creates the file when it does not exist yet', async () => {
    executor = new ToolExecutor(dir);
    await call('Write', { file_path: 'chapters/02-next/draft.md', content: 'Opening scene.', append: true });
    expect(await fs.readFile(path.join(dir, 'chapters/02-next/draft.md'), 'utf-8')).toBe('Opening scene.\n');
  });

  it("won't append to JSON", async () => {
    executor = new ToolExecutor(dir);
    const result = await call('Write', { file_path: 'about.json', content: '{}', append: true });
    expect(result.isError).toBe(true);
  });
});

describe('garbled file paths', () => {
  it('refuses a path with tool-call text in it, saving nothing, and records it as garbled', async () => {
    executor = new ToolExecutor(dir);
    const bad = 'chapters/01-start/draft.md}<tool_call|><|tool_call>call:Write{append:true,content:';
    const result = await call('Write', { file_path: bad, content: 'The morning lessons were an exercise in endurance.' });
    expect(result.isError).toBe(true);
    expect(result.content).toContain('came through garbled');
    expect(await fs.readdir(path.join(dir, 'chapters/01-start'))).toEqual(['draft.md']);
    expect(formatChangeRecord(executor.record())).toContain('(the tool call came through garbled)');
  });

  it('drops stray spaces and line breaks around a name', async () => {
    executor = new ToolExecutor(dir);
    await fs.mkdir(path.join(dir, 'source'), { recursive: true });
    await call('Write', { file_path: 'source/motif-ledger.json\n    ', content: '{}' });
    expect(await fs.readdir(path.join(dir, 'source'))).toEqual(['motif-ledger.json']);
  });
});

describe('edit-only (the style check fix-up)', () => {
  it('refuses to write an existing chapter back whole, without a task list, and still allows Edit', async () => {
    executor = new ToolExecutor(dir, [], undefined, { editOnly: true });
    const refused = await call('Write', { file_path: CHAPTER, content: 'Shorter.' });
    expect(refused.isError).toBe(true);
    expect(refused.content).toContain('Change an existing chapter with Edit');
    expect(await fs.readFile(path.join(dir, CHAPTER), 'utf-8')).toContain('Pale skin that goes gray.');
    const edited = await call('Edit', { file_path: CHAPTER, old_string: 'goes gray', new_string: 'went gray' });
    expect(edited.isError).toBe(false);
  });

  it('is off by default without a task list (Auto Draft writes chapters whole)', async () => {
    executor = new ToolExecutor(dir);
    expect((await call('Write', { file_path: CHAPTER, content: 'New draft.' })).isError).toBe(false);
  });
});
