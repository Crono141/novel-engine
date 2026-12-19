import * as fs from 'fs/promises';
import * as path from 'path';
import type { OllamaToolCall } from './tools';
import { OLLAMA_TOOLS, TASK_TOOLS, WRITE_TOOLS, type OllamaToolDefinition } from './tools';
import { BashEmulator } from './BashEmulator';
import { WebSearcher } from './WebSearcher';
import { BOOK_ARCHIVE_DIR, looseNameKey } from '@domain/bookPaths';
import { ALREADY_MADE_PREFIX, alreadyMade, closestPassage, findEditTarget, copyDifferences, doubledParagraphs, trimReplacementLikeOld } from './editMatch';
import { latexSymbolsToUnicode } from '@domain/latexSymbols';
import { CHANGED_SINCE_READ_PREFIX, NOT_READ_PREFIX, REWRITE_REFUSED_REASON, evidenceLine, excerpt, failureReason, makesGood, unresolvedFailures, type RecordedChange } from '@domain/changeRecord';
import { AGENT_TASK_STATUSES, taskListLines, type ChatTaskHost, type ChatTaskStatus } from '@domain/chatTasks';

/**
 * Result of executing a single tool call.
 */
export type ToolResult = {
  /** The tool name that was called. */
  toolName: string;
  /** The file path involved, if any (for tracking). */
  filePath?: string;
  /** Whether this tool writes/modifies files (vs read-only). */
  isWrite: boolean;
  /** The result content to send back to the model. */
  content: string;
  /** Whether the tool execution failed. */
  isError: boolean;
};

/**
 * ToolExecutor — Executes tool calls from Ollama's function-calling API.
 *
 * All file operations are sandboxed to the working directory plus any
 * additional allowed roots. Path traversal attempts (e.g. "../../etc/passwd")
 * are rejected.
 *
 * Supported tools: Read, Write, Edit, LS, Bash (whitelisted commands
 * emulated by BashEmulator).
 */
export class ToolExecutor {
  constructor(
    /** Absolute path to the working directory — base for resolving relative paths. */
    private readonly bookDir: string,
    /**
     * Additional absolute roots that tool paths may target (e.g. the books
     * directory, so Pitch Room agents can scaffold new book folders).
     */
    private readonly additionalRoots: string[] = [],
    /** The chat's task list, on the author's own turns (adds TaskAdd / TaskUpdate). */
    private readonly taskHost?: ChatTaskHost,
    private readonly options: {
      /**
       * On the author's turns (with a task list), writing an existing chapter
       * back in full is refused — changes go through Edit — unless the author
       * asked for a full rewrite.
       */
      allowChapterRewrite?: boolean;
      /**
       * Chapters change by Edit only, even without a task list (the style
       * check's fix-up pass: it may change the flagged passages, never the
       * whole chapter).
       */
      editOnly?: boolean;
    } = {},
  ) {}

  /** The entry each change-log entry was made for (the entry in progress at the time), by log index. */
  private readonly madeFor: (string | null)[] = [];
  /** The entry most recently marked in progress in this reply. */
  private working: string | null = null;
  /** Entries this reply added (it should work them before it ends). */
  private readonly added = new Set<string>();
  /** Entries this reply marked in progress (the ones it is working on). */
  private readonly startedHere = new Set<string>();
  /** Entries whose "done" was held back once in this reply (a second "done" is taken). */
  private readonly heldDone = new Set<string>();
  /** The reply has changed an entry's state (it is working an existing list, not starting a new one). */
  private updatedList = false;

  /** The tools this reply offers the model. */
  toolDefinitions(): OllamaToolDefinition[] {
    if (!this.taskHost) return OLLAMA_TOOLS;
    // Said where the model decides to change a file: the task step comes first.
    const withTaskStep = OLLAMA_TOOLS.map((tool) => (WRITE_TOOLS.has(tool.function.name)
      ? { ...tool, function: { ...tool.function, description: `${tool.function.description} ${TASK_FIRST}` } }
      : tool));
    return [...withTaskStep, ...TASK_TOOLS];
  }



  /** A file this executor changed: its text before the first change (null if it did not exist). */
  private readonly originals = new Map<string, { path: string; before: string | null }>();

  /**
   * Every file this executor wrote or edited, with its text before the first
   * change and now (null when missing). One executor serves one reply, so this
   * is what the reply changed — the basis of the end-of-reply edit check.
   */
  async changes(): Promise<{ path: string; before: string | null; after: string | null }[]> {
    const out: { path: string; before: string | null; after: string | null }[] = [];
    for (const [absPath, { path: filePath, before }] of this.originals) {
      out.push({ path: filePath, before, after: await readIfExists(absPath) });
    }
    return out;
  }

  /** Every change this reply made or tried, in order — the reply's change record. */
  private readonly log: RecordedChange[] = [];

  /** What this executor's reply changed in the book's files, and what it tried that changed nothing. */
  record(): RecordedChange[] {
    return [...this.log];
  }

