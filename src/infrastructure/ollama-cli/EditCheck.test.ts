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
  const result = await executor.execute(call);
  check.noteToolResult('Edit', result);
  return result;
}

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ne-edit-check-'));
  await fs.mkdir(path.join(dir, 'chapters/01-start'), { recursive: true });
  await fs.writeFile(path.join(dir, CHAPTER), ORIGINAL, 'utf-8');
  executor = new ToolExecutor(dir);
  check = new EditCheck(() => executor.changes());
});

afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true });
});

describe('EditCheck', () => {
  it('stays out of a reply that neither edits nor says it changed anything', async () => {
    check.noteText('Here are three ideas for the scene. Which do you like? If you approve, I will apply them.');
    expect(await check.next()).toBeNull();
  });

  it('sends the agent back when it says it is applying edits but nothing changed (the "Applying now…" failure)', async () => {
    check.noteText('Applying now...<tool_call|>The "Hana" section is now fully integrated into Kaori\'s lived experience.');
    const message = await check.next();
    expect(message).toContain('No book file has changed during this reply');
    expect(message).toContain('make it now with the Edit tool');
    expect(message).toContain('Changes you only suggested for the author to approve do not count');
    expect(check.checking).toBe(true);
  });

  it('shows exactly what changed, so a missing edit is plain to see', async () => {
    check.noteText('Making the edits.');
    await edit('"Not yet," I said.', '"Not yet," I whispered.');
    const message = await check.next();
    expect(message).toContain(`### \`${CHAPTER}\``);
    expect(message).toContain('-"Not yet," I said.');
    expect(message).toContain('+"Not yet," I whispered.');
    // Untouched paragraphs far from the change are not repeated.
    expect(message).not.toContain('Like they had always');
  });

  it('lists edits that failed', async () => {
    check.noteText('Done.');
    const failed = await edit('This sentence is not in the chapter at all, anywhere.', 'New text.');
    expect(failed.isError).toBe(true);
    const message = await check.next();
    expect(message).toContain('1 edit failed and changed nothing');
    expect(message).toContain('No book file has changed');
  });

  it('checks again after the agent fixes something, and stops once it confirms', async () => {
    check.noteText('I have updated the chapter.');
    expect(await check.next()).not.toBeNull();

    // Round 2: the agent makes the missing edit, then says so.
    await edit('"Not yet," I said.', '"Not yet," I whispered.');
    check.noteText('The missing edit is in now.');
    const second = await check.next();
    expect(second).toContain('+"Not yet," I whispered.');

    // It confirms without editing: done.
    check.noteText('All the changes are in the chapter now.');
    expect(await check.next()).toBeNull();
  });

  it('goes back again when the agent answers a check with another call that never ran', async () => {
    check.noteText('Applying now…');
    expect(await check.next()).not.toBeNull();
    check.noteText('Applying the missing edit now...<tool_call|>');
    expect(await check.next()).not.toBeNull();
  });

  it(`gives up after ${MAX_EDIT_CHECK_ROUNDS} checks, so a confused model cannot loop forever`, async () => {
    for (let i = 0; i < MAX_EDIT_CHECK_ROUNDS; i++) {
      check.noteText('Applying the edits now.');
      expect(await check.next()).not.toBeNull();
    }
    check.noteText('Applying the edits now.');
    expect(await check.next()).toBeNull();
  });

  it('describes a new file by size instead of repeating it', async () => {
    const call = { function: { name: 'Write', arguments: { file_path: 'chapters/02-next/draft.md', content: 'One two three four.' } } };
    check.noteToolResult('Write', await executor.execute(call));
    check.noteText('Chapter 2 is written.');
    const message = await check.next();
    expect(message).toContain('(New file, 4 words.)');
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
