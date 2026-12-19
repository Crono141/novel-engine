import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ToolExecutor } from './ToolExecutor';

describe('ToolExecutor Write', () => {
  let tempDir: string;
  let toolExecutor: ToolExecutor;

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ne-tool-exec-'));
    toolExecutor = new ToolExecutor(tempDir);
  });

  afterEach(async () => {
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  it('preserves the full object when Write content is a JSON string (about.json regression)', async () => {
    const args = {
      file_path: 'about.json',
      content: JSON.stringify({
        title: 'The Test Manuscript',
        author: 'Test Author',
        status: 'scaffolded',
        created: '2026-07-18T16:00:00.000Z',
        coverImage: '',
        genre: '',
        targetAudience: '',
        description: '',
        tags: [],
        wordCountTarget: 80000,
        wordCountCurrent: 0,
        version: '1.0.0',
      }, null, 2),
    };

    const result = await toolExecutor.execute({ function: { name: 'Write', arguments: args } });
    expect(result.isError).toBe(false);

    const onDisk = await fs.readFile(path.join(tempDir, 'about.json'), 'utf-8');
    expect(JSON.parse(onDisk).title).toBe('The Test Manuscript');
    expect(JSON.parse(onDisk).wordCountTarget).toBe(80000);
    expect(onDisk).not.toBe('The Test Manuscript'); // the exact corruption signature
  });

  it('restores the raw JSON argument when extraction mangles a .json write (guard)', async () => {
    const args = {
      file_path: 'about.json',
      content: 'The Test Manuscript', // what extractStringValue would have produced pre-fix
      text: JSON.stringify({ title: 'The Test Manuscript', author: 'Test Author' }),
    };

    const result = await toolExecutor.execute({ function: { name: 'Write', arguments: args } });

    const onDisk = await fs.readFile(path.join(tempDir, 'about.json'), 'utf-8');
    expect(JSON.parse(onDisk).author).toBe('Test Author');
    expect(result.content).toContain('restored raw argument');
  });

  it('writes non-JSON files verbatim without the guard interfering', async () => {
    const args = { file_path: 'source/pitch.md', content: '# Pitch\n\nA test pitch.\n' };

    const result = await toolExecutor.execute({ function: { name: 'Write', arguments: args } });
    expect(result.isError).toBe(false);

    const onDisk = await fs.readFile(path.join(tempDir, 'source/pitch.md'), 'utf-8');
    expect(onDisk).toBe('# Pitch\n\nA test pitch.\n');
  });

  it('still unwraps a malformed nested file_path (recovery path intact)', async () => {
    const args = { file_path: { path: 'source/x.md' }, content: 'hi' };

    const result = await toolExecutor.execute({ function: { name: 'Write', arguments: args } });
    expect(result.isError).toBe(false);

    const onDisk = await fs.readFile(path.join(tempDir, 'source/x.md'), 'utf-8');
    expect(onDisk).toBe('hi');
  });
});