  /**
   * Each file's text as this reply last saw it: what a Read returned, or what
   * its own Write or Edit left. A file that differs from this was changed by
   * someone else (the author, typing while the agent works) since the agent
   * last looked, so its picture of the file is out of date.
   */
  private readonly seen = new Map<string, string>();

  /** Refuses a change to a file that changed since this reply last read it; null when the file is as last seen. */
  private changedSinceRead(absPath: string, filePath: string, now: string): string | null {
    const lastSeen = this.seen.get(absPath);
    if (lastSeen === undefined || lastSeen === now) return null;
    return `${CHANGED_SINCE_READ_PREFIX} ${filePath} has changed since you last read it: the author (or something else) changed it while you were working. `
      + 'Read it again, then make this change from the current text, keeping what changed.';
  }

  private async rememberOriginal(target: { absPath: string; path: string }): Promise<void> {
    if (this.originals.has(target.absPath)) return;
    this.originals.set(target.absPath, { path: target.path, before: await readIfExists(target.absPath) });
  }

  private bashEmulator?: BashEmulator;

  private webSearcher?: WebSearcher;

  private getBashEmulator(): BashEmulator {
    this.bashEmulator ??= new BashEmulator((p) => this.resolveSafe(p));
    return this.bashEmulator;
  }

  private getWebSearcher(): WebSearcher {
    this.webSearcher ??= new WebSearcher();
    return this.webSearcher;
  }

