import type {
  ChapterStructureResult,
  IChapterStructureService,
  IFileOrganizerService,
  IFileSystemService,
  IMotifLedgerService,
  IRevisionQueueService,
  IVersionService,
} from '@domain/interfaces';
import {
  FIRST_FREE_FRONT_MATTER_SLOT,
  formatChapterFolder,
  numberSection,
  parseChapterFolder,
  renumberChapterHeading,
  replaceFirstHeading,
  sectionStart,
  slugifyTitle,
  bodyNumberWidth,
  type ChapterSection,
  type ParsedChapterFolder,
} from '@domain/chapterLayout';
import { isChapterFolderPath, normalizeBookPath } from '@domain/bookPaths';

/** "Chapter N" heading to rewrite in `folder`'s draft (folder named as it is once the step's moves are done). */
type HeadingEdit = { folder: string; before: string; after: string };

/**
 * One undoable structural change, as data. Executed in this order:
 * archive → remove → moves (two-phase) → restore → create → headings.
 * That order makes every step's inverse a valid step too.
 */
type Step = {
  label: string;
  /** Folders to move into the archive. */
  archive: string[];
  /** Folders created by an earlier step: deleted if still empty, otherwise archived. */
  remove: string[];
  /** Simultaneous folder renames. */
  moves: { from: string; to: string }[];
  /** Archived chapters to bring back as `folder` (originalFolder = the name references still use). */
  restore: { archivedPath: string; folder: string; originalFolder?: string }[];
  /** New, empty chapter folders. */
  create: string[];
  headings: HeadingEdit[];
  focus: string | null;
};

/** What actually happened — enough to build the inverse step. */
type Executed = {
  step: Step;
  archived: { folder: string; archivedPath: string }[];
  removedEmpty: string[];
  restored: string[];
  headings: HeadingEdit[];
  renamed: Record<string, string>;
  warnings: string[];
};

const MAX_UNDO = 50;
const CHAPTERS = 'chapters';

function emptyStep(label: string): Step {
  return { label, archive: [], remove: [], moves: [], restore: [], create: [], headings: [], focus: null };
}

function invert(done: Executed): Step {
  const { step } = done;
  const backName = (folder: string): string => step.moves.find((m) => m.to === folder)?.from ?? folder;
  return {
    label: step.label,
    archive: [...done.restored],
    remove: [...step.create],
    moves: step.moves.map((m) => ({ from: m.to, to: m.from })),
    restore: done.archived.map((a) => ({ archivedPath: a.archivedPath, folder: a.folder })),
    create: [...done.removedEmpty],
    headings: done.headings.map((h) => ({ folder: backName(h.folder), before: h.after, after: h.before })),
    focus: null,
  };
}

const SECTION_LABEL: Record<ChapterSection, string> = {
  front: 'front matter',
  body: 'story chapters',
  back: 'back matter',
};

/** Thrown when an undo/redo no longer fits the chapters on disk. */
class StaleHistoryError extends Error {}

export class ChapterStructureService implements IChapterStructureService {
  private history = new Map<string, { undo: Step[]; redo: Step[] }>();
  private tempCounter = 0;

  constructor(
    private fs: IFileSystemService,
    private versions: IVersionService,
    private organizer: IFileOrganizerService,
    private revisionQueue: IRevisionQueueService,
    private motifLedger: IMotifLedgerService,
  ) {}

  // ── Operations ──────────────────────────────────────────────────────────

  async reorder(bookSlug: string, section: ChapterSection, orderedFolders: string[]): Promise<ChapterStructureResult> {
    return this.change(bookSlug, async (chapters) => {
      const current = this.movable(chapters, section);
      const same =
        orderedFolders.length === current.length &&
        new Set(orderedFolders).size === current.length &&
        current.every((c) => orderedFolders.includes(c.folder));
      if (!same) throw new Error('The chapter list changed — refresh and try again.');
      const byFolder = new Map(current.map((c) => [c.folder, c]));
      const step = emptyStep('Chapters reordered');
      await this.layoutSection(bookSlug, step, section, current, orderedFolders.map((f) => byFolder.get(f) ?? null), []);
      return step;
    });
  }