describe('ToolExecutor dispatch + sandbox', () => {
  let tempDir: string;
  let executor: ToolExecutor;

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ne-tool-exec-'));
    executor = new ToolExecutor(tempDir);
  });

  afterEach(async () => {
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  function call(name: string, args: Record<string, unknown>) {
    return executor.execute({ function: { name, arguments: args } });
  }

  it('Read returns file content; missing files become error results, not throws', async () => {
    await fs.writeFile(path.join(tempDir, 'note.md'), 'the content', 'utf-8');

    const ok = await call('Read', { file_path: 'note.md' });
    expect(ok).toMatchObject({ toolName: 'Read', isWrite: false, isError: false, content: 'the content' });

    const missing = await call('Read', { file_path: 'ghost.md' });
    expect(missing.isError).toBe(true);
    expect(missing.content).toMatch(/^Error executing Read:/);
  });

  it('Edit replaces a unique old_string and reports non-unique or missing matches as errors', async () => {
    await fs.writeFile(path.join(tempDir, 'draft.md'), 'alpha beta alpha', 'utf-8');

    const notFound = await call('Edit', { file_path: 'draft.md', old_string: 'gamma', new_string: 'x' });
    expect(notFound).toMatchObject({ isError: true, content: expect.stringContaining('not found') });

    const ambiguous = await call('Edit', { file_path: 'draft.md', old_string: 'alpha', new_string: 'x' });
    expect(ambiguous).toMatchObject({ isError: true, content: expect.stringContaining('multiple times') });

    const ok = await call('Edit', { file_path: 'draft.md', old_string: 'beta', new_string: 'B' });
    expect(ok.isError).toBe(false);
    expect(await fs.readFile(path.join(tempDir, 'draft.md'), 'utf-8')).toBe('alpha B alpha');
  });

  it('Edit says an edit was already made when its new text is in the file and its old text is gone', async () => {
    const passage = 'She fought the urge to lean toward Hiro, who was not there.';
    const better = 'She fought the pull of the day ahead, and the heat under it.';
    await fs.writeFile(path.join(tempDir, 'draft.md'), `Morning.\n\n${passage}\n`, 'utf-8');

    const first = await call('Edit', { file_path: 'draft.md', old_string: passage, new_string: better });
    expect(first.isError).toBe(false);
    const again = await call('Edit', { file_path: 'draft.md', old_string: passage, new_string: better.replace(' the day', '  the day') });
    expect(again).toMatchObject({ isError: false, isWrite: false, content: expect.stringMatching(/^No change needed: draft\.md already has this new text/) });
    expect(await fs.readFile(path.join(tempDir, 'draft.md'), 'utf-8')).toBe(`Morning.\n\n${better}\n`);
    expect(executor.record().filter((c) => c.kind === 'failed')).toEqual([]);

    // A short new text proves nothing: still a failure.
    const short = await call('Edit', { file_path: 'draft.md', old_string: 'gone words', new_string: 'Morning.' });
    expect(short.isError).toBe(true);
  });

  it('Edit matches despite curly quotes, em dashes and spacing, and keeps the file\'s other text', async () => {
    const file = 'She said \u201chello\u201d\u2014then left.  \n\nHe stayed.\n';
    await fs.writeFile(path.join(tempDir, 'draft.md'), file, 'utf-8');

    const ok = await call('Edit', {
      file_path: 'draft.md',
      old_string: 'She said "hello" -- then left.\nHe stayed.',
      new_string: 'She said "goodbye" and left.\nHe stayed.',
    });
    expect(ok).toMatchObject({ isError: false, isWrite: true, content: expect.stringContaining('did not match the file exactly') });
    expect(await fs.readFile(path.join(tempDir, 'draft.md'), 'utf-8')).toBe('She said "goodbye" and left.\nHe stayed.\n');
  });

  it('Edit replaces a long passage copied with a word missing, and says so', async () => {
    const passage = Array.from({ length: 6 }, (_, i) => `Line ${i + 1} of the lab scene, where the light falls on the bench and the jars wait in their rows (row ${i + 1}).`).join('\n\n');
    await fs.writeFile(path.join(tempDir, 'draft.md'), `Opening.\n\n${passage}\n\nClosing.\n`, 'utf-8');
    await call('Read', { file_path: 'draft.md' });
    const ok = await call('Edit', {
      file_path: 'draft.md',
      old_string: passage.replace('Line 4 of the lab scene', 'Line 4 of lab scene'),
      new_string: 'The lab scene, rewritten.',
    });
    expect(ok).toMatchObject({ isError: false, isWrite: true, content: expect.stringContaining('1 word differed') });
    expect(await fs.readFile(path.join(tempDir, 'draft.md'), 'utf-8')).toBe('Opening.\n\nThe lab scene, rewritten.\n\nClosing.\n');
  });

  it('a long passage a word off is not taken without a Read first; an exact copy is', async () => {
    const passage = Array.from({ length: 6 }, (_, i) => `Line ${i + 1} of the lab scene, where the light falls on the bench and the jars wait in their rows (row ${i + 1}).`).join('\n\n');
    const file = `Opening.\n\n${passage}\n\nClosing.\n`;
    await fs.writeFile(path.join(tempDir, 'draft.md'), file, 'utf-8');
    const refused = await call('Edit', {
      file_path: 'draft.md',
      old_string: passage.replace('Line 4 of the lab scene', 'Line 4 of lab scene'),
      new_string: 'The lab scene, rewritten.',
    });
    expect(refused).toMatchObject({ isError: true, isWrite: false });
    expect(refused.content).toContain("you haven't read draft.md in this reply");
    expect(refused.content).toContain('1 word differs');
    expect(await fs.readFile(path.join(tempDir, 'draft.md'), 'utf-8')).toBe(file);

    const exact = await call('Edit', { file_path: 'draft.md', old_string: 'Closing.', new_string: 'The end.' });
    expect(exact).toMatchObject({ isError: false, isWrite: true });
  });

  it('refuses an Edit to a file changed by someone else since the Read, until it is read again', async () => {
    const target = path.join(tempDir, 'draft.md');
    await fs.writeFile(target, 'Kaori sat down.\n\nHana laughed.\n', 'utf-8');
    await call('Read', { file_path: 'draft.md' });
    // The author types in the chapter while the agent works.
    await fs.writeFile(target, 'Kaori sat down.\n\nShe was tired.\n\nHana laughed.\n', 'utf-8');

    const refused = await call('Edit', { file_path: 'draft.md', old_string: 'Hana laughed.', new_string: 'Hana smiled.' });
    expect(refused).toMatchObject({ isError: true, isWrite: false });
    expect(refused.content).toMatch(/^Change not made: draft\.md has changed since you last read it/);
    expect(await fs.readFile(target, 'utf-8')).toBe('Kaori sat down.\n\nShe was tired.\n\nHana laughed.\n');
    expect(executor.record()).toEqual([expect.objectContaining({ kind: 'failed', reason: 'the file had changed since the agent last read it' })]);

    await call('Read', { file_path: 'draft.md' });
    const ok = await call('Edit', { file_path: 'draft.md', old_string: 'Hana laughed.', new_string: 'Hana smiled.' });
    expect(ok).toMatchObject({ isError: false, isWrite: true });
    expect(await fs.readFile(target, 'utf-8')).toBe('Kaori sat down.\n\nShe was tired.\n\nHana smiled.\n');
  });

  it("the agent's own edits, and a save that changes nothing, don't count as the file changing", async () => {
    const target = path.join(tempDir, 'draft.md');
    await fs.writeFile(target, 'One.\n\nTwo.\n\nThree.\n', 'utf-8');
    await call('Read', { file_path: 'draft.md' });
    expect(await call('Edit', { file_path: 'draft.md', old_string: 'One.', new_string: 'First.' })).toMatchObject({ isError: false });
    await call('Write', { file_path: 'draft.md', content: 'Four.', append: true });
    // Saved again with the same text (an editor's autosave).
    await fs.writeFile(target, await fs.readFile(target, 'utf-8'), 'utf-8');
    expect(await call('Edit', { file_path: 'draft.md', old_string: 'Two.', new_string: 'Second.' })).toMatchObject({ isError: false });
    expect(await fs.readFile(target, 'utf-8')).toBe('First.\n\nSecond.\n\nThree.\n\nFour.\n');
  });

  it('refuses to write a file whole over changes made since the Read', async () => {
    const target = path.join(tempDir, 'notes.md');
    await fs.writeFile(target, 'Old notes.\n', 'utf-8');
    await call('Read', { file_path: 'notes.md' });
    await fs.writeFile(target, 'Old notes.\nThe author added this.\n', 'utf-8');
    const refused = await call('Write', { file_path: 'notes.md', content: 'New notes.\n' });
    expect(refused).toMatchObject({ isError: true, isWrite: false });
    expect(refused.content).toContain('has changed since you last read it');
    expect(await fs.readFile(target, 'utf-8')).toBe('Old notes.\nThe author added this.\n');
  });

  it('a failed long Edit says where the copy differs from the file', async () => {
    const passage = Array.from({ length: 6 }, (_, i) => `Line ${i + 1} of the lab scene, where the light falls on the bench and the jars wait in their rows (row ${i + 1}).`).join('\n\n');
    await fs.writeFile(path.join(tempDir, 'draft.md'), `Opening.\n\n${passage}\n\nClosing.\n`, 'utf-8');
    const failed = await call('Edit', {
      file_path: 'draft.md',
      old_string: passage.replace(/the jars wait in their rows/g, 'the bottles stand in lines'),
      new_string: 'x',
    });
    expect(failed).toMatchObject({ isError: true, isWrite: false });
    expect(failed.content).toContain('the file has "jars wait" where yours has "bottles stand"');
  });

  it('Edit says when its new text runs on and doubles the paragraph next to it', async () => {
    const closing = '"Okay, Hana. We\'ll go out and compare notes."';
    await fs.writeFile(path.join(tempDir, 'draft.md'), `"Let me show you," she said.\n\nI wasn't sure what to think.\n\n${closing}\n`, 'utf-8');
    const ok = await call('Edit', {
      file_path: 'draft.md',
      old_string: '"Let me show you," she said.',
      new_string: `"Let me show you how," she said.\n\n${closing}`,
    });
    expect(ok).toMatchObject({ isError: false, isWrite: true });
    expect(ok.content).toContain(`Note: the file now has "${closing}" twice, close together.`);
    expect(ok.content).toContain('remove one copy with another Edit');
  });

  it('a failed Edit is not a write and shows the closest passage', async () => {
    await fs.writeFile(
      path.join(tempDir, 'draft.md'),
      'Opening line.\n\nI sat on the bench and watched the yard.\n\nClosing line.\n',
      'utf-8',
    );
    const failed = await call('Edit', {
      file_path: 'draft.md',
      old_string: 'I was sitting on the bench, watching the yard.',
      new_string: 'x',
    });
    expect(failed).toMatchObject({ isError: true, isWrite: false });
    expect(failed.content).toContain('closest passage');
    expect(failed.content).toContain('I sat on the bench and watched the yard.');
    expect(failed.content).not.toContain('Opening line.');
  });

  it('LS lists sorted entries with directory markers', async () => {
    await fs.mkdir(path.join(tempDir, 'chapters'));
    await fs.writeFile(path.join(tempDir, 'about.json'), '{}', 'utf-8');

    await fs.mkdir(path.join(tempDir, '_archive'));

    const result = await call('LS', { path: '.' });
    expect(result.content).toBe('about.json\nchapters/'); // the archive folder stays hidden
  });

  it('Bash dispatches to the emulator with the sandbox applied', async () => {
    const made = await call('Bash', { command: 'mkdir chapters/02-two' });
    expect(made).toMatchObject({ toolName: 'Bash', isWrite: true, isError: false });

    const escape = await call('Bash', { command: 'cat ../../etc/passwd' });
    expect(escape.isError).toBe(true);
    expect(escape.content).toContain('Path traversal blocked');
  });

  it('unknown tools return an error result instead of throwing', async () => {
    const result = await call('Frobnicate', { anything: true });
    expect(result).toEqual({
      toolName: 'Frobnicate',
      isWrite: false,
      content: 'Unknown tool: Frobnicate',
      isError: true,
    });
  });

  it.each([
    ['Read', { file_path: '../../etc/passwd' }],
    ['Write', { file_path: '/etc/novel-engine-pwned', content: 'x' }],
    ['LS', { path: '../..' }],
  ])('%s blocks path traversal outside the sandbox', async (name, args) => {
    const result = await executor.execute({ function: { name, arguments: args } });
    expect(result.isError).toBe(true);
    expect(result.content).toContain('Path traversal blocked');
  });

  it('additionalRoots grant access to sibling directories by absolute path', async () => {
    const extraRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'ne-extra-root-'));
    try {
      await fs.writeFile(path.join(extraRoot, 'shared.md'), 'shared content', 'utf-8');
      const scoped = new ToolExecutor(tempDir, [extraRoot]);

      const ok = await scoped.execute({
        function: { name: 'Read', arguments: { file_path: path.join(extraRoot, 'shared.md') } },
      });
      expect(ok.isError).toBe(false);
      expect(ok.content).toBe('shared content');

      // Still blocked outside both roots
      const blocked = await scoped.execute({
        function: { name: 'Read', arguments: { file_path: '/etc/passwd' } },
      });
      expect(blocked.isError).toBe(true);
    } finally {
      await fs.rm(extraRoot, { recursive: true, force: true });
    }
  });

  it('normalizes malformed arguments: arrays, JSON strings, and lone-string fallback', async () => {
    await fs.writeFile(path.join(tempDir, 'a.md'), 'array unwrap', 'utf-8');
    const arrayWrapped = await call('Read', { file_path: ['a.md'] });
    expect(arrayWrapped.content).toBe('array unwrap');

    await fs.writeFile(path.join(tempDir, 'b.md'), 'json string', 'utf-8');
    const jsonString = await call('Read', { file_path: '{"path":"b.md"}' });
    expect(jsonString.content).toBe('json string');

    await fs.writeFile(path.join(tempDir, 'c.md'), 'lone string', 'utf-8');
    const wrongKey = await call('Read', { totally_wrong_key: 'c.md' });
    expect(wrongKey.content).toBe('lone string');

    const empty = await call('Read', {});
    expect(empty.isError).toBe(true);
    expect(empty.content).toContain('Missing required argument: file_path');
  });
});