  /**
   * Execute a tool call and return the result.
   *
   * The result content is what gets sent back to Ollama as the tool
   * response in the next turn of the conversation.
   */
  async execute(toolCall: OllamaToolCall): Promise<ToolResult> {
    const { name, arguments: args } = toolCall.function;

    try {
      switch (name) {
        case 'Read':
          return await this.executeRead(args);
        case 'Write':
          return await this.withTask('Write', args, () => this.executeWrite(args));
        case 'Edit':
          return await this.withTask('Edit', args, () => this.executeEdit(args));
        case 'LS':
          return await this.executeLS(args);
        case 'Bash':
          return await this.executeBash(args);
        case 'WebSearch':
          return await this.executeWebSearch(args);
        case 'TaskAdd':
          if (this.taskHost) return this.executeTaskAdd(this.taskHost, args);
          break;
        case 'TaskUpdate':
          if (this.taskHost) return this.executeTaskUpdate(this.taskHost, args);
          break;
        default:
          break;
      }
      return {
        toolName: name,
        isWrite: false,
        content: `Unknown tool: ${name}`,
        isError: true,
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (WRITE_TOOLS.has(name)) {
        const before = typeof args.old_string === 'string' ? args.old_string : undefined;
        this.log.push({
          kind: 'failed',
          path: readablePath(args.file_path ?? args.path),
          tool: name,
          ...(before !== undefined ? { before } : {}),
          reason: failureReason(message),
        });
      }
      return {
        toolName: name,
        filePath: (args.file_path ?? args.path ?? args.query) as string | undefined,
        isWrite: WRITE_TOOLS.has(name),
        content: `Error executing ${name}: ${message}`,
        isError: true,
      };
    }
  }

  // ── Tool implementations ──────────────────────────────────────────

  private async executeRead(args: Record<string, unknown>): Promise<ToolResult> {
    const target = await this.resolveNearMiss(this.requireString(args, 'file_path', ['path', 'file']));
    const content = await fs.readFile(target.absPath, 'utf-8');
    this.seen.set(target.absPath, content);
    return {
      toolName: 'Read',
      filePath: target.path,
      isWrite: false,
      content: target.note ? `${target.note}\n\n${content}` : content,
      isError: false,
    };
  }

  private async executeWrite(args: Record<string, unknown>): Promise<ToolResult> {
    const target = await this.resolveNearMiss(this.requireString(args, 'file_path', ['path', 'file']));
    const filePath = target.path;
    let content = this.requireString(args, 'content', ['text', 'data'], /* raw */ true);
    const absPath = target.absPath;

    // JSON-file guard: if the target is a JSON file but the extracted content
    // does not parse as JSON, fall back to the original raw argument string when
    // it looks JSON-shaped. Defends every .json file in the book dir, not just
    // about.json, against any future extractor bug.
    let warning: string | undefined;
    if (filePath.endsWith('.json')) {
      let parses = false;
      try { JSON.parse(content); parses = true; } catch { parses = false; }

      if (!parses) {
        const rawContentArg = [args.content, args.text, args.data].find(
          (v): v is string => typeof v === 'string' && (v.startsWith('{') || v.startsWith('[')),
        );
        if (rawContentArg !== undefined) {
          try {
            JSON.parse(rawContentArg);
            // The raw arg parses — use it.
            content = rawContentArg;
            warning = `Write content had been mangled; restored raw argument (${rawContentArg.length} chars) for ${filePath}.`;
          } catch {
            // Raw arg also doesn't parse — leave content as-is, surface the problem.
            warning = `Write to ${filePath} produced non-JSON content; raw argument was also invalid JSON. File NOT written as valid JSON.`;
          }
        } else {
          warning = `Write to ${filePath} produced non-JSON content; raw argument was not a JSON string. File NOT written as valid JSON.`;
        }
        console.warn(`[ToolExecutor] ${warning}`);
      }
    }

    // Gemma writes symbols as LaTeX (`$\rightarrow$`), which would land in the prose.
    const latexNote = filePath.endsWith('.md') ? convertLatex(content) : null;
    if (latexNote) content = latexNote.text;

    // Append: add to the end of the file (a chapter built scene by scene). Nothing
    // already there is replaced, so the whole-chapter guard below doesn't apply.
    if (args.append === true || args.append === 'true') {
      if (filePath.endsWith('.json')) {
        this.log.push({ kind: 'failed', path: filePath, tool: 'Write', reason: 'append does not work on a JSON file' });
        return { toolName: 'Write', filePath, isWrite: false, content: `Not written: append doesn't work on a JSON file — write ${filePath} whole.`, isError: true };
      }
      await fs.mkdir(path.dirname(absPath), { recursive: true });
      await this.rememberOriginal(target);
      const existing = await readIfExists(absPath);
      const added = content.replace(/^\s+/, '').replace(/\s+$/, '');
      const joined = existing && existing.trim() ? `${existing.replace(/\s+$/, '')}\n\n${added}\n` : `${added}\n`;
      await fs.writeFile(absPath, joined, 'utf-8');
      if (this.seen.has(absPath) && this.seen.get(absPath) === existing) this.seen.set(absPath, joined);
      const addedWords = added.split(/\s+/).filter(Boolean).length;
      const total = joined.split(/\s+/).filter(Boolean).length;
      this.log.push({ kind: 'write', path: filePath, created: existing === null, words: addedWords, appended: existing !== null });
      return {
        toolName: 'Write',
        filePath,
        isWrite: true,
        content: [target.note, `Added ${addedWords.toLocaleString('en-US')} words to the end of ${filePath} (now ${total.toLocaleString('en-US')} words).`, latexNote?.note].filter(Boolean).join('\n'),
        isError: false,
      };
    }

    // A polish or a set of fixes goes through Edit: writing an existing chapter
    // back in full can't be reviewed change by change, and a whole chapter in
    // one call is where local models' tool calls come apart.
    if ((this.taskHost || this.options.editOnly) && !this.options.allowChapterRewrite && CHAPTER_DRAFT.test(filePath) && (await readIfExists(absPath)) !== null) {
      this.log.push({ kind: 'failed', path: filePath, tool: 'Write', reason: REWRITE_REFUSED_REASON });
      return {
        toolName: 'Write',
        filePath,
        isWrite: false,
        content: `Not written: ${filePath} already exists, and writing it would replace the whole chapter. `
          + 'Change an existing chapter with Edit — one call per change, old_string copied exactly from the file. '
          + 'A whole chapter is only written back when the author asks for a full rewrite.',
        isError: true,
      };
    }

    // Writing a file whole replaces it: refuse if it changed since the agent read it.
    const current = await readIfExists(absPath);
    const stale = current !== null ? this.changedSinceRead(absPath, filePath, current) : null;
    if (stale) {
      this.log.push({ kind: 'failed', path: filePath, tool: 'Write', reason: failureReason(stale) });
      return { toolName: 'Write', filePath, isWrite: false, content: stale, isError: true };
    }

    // Ensure parent directory exists
    await fs.mkdir(path.dirname(absPath), { recursive: true });
    await this.rememberOriginal(target);
    const existedBefore = current !== null;
    await fs.writeFile(absPath, content, 'utf-8');
    this.seen.set(absPath, content);
    this.log.push({ kind: 'write', path: filePath, created: !existedBefore, words: content.split(/\s+/).filter(Boolean).length });

    return {
      toolName: 'Write',
      filePath,
      isWrite: true,
      content: [target.note, warning ?? `Successfully wrote ${content.length} characters to ${filePath}`, latexNote?.note].filter(Boolean).join('\n'),
      isError: false,
    };
  }

  private async executeEdit(args: Record<string, unknown>): Promise<ToolResult> {
    const target = await this.resolveNearMiss(this.requireString(args, 'file_path', ['path', 'file']));
    const filePath = target.path;
    const oldString = this.requireString(args, 'old_string', ['oldString', 'search', 'find']);
    let newString = this.requireString(args, 'new_string', ['newString', 'replace', 'replacement']);
    const latexNote = filePath.endsWith('.md') ? convertLatex(newString) : null;
    if (latexNote) newString = latexNote.text;
    const absPath = target.absPath;

    const existing = await fs.readFile(absPath, 'utf-8');

    // Find old_string exactly once — exactly, or failing that while ignoring
    // quote style, dash style and whitespace (local models often copy a
    // passage almost but not exactly). A failed edit changes nothing, so it
    // is not reported as a write.
    const match = findEditTarget(existing, oldString);
    const failed = (content: string): ToolResult => {
      this.log.push({ kind: 'failed', path: filePath, tool: 'Edit', before: oldString, after: newString, reason: failureReason(content) });
      return { toolName: 'Edit', filePath, isWrite: false, content, isError: true };
    };
    const stale = this.changedSinceRead(absPath, filePath, existing);
    if (stale) return failed(stale);
    if (match.kind === 'none') {
      // The new text is already there: this change was made earlier (a model
      // often repeats an edit it has already made). Not a failure to retry.
      if (alreadyMade(existing, newString)) {
        return {
          toolName: 'Edit',
          filePath,
          isWrite: false,
          content: `${ALREADY_MADE_PREFIX} ${filePath} already has this new text, so this change was made earlier. Don't repeat it; go on to the next change, if there is one.`,
          isError: false,
        };
      }
      const near = closestPassage(existing, oldString);
      const differs = copyDifferences(existing, oldString);
      return failed(near
        ? `Edit failed: old_string not found in ${filePath}.${differs ? ` ${differs}` : ''} The closest passage in the file is:\n\n${near}\n\n` +
          'Copy old_string exactly from the file text above (or Read the file again), then retry the Edit.'
          + (oldString.length > 1500 ? ' A long passage is hard to copy exactly: change a smaller part of it at a time.' : '')
        : `Edit failed: old_string not found in ${filePath}. Read the file again and copy old_string exactly from it.`);
    }
    if (match.kind === 'multiple') {
      return failed(`Edit failed: old_string appears multiple times in ${filePath}. Provide more context to make it unique.`);
    }
    // A passage that is words off from the file is only taken as meant for it
    // when the agent has the file's current text in front of it.
    if (match.kind === 'near' && !this.seen.has(absPath)) {
      return failed(`${NOT_READ_PREFIX} ${filePath} in this reply, and old_string isn't an exact copy of it `
        + `(${match.differences} word${match.differences === 1 ? ' differs' : 's differ'}). Read the file, then copy old_string exactly from it.`);
    }
    const replacement = match.kind === 'loose' || match.kind === 'near' ? trimReplacementLikeOld(oldString, newString) : newString;
    const updated = existing.slice(0, match.start) + replacement + existing.slice(match.end);
    await this.rememberOriginal(target);
    await fs.writeFile(absPath, updated, 'utf-8');
    this.seen.set(absPath, updated);
    this.log.push({ kind: 'edit', path: filePath, before: existing.slice(match.start, match.end), after: replacement });

    const looseNote = match.kind === 'loose'
      ? latexSymbolsToUnicode(oldString) !== oldString
        ? 'Note: old_string had LaTeX symbols (such as $\\rightarrow$) where the file has plain characters (such as →); the passage was matched with them as plain characters. Copy symbols from the file as they are.'
        : 'Note: old_string did not match the file exactly (quotes, dashes or spacing differed); the closest exact passage was replaced.'
      : match.kind === 'near'
        ? `Note: old_string was not an exact copy of the file (${match.differences} word${match.differences === 1 ? '' : 's'} differed); `
          + 'the passage in the file from its first words to its last was replaced. Next time, copy the passage exactly, or change a smaller part at a time.'
        : undefined;
    const doubled = doubledParagraphs(existing, updated, replacement);
    const doubledNote = doubled.length > 0
      ? `Note: the file now has ${doubled.map((p) => `"${excerpt(p, 80)}"`).join(' and ')} twice, close together. `
        + 'Your new text may run on past the end (or start before the start) of the text it replaced, repeating what was already next to it. '
        + 'If the repeat isn\'t meant, remove one copy with another Edit.'
      : undefined;
    return {
      toolName: 'Edit',
      filePath,
      isWrite: true,
      content: [target.note, `Successfully edited ${filePath}`, looseNote, doubledNote, latexNote?.note].filter(Boolean).join('\n'),
      isError: false,
    };
  }

  private async executeLS(args: Record<string, unknown>): Promise<ToolResult> {
    const dirPath = this.requireString(args, 'path', ['file_path', 'dir', 'directory']);
    const absPath = this.resolveSafe(dirPath);

    const entries = await fs.readdir(absPath, { withFileTypes: true });
    const listing = entries
      .filter((e) => e.name !== BOOK_ARCHIVE_DIR) // archived files are out of the agents' view
      .map((e) => e.isDirectory() ? `${e.name}/` : e.name)
      .sort()
      .join('\n');

    return {
      toolName: 'LS',
      filePath: dirPath,
      isWrite: false,
      content: listing || '(empty directory)',
      isError: false,
    };
  }

  private async executeBash(args: Record<string, unknown>): Promise<ToolResult> {
    const command = this.requireString(args, 'command', ['cmd', 'script']);
    const result = await this.getBashEmulator().run(command);
    if (result.isWrite) this.log.push({ kind: 'other', path: result.filePath ?? '(shell command)', tool: 'Bash' });
    return {
      toolName: 'Bash',
      filePath: result.filePath,
      isWrite: result.isWrite,
      content: result.output || '(no output)',
      isError: false,
    };
  }

  /**
   * On the author's turns, every change belongs to a task: an Edit or Write
   * runs only while an entry on the list is in progress. So the work shows on
   * the list as it happens, and each change is credited to its entry.
   */
  /** The list as it stands now — the author may have crossed out or reworded entries while this reply runs. */
  private listNow(host: ChatTaskHost): string {
    return `\n\nThe task list now:\n${taskListLines(host.list())}\n(Entries marked [-] were crossed out by the author: skip them.)`;
  }

  /**
   * Unfinished work the reply shouldn't end on: entries still in progress, and
   * entries this reply added but never started (the author's own open entries
   * may be for later, so they are left alone).
   */
  openEntries(): { number: number; text: string; started: boolean }[] {
    if (!this.taskHost) return [];
    // Only what this reply took on: an entry left in progress in an earlier
    // reply isn't this reply's to finish (the author may have asked for
    // something else) — chasing it sent the agent back to old work.
    const workedHere = new Set([...this.added, ...this.startedHere, ...this.madeFor.filter((id): id is string => id !== null)]);
    return this.taskHost.list().flatMap((t, i): { number: number; text: string; started: boolean }[] => {
      if (t.status === 'in-progress' && workedHere.has(t.id)) return [{ number: i + 1, text: t.text, started: true }];
      if (t.status === 'open' && this.added.has(t.id)) return [{ number: i + 1, text: t.text, started: false }];
      return [];
    });
  }

  /**
   * At the end of a reply: an entry left in progress keeps what landed for it
   * so far, so the list shows the work even if it was never marked done.
   */
  recordProgress(): void {
    if (!this.taskHost) return;
    this.taskHost.list().forEach((task, i) => {
      if (task.status !== 'in-progress') return;
      const landed = this.log.flatMap((c, n) => (c.kind !== 'failed' && this.madeFor[n] === task.id ? [evidenceLine(c)] : []));
      if (landed.length > 0) this.taskHost!.update(i + 1, { status: 'in-progress', evidence: [...task.evidence, ...landed] });
    });
  }

  /** Run a change and note which entry it was made for (the one being worked on). */
  private async forEntry(run: () => Promise<ToolResult>): Promise<ToolResult> {
    const before = this.log.length;
    const result = await run();
    const inProgress = this.taskHost?.list().filter((t) => t.status === 'in-progress') ?? [];
    const owner = inProgress.find((t) => t.id === this.working)?.id ?? inProgress[inProgress.length - 1]?.id ?? null;
    const open = unresolvedFailures(this.log.slice(0, before));
    for (let i = before; i < this.log.length; i++) {
      // A change that makes good an earlier failed one belongs to that one's entry
      // (the model may already have moved on to the next entry when it retries).
      const change = this.log[i];
      const retried = change.kind === 'failed' ? undefined : open.find((f) => makesGood(change, f));
      const retriedFor = retried ? this.madeFor[this.log.indexOf(retried)] : undefined;
      this.madeFor[i] = retriedFor ?? owner;
    }
    return result;
  }

  /**
   * Every change belongs to an entry on the task list. When none is in
   * progress, the app sorts it out instead of refusing the change (a refusal
   * ends the model's turn and it starts thinking over):
   * - an entry this reply added but didn't start yet is started for it;
   * - otherwise, once the change lands, the app adds an entry for it and marks
   *   it done with what landed.
   * The tool result says what the app did.
   */
  private async withTask(tool: 'Edit' | 'Write', args: Record<string, unknown>, run: () => Promise<ToolResult>): Promise<ToolResult> {
    const host = this.taskHost;
    if (!host || host.list().some((t) => t.status === 'in-progress')) return this.forEntry(run);

    const list = host.list();
    const next = list.findIndex((t) => t.status === 'open' && this.added.has(t.id));
    if (next >= 0) {
      host.update(next + 1, { status: 'in-progress' });
      this.working = list[next].id;
      this.updatedList = true;
      const result = await this.forEntry(run);
      return withNote(result, `(No entry was in progress, so the app started entry ${next + 1} "${list[next].text}" for this change. `
        + 'Mark it done when its changes are in. Calls run in the order you send them: mark the next entry "in-progress" before you send its first change.)');
    }

    const before = this.log.length;
    const result = await run();
    const landed = this.log.slice(before).filter((c): c is Exclude<RecordedChange, { kind: 'failed' }> => c.kind !== 'failed');
    if (landed.length === 0) return result;
    if (this.added.size === 0 && !this.updatedList) host.startNewList();
    const [task] = host.add([autoTaskText(tool, args)]);
    this.added.add(task.id);
    for (let i = before; i < this.log.length; i++) this.madeFor[i] = task.id;
    const number = host.list().findIndex((t) => t.id === task.id) + 1;
    host.update(number, { status: 'done', evidence: landed.map(evidenceLine) });
    return withNote(result, `(No entry was in progress, so the app added entry ${number} "${task.text}" for this change and marked it done. `
      + 'Before the next change: TaskAdd it, mark it "in-progress", then make it.)');
  }

  private executeTaskAdd(host: ChatTaskHost, args: Record<string, unknown>): ToolResult {
    const raw = args.items ?? args.tasks ?? args.item ?? args.text;
    const items = (Array.isArray(raw) ? raw : typeof raw === 'string' ? raw.split('\n') : [])
      .map((i) => String(i).replace(/^\s*(?:[-*]|\d+[.)])\s*/, '').trim())
      .filter(Boolean);
    if (items.length === 0) {
      return { toolName: 'TaskAdd', isWrite: false, content: 'Nothing added: give the new entries as "items", a list of short lines.', isError: true };
    }
    // A new request's list: the first TaskAdd of a reply that hasn't worked the list yet
    // moves finished entries to "Earlier", so the list holds this request's work.
    if (this.added.size === 0 && !this.updatedList) host.startNewList();
    for (const task of host.add(items)) this.added.add(task.id);
    return { toolName: 'TaskAdd', isWrite: false, content: `Added ${items.length}. The task list now:\n${taskListLines(host.list())}`, isError: false };
  }