  async rename(bookSlug: string, folder: string, title: string): Promise<ChapterStructureResult> {
    return this.change(bookSlug, async (chapters) => {
      const chapter = this.find(chapters, folder);
      if (chapter.fixed) throw new Error(`The ${chapter.number === 0 ? 'copyright page' : 'dedication'} keeps its name.`);
      const slug = slugifyTitle(title);
      if (!slug) throw new Error('Use some letters or numbers in the title.');
      const to = folder.slice(0, folder.length - chapter.titleSlug.length) + slug;
      const step = emptyStep('Chapter renamed');
      if (to !== folder) {
        if (chapters.some((c) => c.folder === to)) throw new Error('Another chapter already has that name.');
        step.moves.push({ from: folder, to });
      }
      step.focus = to;
      return step;
    });
  }

  async insert(
    bookSlug: string,
    anchorFolder: string,
    position: 'before' | 'after',
    title: string,
  ): Promise<ChapterStructureResult> {
    return this.change(bookSlug, async (chapters) => {
      const anchor = this.find(chapters, anchorFolder);
      const slug = slugifyTitle(title);
      if (!slug) throw new Error('Use some letters or numbers in the title.');
      const current = this.movable(chapters, anchor.section);
      let index: number;
      if (anchor.fixed) {
        if (position === 'before' || anchor.number === 0) {
          throw new Error('New front matter goes after the dedication.');
        }
        index = 0;
      } else {
        index = current.findIndex((c) => c.folder === anchor.folder) + (position === 'after' ? 1 : 0);
      }
      const order: (ParsedChapterFolder | null)[] = [...current];
      order.splice(index, 0, null);
      const step = emptyStep('Chapter inserted');
      await this.layoutSection(bookSlug, step, anchor.section, current, order, [slug]);
      step.focus = step.create[0] ?? null;
      return step;
    });
  }

  async moveToSection(bookSlug: string, folder: string, section: ChapterSection): Promise<ChapterStructureResult> {
    return this.change(bookSlug, async (chapters) => {
      const chapter = this.find(chapters, folder);
      if (chapter.fixed) throw new Error("The copyright page and dedication stay in the front matter.");
      if (chapter.section === section) throw new Error(`It's already in the ${SECTION_LABEL[section]}.`);
      const step = emptyStep(`Moved to ${SECTION_LABEL[section]}`);
      // Close the gap it leaves…
      const source = this.movable(chapters, chapter.section);
      await this.layoutSection(
        bookSlug,
        step,
        chapter.section,
        source,
        source.filter((c) => c.folder !== folder),
        [],
      );
      // …and put it at the end of the other section.
      const target = this.movable(chapters, section);
      const to = this.nextFreeFolder(chapters, section, chapter.titleSlug, target);
      step.moves.push({ from: folder, to });
      step.focus = to;
      return step;
    });
  }

  async archive(bookSlug: string, folder: string): Promise<ChapterStructureResult> {
    return this.change(bookSlug, async (chapters) => {
      const chapter = this.find(chapters, folder);
      if (chapter.fixed) throw new Error("The copyright page and dedication can't be archived.");
      const step = emptyStep('Chapter archived');
      step.archive.push(folder);
      const current = this.movable(chapters, chapter.section);
      await this.layoutSection(
        bookSlug,
        step,
        chapter.section,
        current,
        current.filter((c) => c.folder !== folder),
        [],
      );
      return step;
    });
  }

  async restoreArchived(bookSlug: string, archivedPath: string): Promise<ChapterStructureResult> {
    return this.change(bookSlug, async (chapters) => {
      const key = normalizeBookPath(archivedPath);
      const item = (await this.organizer.listArchive(bookSlug)).find((i) => i.archivedPath === key);
      if (!item) throw new Error("That chapter isn't in this book's archive.");
      const originalFolder = item.originalPath.slice(CHAPTERS.length + 1);
      const parsed = parseChapterFolder(originalFolder);
      if (!isChapterFolderPath(item.originalPath) || !parsed) {
        throw new Error("That archived item isn't a chapter.");
      }
      const section: ChapterSection = parsed.fixed ? 'front' : parsed.section;
      // A fixed slot (copyright/dedication) comes back as-is if free; otherwise everything goes at the end.
      const folder =
        parsed.fixed && !chapters.some((c) => c.section === 'front' && c.number === parsed.number)
          ? originalFolder
          : this.nextFreeFolder(chapters, section, parsed.titleSlug, this.movable(chapters, section));
      const step = emptyStep('Chapter restored');
      step.restore.push({ archivedPath: key, folder, originalFolder });
      step.focus = folder;
      return step;
    });
  }