describe('ToolExecutor near-miss names', () => {
  let dir: string;
  let tools: ToolExecutor;
  const run = (name: string, args: Record<string, unknown>) => tools.execute({ function: { name, arguments: args } });

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'near-miss-'));
    await fs.mkdir(path.join(dir, 'source'), { recursive: true });
    await fs.writeFile(path.join(dir, 'source', 'scene-outline.md'), 'Real outline.', 'utf-8');
    await fs.mkdir(path.join(dir, 'chapters', '03-saturation'), { recursive: true });
    await fs.writeFile(path.join(dir, 'chapters', '03-saturation', 'draft.md'), 'Chapter three.', 'utf-8');
    tools = new ToolExecutor(dir);
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it('writes to the real file when the model misspells it (scene_outline.md → scene-outline.md), and says so', async () => {
    const result = await run('Write', { file_path: 'source/scene_outline.md', content: 'Updated outline.' });
    expect(result.isError).toBe(false);
    expect(result.filePath).toBe('source/scene-outline.md');
    expect(result.content).toContain('used the existing "source/scene-outline.md"');
    expect(await fs.readFile(path.join(dir, 'source', 'scene-outline.md'), 'utf-8')).toBe('Updated outline.');
    await expect(fs.access(path.join(dir, 'source', 'scene_outline.md'))).rejects.toThrow();
  });

  it('corrects folder names too, so no phantom chapter folder appears', async () => {
    const result = await run('Edit', { file_path: 'chapters/03_Saturation/draft.md', old_string: 'three', new_string: 'Three' });
    expect(result.isError).toBe(false);
    expect(result.filePath).toBe('chapters/03-saturation/draft.md');
    expect(await fs.readdir(path.join(dir, 'chapters'))).toEqual(['03-saturation']);
  });

  it('reads the real file for a near-miss name', async () => {
    const result = await run('Read', { file_path: 'source/Scene Outline.md' });
    expect(result.content).toContain('Real outline.');
    expect(result.content).toContain('used the existing');
  });

  it('refuses to guess when several files match', async () => {
    await fs.writeFile(path.join(dir, 'source', 'scene_outline.md'), 'A stray copy.', 'utf-8');
    const result = await run('Write', { file_path: 'source/Scene Outline.md', content: 'x' });
    expect(result.isError).toBe(true);
    expect(result.content).toContain('several files are named like it');
  });

  it('still creates genuinely new files, and leaves exact names alone', async () => {
    const created = await run('Write', { file_path: 'source/story-plan.md', content: 'Plan.' });
    expect(created.filePath).toBe('source/story-plan.md');
    expect(created.content).not.toContain('Note:');
    const exact = await run('Write', { file_path: 'source/scene-outline.md', content: 'Exact.' });
    expect(exact.content).not.toContain('Note:');
  });
});