  private executeTaskUpdate(host: ChatTaskHost, args: Record<string, unknown>): ToolResult {
    const number = Number(args.task ?? args.number ?? args.id);
    const status = String(args.status ?? '').trim().toLowerCase().replace(/[ _]/g, '-');
    if (!Number.isInteger(number) || number < 1) {
      return { toolName: 'TaskUpdate', isWrite: false, content: 'Give the entry\'s number on the list as "task".', isError: true };
    }
    if (!AGENT_TASK_STATUSES.includes(status as ChatTaskStatus)) {
      return {
        toolName: 'TaskUpdate',
        isWrite: false,
        content: status === 'dropped'
          ? 'Only the author can drop an entry. If you think it should go, say so in your reply.'
          : 'status must be "open", "in-progress" or "done".',
        isError: true,
      };
    }
    const current = host.list()[number - 1];
    if (!current) {
      return { toolName: 'TaskUpdate', isWrite: false, content: `There is no entry ${number}. The task list:\n${taskListLines(host.list())}`, isError: true };
    }
    if (current.status === 'dropped') {
      return { toolName: 'TaskUpdate', isWrite: false, content: `Entry ${number} was dropped by the author — leave it.`, isError: true };
    }
    const note = typeof args.note === 'string' && args.note.trim() ? args.note.trim() : undefined;
    this.updatedList = true;
    if (status === 'done' && current.status === 'done') {
      // Already done: nothing changes (what landed for it stays).
      return { toolName: 'TaskUpdate', isWrite: false, content: `Entry ${number} is already done — leave it.${this.listNow(host)}`, isError: false };
    }
    const listNow = (): string => this.listNow(host);
    if (status !== 'done') {
      if (status === 'in-progress') {
        this.working = current.id;
        this.startedHere.add(current.id);
      }
      host.update(number, { status: status as ChatTaskStatus, ...(note ? { note } : {}) });
      return { toolName: 'TaskUpdate', isWrite: false, content: `Entry ${number} is now ${status}.${listNow()}`, isError: false };
    }
    // Done: the changes that landed while this entry was being worked on.
    const landed: string[] = [];
    this.log.forEach((change, i) => {
      if (change.kind !== 'failed' && this.madeFor[i] === current.id) landed.push(evidenceLine(change));
    });
    // What landed for it in earlier replies (kept while it was in progress) counts too.
    const earlier = current.status === 'in-progress' ? current.evidence : [];
    landed.unshift(...earlier);

    // Done means its changes landed. The first "done" for an entry whose change
    // failed (and wasn't made good), or that has nothing landed, keeps it in
    // progress with the reason. A second "done" — or one with a note saying why —
    // is taken, so the model can't loop; a change that didn't land is noted on the
    // entry for the author.
    const failedHere = unresolvedFailures(this.log).filter((f) => this.madeFor[this.log.indexOf(f)] === current.id);
    const notLanded = failedHere.map((f) => `\`${f.path}\`${f.before !== undefined ? ` replacing "${excerpt(f.before, 80)}"` : ''} (${f.reason})`).join('; ');
    if ((failedHere.length > 0 || landed.length === 0) && !note && !this.heldDone.has(current.id)) {
      this.heldDone.add(current.id);
      this.working = current.id;
      if (current.status !== 'in-progress') host.update(number, { status: 'in-progress' });
      const why = failedHere.length > 0
        ? `a change made for it didn't land — ${notLanded}. Read the file, copy the passage exactly as it is there, and make the change again; then mark the entry done. `
          + 'If it is no longer needed (the file already says what it should) or can\'t be made, mark it done with a note saying why.'
        : 'no change has landed for it yet. Calls run in the order you send them: mark an entry done only after its change has landed. '
          + 'If this entry needs no change, mark it done with a note saying why.';
      return { toolName: 'TaskUpdate', isWrite: false, content: `Entry ${number} stays in progress: ${why}${listNow()}`, isError: true };
    }
    const entryNote = [note, failedHere.length > 0 ? `didn't land: ${notLanded}` : undefined].filter(Boolean).join(' — ') || undefined;
    if (this.working === current.id) this.working = null;
    host.update(number, { status: 'done', evidence: landed, ...(entryNote ? { note: entryNote } : {}) });
    return {
      toolName: 'TaskUpdate',
      isWrite: false,
      content: (landed.length > 0
        ? `Entry ${number} is done. Landed: ${landed.join('; ')}`
        : note ? `Entry ${number} is done with no change (${note}).` : `Entry ${number} is marked done, but no change has landed for it.`)
        + (failedHere.length > 0 ? ` The list notes for the author what didn't land: ${notLanded}.` : '') + listNow(),
      isError: false,
    };
  }