  async undo(bookSlug: string): Promise<ChapterStructureResult | null> {
    return this.replay(bookSlug, 'undo');
  }

  async redo(bookSlug: string): Promise<ChapterStructureResult | null> {
    return this.replay(bookSlug, 'redo');
  }

  // ── Planning helpers ────────────────────────────────────────────────────

  private async listChapters(bookSlug: string): Promise<ParsedChapterFolder[]> {
    let entries;
    try {
      entries = await this.fs.listDirectory(bookSlug, CHAPTERS);
    } catch {
      return []; // no chapters folder yet
    }
    return entries
      .filter((e) => e.isDirectory && !e.name.startsWith('.'))
      .map((e) => parseChapterFolder(e.name))
      .filter((p): p is ParsedChapterFolder => p !== null);
  }

  /** Chapters in a section that can move, in reading order. */
  private movable(chapters: ParsedChapterFolder[], section: ChapterSection): ParsedChapterFolder[] {
    return chapters
      .filter((c) => c.section === section && !c.fixed)
      .sort((a, b) => a.number - b.number || a.folder.localeCompare(b.folder));
  }

  private find(chapters: ParsedChapterFolder[], folder: string): ParsedChapterFolder {
    const chapter = chapters.find((c) => c.folder === folder);
    if (!chapter) throw new Error(`Chapter "${folder}" no longer exists.`);
    return chapter;
  }

  /** Folder name for a chapter appended to the end of `section`. */
  private nextFreeFolder(
    chapters: ParsedChapterFolder[],
    section: ChapterSection,
    titleSlug: string,
    sectionChapters: ParsedChapterFolder[],
  ): string {
    const numbers = sectionChapters.map((c) => c.number);
    const start = sectionStart(section, numbers);
    let next = numbers.length > 0 ? Math.max(...numbers) + 1 : start;
    if (section === 'front') next = Math.max(next, FIRST_FREE_FRONT_MATTER_SLOT);
    let folder = formatChapterFolder(section, next, titleSlug, bodyNumberWidth(next));
    while (chapters.some((c) => c.folder === folder)) {
      next += 1;
      folder = formatChapterFolder(section, next, titleSlug, bodyNumberWidth(next));
    }
    return folder;
  }

  /**
   * Renumber `section` so it reads in `order` (null = a new chapter, titled
   * from `newSlugs` in turn). Adds moves, creates and "Chapter N" heading
   * rewrites to `step`. Numbering keeps the section's existing start.
   */
  private async layoutSection(
    bookSlug: string,
    step: Step,
    section: ChapterSection,
    current: ParsedChapterFolder[],
    order: (ParsedChapterFolder | null)[],
    newSlugs: string[],
  ): Promise<void> {
    const start = sectionStart(section, current.map((c) => c.number));
    const slugs = [...newSlugs];
    const titleSlugs = order.map((c) => c?.titleSlug ?? slugs.shift() ?? 'new-chapter');
    const names = numberSection(section, titleSlugs, start);
    const width = bodyNumberWidth(start + names.length - 1);
    for (let i = 0; i < order.length; i++) {
      const chapter = order[i];
      const to = names[i];
      if (chapter === null) {
        step.create.push(to);
        continue;
      }
      if (chapter.folder !== to) step.moves.push({ from: chapter.folder, to });
      if (section !== 'body') continue;
      const oldIndex = current.findIndex((c) => c.folder === chapter.folder);
      const from = { folderNumber: chapter.number, ordinal: oldIndex + 1 };
      const target = { folderNumber: parseInt(to.slice(0, width), 10), ordinal: i + 1 };
      if (from.folderNumber === target.folderNumber && from.ordinal === target.ordinal) continue;
      let draft: string;
      try {
        draft = await this.fs.readFile(bookSlug, `${CHAPTERS}/${chapter.folder}/draft.md`);
      } catch {
        continue; // no draft yet — no heading to fix
      }
      const change = renumberChapterHeading(draft, from, target);
      if (change) step.headings.push({ folder: to, ...change });
    }
  }

  // ── Execution ───────────────────────────────────────────────────────────

  private stacks(bookSlug: string): { undo: Step[]; redo: Step[] } {
    let s = this.history.get(bookSlug);
    if (!s) {
      s = { undo: [], redo: [] };
      this.history.set(bookSlug, s);
    }
    return s;
  }

