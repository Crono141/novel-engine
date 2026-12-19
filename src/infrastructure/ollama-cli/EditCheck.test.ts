import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { EditCheck, MAX_EDIT_CHECK_ROUNDS } from './EditCheck';
import { ToolExecutor } from './ToolExecutor';

const CHAPTER = 'chapters/01-start/draft.md';
const ORIGINAL = [
  '"Like they had always been that way."',
  '',
  '"My mother is a doctor," Hana said.',
  '',
  '"Not yet," I said.',
  '',
].join('\n');

let dir: string;
let executor: ToolExecutor;
let check: EditCheck;

async function edit(oldString: string, newString: string) {
  const call = { function: { name: 'Edit', arguments: { file_path: CHAPTER, old_string: oldString, new_string: newString } } };
  return executor.execute(call);
}

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ne-edit-check-'));
  await fs.mkdir(path.join(dir, 'chapters/01-start'), { recursive: true });
  await fs.writeFile(path.join(dir, CHAPTER), ORIGINAL, 'utf-8');
  executor = new ToolExecutor(dir);
  check = new EditCheck(() => executor.record());
});

afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true });
});

describe('EditCheck', () => {
  it('stays out of a reply whose edits all landed, or that made none', async () => {
    check.noteText('Here is what I would change in the train scene. Applying the overhaul now…');
    expect(await check.next()).toBeNull(); // words alone are never a job list

    await edit('"Not yet," I said.', '"Not yet," I whispered.');
    check.noteText('Done.');
    expect(await check.next()).toBeNull();
  });

  it('sends the agent back for exactly the edits that failed, and nothing else', async () => {
    await edit('"Not yet," I said.', '"Not yet," I whispered.');
    await edit('Hana said gently.', 'Hana said quietly.');
    check.noteText('All the changes are in.');

    const message = await check.next();
    expect(message).toContain('One change you tried in this reply did not change the file');
    expect(message).toContain('replacing "Hana said gently."');
    expect(message).toContain("the text it replaces wasn't found in the file");
    expect(message).not.toContain('whispered'); // the edit that landed isn't mentioned
    expect(message).toContain('Make no other changes');
    expect(message).toContain('Every other change you made in this reply landed: do not redo it');
  });

  it('a failed edit retried successfully in the same reply needs no check', async () => {
    await edit('Hana said gently.', 'Hana said quietly.');
    await edit('Hana said.', 'Hana said quietly.');
    check.noteText('Fixed.');
    expect(await check.next()).toBeNull();
  });

  it('stops once the retry lands, or when the agent makes no new attempt', async () => {
    await edit('Hana said gently.', 'Hana said quietly.');
    expect(await check.next()).not.toBeNull();
    await edit('Hana said.', 'Hana said quietly.');
    check.noteText('All the changes are in the chapter now.');
    expect(await check.next()).toBeNull();

    executor = new ToolExecutor(dir);
    check = new EditCheck(() => executor.record());
    await edit('No such line.', 'Anything.');
    expect(await check.next()).not.toBeNull();
    check.noteText("I couldn't find that line.");
    expect(await check.next()).toBeNull(); // same failure, no new try: it has stopped
  });

  it('goes back when a tool call came out as text and never ran', async () => {
    check.noteText('Applying it now. <|tool_call>call:Edit{file_path:<|"|>chapters/01-start/draft.md<|"|>}<tool_call|>');
    const message = await check.next();
    expect(message).toContain('tool call written out as text');
  });

  it(`gives up after ${MAX_EDIT_CHECK_ROUNDS} checks, so a confused model cannot loop forever`, async () => {
    for (let i = 0; i < MAX_EDIT_CHECK_ROUNDS; i++) {
      await edit(`Missing line ${i}.`, 'Anything.');
      expect(await check.next()).not.toBeNull();
    }
    await edit('Missing line again.', 'Anything.');
    expect(await check.next()).toBeNull();
  });
});

describe('EditCheck and task-list entries left in progress', () => {
  it('asks once to close out entries still in progress when the reply would end', async () => {
    let open = [{ number: 4, text: 'Ch 3: Trim the thesis statement ending' }];
    check = new EditCheck(() => executor.record(), () => open);
    check.noteText('All the polish is done.');
    const first = await check.next();
    expect(first).toContain('entry 4 ("Ch 3: Trim the thesis statement ending") is still marked in progress');
    expect(first).toContain('mark it done with TaskUpdate');
    expect(await check.next()).toBeNull(); // once only
    open = [];
  });

  it('adds the reminder to a check for failed edits', async () => {
    check = new EditCheck(() => executor.record(), () => [{ number: 2, text: 'tense' }]);
    await edit('Not in the file.', 'x');
    const message = await check.next();
    expect(message).toContain('did not change the file');
    expect(message).toContain('entry 2 ("tense") is still marked in progress');
  });

  it('asks the agent to work entries it added but never started', async () => {
    check = new EditCheck(() => executor.record(), () => [{ number: 9, text: 'Ch 3: shiver', started: false }]);
    const message = await check.next();
    expect(message).toContain('You added entry 9 ("Ch 3: shiver") in this reply but haven\'t started it');
    expect(message).toContain('or tell the author why you are leaving them');
  });

  it('says nothing when no entry is left in progress', async () => {
    check = new EditCheck(() => executor.record(), () => []);
    expect(await check.next()).toBeNull();
  });
});

describe('ToolExecutor in prose files', () => {
  it('turns LaTeX symbols into plain characters and tells the model', async () => {
    const result = await executor.execute({
      function: { name: 'Edit', arguments: { file_path: CHAPTER, old_string: '"Not yet," I said.', new_string: '*Sora: Hunger $\\rightarrow$ Action.*' } },
    });
    expect(await fs.readFile(path.join(dir, CHAPTER), 'utf-8')).toContain('*Sora: Hunger → Action.*');
    expect(result.content).toContain('never LaTeX');
  });

  it('leaves dollar amounts alone', async () => {
    await executor.execute({
      function: { name: 'Edit', arguments: { file_path: CHAPTER, old_string: '"Not yet," I said.', new_string: 'It cost $5 and $10.' } },
    });
    expect(await fs.readFile(path.join(dir, CHAPTER), 'utf-8')).toContain('It cost $5 and $10.');
  });

  it('records what each change did, and what changed nothing', async () => {
    await edit('"Not yet," I said.', '"Not yet," I whispered.');
    await edit('Hana said gently.', 'Hana said quietly.');
    await executor.execute({ function: { name: 'Write', arguments: { file_path: 'source/notes.md', content: 'three short words' } } });
    expect(executor.record()).toEqual([
      { kind: 'edit', path: CHAPTER, before: '"Not yet," I said.', after: '"Not yet," I whispered.' },
      { kind: 'failed', path: CHAPTER, tool: 'Edit', before: 'Hana said gently.', after: 'Hana said quietly.', reason: "the text it replaces wasn't found in the file" },
      { kind: 'write', path: 'source/notes.md', created: true, words: 3 },
    ]);
  });

  it('remembers each file as it was before the reply first changed it', async () => {
    await edit('"Not yet," I said.', '"Not yet," I whispered.');
    await edit('Hana said.', 'Hana said quietly.');
    const [change] = await executor.changes();
    expect(change.path).toBe(CHAPTER);
    expect(change.before).toBe(ORIGINAL);
    expect(change.after).toContain('Hana said quietly.');
    expect(change.after).toContain('I whispered.');
  });
});