  private async executeWebSearch(args: Record<string, unknown>): Promise<ToolResult> {
    const query = this.requireString(args, 'query', ['q', 'search', 'search_query']);
    const results = await this.getWebSearcher().search(query);
    return {
      toolName: 'WebSearch',
      filePath: query,
      isWrite: false,
      content: results,
      isError: false,
    };
  }

  // ── Safety helpers ────────────────────────────────────────────────

  /**
   * Resolve a tool path, correcting a near-miss name. Small models sometimes
   * misremember a file or folder name — `source/scene_outline.md` for the real
   * `source/scene-outline.md`, `chapters/03_saturation/` for
   * `chapters/03-saturation/` — and writing it would create a stray copy
   * beside the real file (with none of its history) or a phantom chapter.
   *
   * Each path part that doesn't exist is matched against its siblings, ignoring
   * case and treating `_`, `-` and spaces alike. Exactly one match → use it, and
   * return a note so the model learns the real name. Several → refuse rather
   * than guess. None → the path is new; keep it as written.
   */
  private async resolveNearMiss(rawPath: string): Promise<{ absPath: string; path: string; note?: string }> {
    // Stray spaces or a line break around the name are dropped; tool-call markup
    // in it means the call came apart (the model's own tokens leaked into the
    // argument) — refuse it, so a scene isn't saved under a junk name and the
    // model sends the call again.
    const inputPath = rawPath.trim();
    if (GARBLED_PATH.test(inputPath)) {
      throw new Error(`the tool call came through garbled — its file path has tool-call text in it ("${excerpt(inputPath, 80)}"). `
        + 'Nothing was saved. Send the call again with just the file path (e.g. chapters/04-name/draft.md) and the content.');
    }
    const absPath = this.resolveSafe(inputPath);
    if (await pathExists(absPath)) return { absPath, path: inputPath };

    const root = [this.bookDir, ...this.additionalRoots].find((r) => {
      const rel = path.relative(r, absPath);
      return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
    }) ?? this.bookDir;
    const parts = path.relative(root, absPath).split(path.sep).filter(Boolean);

    let current = root;
    let corrected = false;
    for (const part of parts) {
      const exact = path.join(current, part);
      if (await pathExists(exact)) {
        current = exact;
        continue;
      }
      let siblings: string[] = [];
      try {
        siblings = await fs.readdir(current);
      } catch {
        // Parent doesn't exist either — the rest of the path is new.
      }
      const matches = siblings.filter((name) => name !== part && looseNameKey(name) === looseNameKey(part));
      if (matches.length > 1) {
        throw new Error(
          `"${inputPath}" doesn't exist, and several files are named like it: ${matches.join(', ')}. Use the exact name.`,
        );
      }
      if (matches.length === 1) {
        current = path.join(current, matches[0]);
        corrected = true;
      } else {
        current = exact; // genuinely new from here on
      }
    }

    if (!corrected) return { absPath, path: inputPath };
    const fixed = path.relative(this.bookDir, current).split(path.sep).join('/');
    this.resolveSafe(fixed); // still inside the allowed roots
    return {
      absPath: current,
      path: fixed,
      note: `Note: "${inputPath}" doesn't exist; used the existing "${fixed}". Use this exact name from now on.`,
    };
  }