  private result(bookSlug: string, label: string, done: Executed): ChapterStructureResult {
    const s = this.stacks(bookSlug);
    return {
      label,
      renamed: done.renamed,
      focus: done.step.focus,
      warnings: done.warnings,
      canUndo: s.undo.length > 0,
      canRedo: s.redo.length > 0,
    };
  }

  private assertNotBusy(bookSlug: string): void {
    if (this.organizer.isBusy(bookSlug)) {
      throw new Error("An agent is working on this book right now. Try again when it's finished.");
    }
  }

  private async change(
    bookSlug: string,
    plan: (chapters: ParsedChapterFolder[]) => Promise<Step>,
  ): Promise<ChapterStructureResult> {
    return this.organizer.runExclusive(bookSlug, async () => {
      this.assertNotBusy(bookSlug);
      const step = await plan(await this.listChapters(bookSlug));
      const done = await this.execute(bookSlug, step);
      const s = this.stacks(bookSlug);
      s.undo.push(invert(done));
      if (s.undo.length > MAX_UNDO) s.undo.shift();
      s.redo = [];
      return this.result(bookSlug, step.label, done);
    });
  }

  private async replay(bookSlug: string, direction: 'undo' | 'redo'): Promise<ChapterStructureResult | null> {
    return this.organizer.runExclusive(bookSlug, async () => {
      const s = this.stacks(bookSlug);
      const from = direction === 'undo' ? s.undo : s.redo;
      const to = direction === 'undo' ? s.redo : s.undo;
      const step = from.pop();
      if (!step) return null;
      this.assertNotBusyKeeping(bookSlug, from, step);
      let done: Executed;
      try {
        done = await this.execute(bookSlug, step);
      } catch (err) {
        if (err instanceof StaleHistoryError) {
          s.undo = [];
          s.redo = [];
          throw new Error(`The chapters have changed since then, so this can't be ${direction === 'undo' ? 'undone' : 'redone'}.`);
        }
        from.push(step); // a transient failure — keep it so the user can retry
        throw err;
      }
      to.push(invert(done));
      const label = direction === 'undo' ? `Undid: ${step.label}` : `Redid: ${step.label}`;
      return this.result(bookSlug, label, done);
    });
  }

  private assertNotBusyKeeping(bookSlug: string, stack: Step[], step: Step): void {
    if (this.organizer.isBusy(bookSlug)) {
      stack.push(step);
      this.assertNotBusy(bookSlug);
    }
  }

  /** Check the step still fits what's on disk before touching anything. */
  private async validate(bookSlug: string, step: Step): Promise<void> {
    const present = new Set(
      (await this.listChapterFolderNames(bookSlug)),
    );
    const leaving = new Set([...step.archive, ...step.remove, ...step.moves.map((m) => m.from)]);
    for (const f of leaving) {
      if (!present.has(f)) throw new StaleHistoryError(`Chapter "${f}" is missing.`);
    }
    const staying = [...present].filter((f) => !leaving.has(f));
    const arriving = [...step.moves.map((m) => m.to), ...step.restore.map((r) => r.folder), ...step.create];
    const seen = new Set(staying);
    for (const f of arriving) {
      if (seen.has(f)) throw new StaleHistoryError(`A chapter called "${f}" already exists.`);
      seen.add(f);
    }
    for (const r of step.restore) {
      if ((await this.fs.getPathKind(bookSlug, r.archivedPath)) !== 'directory') {
        throw new StaleHistoryError(`"${r.archivedPath}" is no longer in the archive.`);
      }
    }
  }

  private async listChapterFolderNames(bookSlug: string): Promise<string[]> {
    try {
      return (await this.fs.listDirectory(bookSlug, CHAPTERS)).filter((e) => e.isDirectory).map((e) => e.name);
    } catch {
      return [];
    }
  }