  /**
   * Resolve a path against the working directory and verify it stays within
   * an allowed root (the working directory or any additional root).
   */
  private resolveSafe(inputPath: string): string {
    const resolved = path.resolve(this.bookDir, inputPath);
    const roots = [this.bookDir, ...this.additionalRoots];
    const allowed = roots.some((root) => {
      const rel = path.relative(root, resolved);
      return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
    });
    if (!allowed) {
      throw new Error(
        `Path traversal blocked: "${inputPath}" resolves outside the allowed directories`,
      );
    }
    return resolved;
  }

  /**
   * Extract a required string argument with robust normalization.
   *
   * Small/medium Ollama models frequently produce malformed arguments:
   * - Nested objects: `{ file_path: { path: "about.json" } }` → extract inner string
   * - JSON strings: `{ file_path: '{"path":"about.json"}' }` → parse and extract
   * - Wrong key names: `{ path: "about.json" }` when `file_path` is expected → try fallbacks
   * - Array wrapping: `{ file_path: ["about.json"] }` → unwrap
   *
   * This method tries progressively harder to extract a usable string value.
   *
   * When `raw` is true, string values are returned verbatim — never parsed
   * as JSON. Used for file-payload fields (Write content) where the string
   * is the literal file content.
   */
  private requireString(
    args: Record<string, unknown>,
    key: string,
    fallbackKeys: string[] = [],
    raw = false,
  ): string {
    // Try the primary key and all fallbacks
    const keysToTry = [key, ...fallbackKeys];

    for (const k of keysToTry) {
      const value = args[k];
      if (value === undefined || value === null) continue;

      const extracted = this.extractStringValue(value, raw);
      if (extracted !== null) return extracted;
    }

    // Last resort: if there's only one string value in args, use it
    const stringValues = Object.values(args).filter((v): v is string => typeof v === 'string');
    if (stringValues.length === 1) {
      return stringValues[0];
    }

    throw new Error(`Missing required argument: ${key} (tried: ${keysToTry.join(', ')})`);
  }

  /**
   * Try to extract a string from a value that may be nested, wrapped, or stringified.
   */
  private extractStringValue(value: unknown, raw = false): string | null {
    // Direct string — happy path
    if (typeof value === 'string') {
      // Could be a JSON-stringified object — try to parse.
      // Skip this path when `raw` is set: the caller (executeWrite for content/text/data)
      // treats the string as the literal file payload and must not walk into it.
      if (!raw && (value.startsWith('{') || value.startsWith('['))) {
        try {
          const parsed = JSON.parse(value);
          const inner = this.extractStringValue(parsed);
          if (inner) return inner;
        } catch {
          // Not valid JSON — use as-is
        }
      }
      return value;
    }

    // Number/boolean — coerce to string
    if (typeof value === 'number' || typeof value === 'boolean') {
      return String(value);
    }

    // Array — unwrap first element
    if (Array.isArray(value) && value.length > 0) {
      return this.extractStringValue(value[0]);
    }

    // Object — try common inner key names, then first string value
    if (typeof value === 'object' && value !== null) {
      const obj = value as Record<string, unknown>;

      // Try well-known inner keys
      const innerKeys = ['path', 'file_path', 'filePath', 'file', 'name', 'content', 'text', 'value'];
      for (const ik of innerKeys) {
        if (typeof obj[ik] === 'string') return obj[ik] as string;
      }

      // Take the first string value found
      for (const v of Object.values(obj)) {
        if (typeof v === 'string') return v;
      }
    }

    return null;
  }
}