  /**
   * Carry out a step. Any failure before the reference updates rolls back
   * everything already done, in reverse. Reference updates come last and
   * only produce warnings — the chapters themselves are already consistent.
   */
  private async execute(bookSlug: string, step: Step): Promise<Executed> {
    await this.validate(bookSlug, step);
    const journal: (() => Promise<void>)[] = [];
    const done: Executed = { step, archived: [], removedEmpty: [], restored: [], headings: [], renamed: {}, warnings: [] };
    const path = (folder: string): string => `${CHAPTERS}/${folder}`;

    try {
      for (const folder of step.archive) {
        const archivedPath = await this.organizer.archiveUnchecked(bookSlug, path(folder), true);
        done.archived.push({ folder, archivedPath });
        journal.push(() => this.organizer.restoreUnchecked(bookSlug, archivedPath, path(folder)).then(() => undefined));
      }

      for (const folder of step.remove) {
        const contents = await this.fs.listDirectory(bookSlug, path(folder));
        if (contents.length === 0) {
          await this.fs.deletePath(bookSlug, path(folder));
          await this.versions.deleteHistory(bookSlug, path(folder));
          done.removedEmpty.push(folder);
          journal.push(() => this.fs.makeDirectory(bookSlug, path(folder)));
        } else {
          // The author has started writing in it — keep their words in the archive.
          const archivedPath = await this.organizer.archiveUnchecked(bookSlug, path(folder), true);
          done.archived.push({ folder, archivedPath });
          done.warnings.push(`"${folder}" already had writing in it, so it was archived instead of deleted.`);
          journal.push(() => this.organizer.restoreUnchecked(bookSlug, archivedPath, path(folder)).then(() => undefined));
        }
      }

      // Two phases through temporary names so 03→04 and 04→03 never collide.
      const moves = step.moves.filter((m) => m.from !== m.to);
      const temps = moves.map((m) => `.restructure-${Date.now().toString(36)}-${++this.tempCounter}-${m.to}`);
      for (let i = 0; i < moves.length; i++) {
        await this.organizer.relocate(bookSlug, path(moves[i].from), path(temps[i]));
        const from = moves[i].from;
        journal.push(() => this.organizer.relocate(bookSlug, path(temps[i]), path(from)));
      }
      for (let i = 0; i < moves.length; i++) {
        await this.organizer.relocate(bookSlug, path(temps[i]), path(moves[i].to));
        const to = moves[i].to;
        journal.push(() => this.organizer.relocate(bookSlug, path(to), path(temps[i])));
      }
      for (const m of moves) done.renamed[m.from] = m.to;

      for (const r of step.restore) {
        await this.organizer.restoreUnchecked(bookSlug, r.archivedPath, path(r.folder));
        done.restored.push(r.folder);
        if (r.originalFolder && r.originalFolder !== r.folder) done.renamed[r.originalFolder] = r.folder;
        journal.push(() => this.organizer.archiveUnchecked(bookSlug, path(r.folder), true).then(() => undefined));
      }

      for (const folder of step.create) {
        await this.fs.makeDirectory(bookSlug, path(folder));
        journal.push(() => this.fs.deletePath(bookSlug, path(folder)));
      }

      for (const h of step.headings) {
        const draftPath = `${path(h.folder)}/draft.md`;
        let content: string;
        try {
          content = await this.fs.readFile(bookSlug, draftPath);
        } catch {
          continue; // draft gone — nothing to fix
        }
        const next = replaceFirstHeading(content, h.before, h.after);
        if (next === null) continue; // the author changed the heading since — leave it
        await this.fs.writeFile(bookSlug, draftPath, next);
        // Record it as an author-side change so the agent baseline isn't moved by the watcher.
        await this.versions.snapshotContent(bookSlug, draftPath, next, 'user');
        done.headings.push(h);
        journal.push(async () => {
          await this.fs.writeFile(bookSlug, draftPath, content);
          await this.versions.snapshotContent(bookSlug, draftPath, content, 'user');
        });
      }
    } catch (err) {
      for (const undoAction of journal.reverse()) {
        try {
          await undoAction();
        } catch (rollbackErr) {
          console.error('[ChapterStructure] Rollback step failed:', rollbackErr);
        }
      }
      throw err;
    }

    if (Object.keys(done.renamed).length > 0) {
      await this.updateReferences(bookSlug, done.renamed, done.warnings);
    }
    return done;
  }

  /** Point everything that names chapters by folder at the new names. */
  private async updateReferences(bookSlug: string, renamed: Record<string, string>, warnings: string[]): Promise<void> {
    const updaters: [string, () => Promise<void>][] = [
      ['the revision plan', () => this.revisionQueue.rewriteChapterReferences(bookSlug, renamed)],
      ['the motif ledger', () => this.motifLedger.rewriteChapterReferences(bookSlug, renamed)],
    ];
    for (const [what, run] of updaters) {
      try {
        await run();
      } catch (err) {
        console.error(`[ChapterStructure] Could not update ${what}:`, err);
        warnings.push(`Couldn't update chapter names in ${what}.`);
      }
    }
  }
}