/** Whether a path exists on disk. */
async function pathExists(p: string): Promise<boolean> {
  try {
    await fs.access(p);
    return true;
  } catch {
    return false;
  }
}

async function readIfExists(absPath: string): Promise<string | null> {
  try {
    return await fs.readFile(absPath, 'utf-8');
  } catch {
    return null;
  }
}

/** LaTeX symbols in text bound for a Markdown file → Unicode, with a note for the model. */
function convertLatex(text: string): { text: string; note: string } | null {
  const converted = latexSymbolsToUnicode(text);
  if (converted === text) return null;
  return {
    text: converted,
    note: 'Note: LaTeX math in the text (such as $\\rightarrow$) was converted to plain characters. Book files are prose — write symbols as plain text or words, never LaTeX.',
  };
}

/** Tool-call markup or other text no file name has: the call came apart. */
const GARBLED_PATH = /<\||\|>|tool_call|[{}<>\n\r\t]/;

/** A chapter's draft (chapters/<folder>/draft.md). */
const CHAPTER_DRAFT = /^chapters\/[^/]+\/draft\.md$/;

/** Added to Edit and Write when the chat has a task list. */
export const TASK_FIRST = 'Before the first change for a task: put it on the task list with TaskAdd (if it is not there yet) and mark it "in-progress" with TaskUpdate — then call this.';

/** A tool result with a line from the app after it. */
function withNote(result: ToolResult, note: string): ToolResult {
  return { ...result, content: `${result.content}\n\n${note}` };
}

/** A task-list entry for a change made without one, e.g. `Ch 3: change "her skin goes gray"`. */
export function autoTaskText(tool: 'Edit' | 'Write', args: Record<string, unknown>): string {
  const file = String(args.file_path ?? args.path ?? args.file ?? '').trim().replace(/^\.?\//, '');
  const chapter = /^chapters\/(\d+)-[^/]+\/draft\.md$/.exec(file);
  const where = chapter ? `Ch ${Number(chapter[1])}` : file || 'file';
  if (tool === 'Write' && (args.append === true || args.append === 'true')) return chapter ? `${where}: add to the chapter` : `Add to ${where}`;
  if (tool === 'Write') return chapter ? `${where}: write the chapter` : `Write ${where}`;
  const before = typeof args.old_string === 'string' ? args.old_string.replace(/\s+/g, ' ').trim() : '';
  return before ? `${where}: change "${excerpt(before, 60)}"` : `Edit ${where}`;
}

/**
 * A failed call's file path as the change record shows it: when a call comes
 * apart, its whole content can end up in file_path, which isn't a name.
 */
function readablePath(raw: unknown): string {
  const text = typeof raw === 'string' ? raw : '';
  if (!text) return '(unknown file)';
  return text.length > 150 || /[<>{}\n]/.test(text) ? '(a garbled tool call)' : text;
}
