/**
 * Pure rules about paths inside a book folder: which files agents and the
 * pipeline rely on by name, where archived items live, and which Explorer
 * actions each file or folder may offer. No Node.js dependencies, so the
 * renderer may import these values too.
 */
import { MULTI_CALL_SCRATCH_DIR, PHASE_OUTPUT_FILES } from './constants';

/** Book-level folder that holds archived files and folders, mirroring their original paths. */
export const BOOK_ARCHIVE_DIR = '_archive';

/** Index of archived items (original path, archived path, time) kept inside the archive folder. */
export const ARCHIVE_INDEX_PATH = `${BOOK_ARCHIVE_DIR}/.archive-index.json`;

/** Journal of an in-progress chapter restructure (see ChapterStructureService). */
export const RESTRUCTURE_JOURNAL_PATH = `${BOOK_ARCHIVE_DIR}/.restructure-journal.json`;

/** Top-level folders every book is built around. They can't be renamed, moved or archived. */
export const STRUCTURAL_FOLDERS: readonly string[] = ['source', 'chapters', 'dist', 'assets'];

/**
 * Source files listed in the agent project manifest — agents are told these
 * exist and read them by name. FileSystemService.getProjectManifest walks
 * exactly this list.
 */
export const AGENT_MANIFEST_FILES: readonly string[] = [
  'source/pitch.md',
  'source/voice-profile.md',
  'source/scene-outline.md',
  'source/story-plan.md',
  'source/story-bible.md',
  'source/reader-report.md',
  'source/dev-report.md',
  'source/audit-report.md',
  'source/revision-prompts.md',
  'source/style-sheet.md',
  'source/project-tasks.md',
  'source/metadata.md',
  'about.json',
];

/**
 * Archived report copies the pipeline uses to tell the first and second
 * revision cycles apart (PipelineService phase detection).
 */
export const PIPELINE_DETECTION_FILES: readonly string[] = [
  'source/reader-report-v1.md',
  'source/dev-report-v1.md',
  'source/project-tasks-v1.md',
  'source/revision-prompts-v1.md',
];

/** State files the app itself reads and writes by name. */
export const APP_STATE_FILES: readonly string[] = [
  'pipeline-state.json',
  'source/motif-ledger.json',
  'source/revision-plan-cache.json',
  'source/revision-queue-state.json',
  'source/.revision-plan-cache.json',
  'source/.revision-queue-state.json',
];

/** Folders whose contents the app enumerates by convention. */
export const AGENT_CRITICAL_FOLDERS: readonly string[] = [MULTI_CALL_SCRATCH_DIR, 'source/query-letters'];

/** Every file agents or the pipeline look up by its exact path. */
export const AGENT_CRITICAL_FILES: ReadonlySet<string> = new Set<string>([
  ...Object.values(PHASE_OUTPUT_FILES).flatMap((files) => files ?? []),
  ...AGENT_MANIFEST_FILES,
  ...PIPELINE_DETECTION_FILES,
  ...APP_STATE_FILES,
]);

const CHAPTER_FOLDER_RE = /^chapters\/[^/]+$/;
const CHAPTER_FILE_RE = /^chapters\/[^/]+\/(draft|notes)\.md$/;

/** Normalise a book-relative path: forward slashes, no leading `./` or trailing slash. */
export function normalizeBookPath(p: string): string {
  return p.replace(/\\/g, '/').replace(/^\.\/+/, '').replace(/\/+$/, '');
}

/** True for the archive folder itself or anything inside it. */
export function isArchivePath(p: string): boolean {
  const n = normalizeBookPath(p);
  return n === BOOK_ARCHIVE_DIR || n.startsWith(`${BOOK_ARCHIVE_DIR}/`);
}

/** True for a chapter folder directly under `chapters/` (e.g. `chapters/03-saturation`). */
export function isChapterFolderPath(p: string): boolean {
  return CHAPTER_FOLDER_RE.test(normalizeBookPath(p));
}

/** True when `p` is `prefix` itself or lies underneath it. */
export function isSameOrInside(p: string, prefix: string): boolean {
  const n = normalizeBookPath(p);
  const pre = normalizeBookPath(prefix);
  return n === pre || n.startsWith(`${pre}/`);
}

/**
 * True for files agents or the pipeline find by name: phase outputs, manifest
 * sources, pipeline detection copies, app state, chapter draft/notes, the
 * built manuscript, and anything inside a conventionally-enumerated folder.
 */
export function isAgentCriticalPath(p: string, bookSlug: string): boolean {
  const n = normalizeBookPath(p);
  if (AGENT_CRITICAL_FILES.has(n)) return true;
  if (CHAPTER_FILE_RE.test(n)) return true;
  if (n === `dist/${bookSlug}.md`) return true;
  return AGENT_CRITICAL_FOLDERS.some((folder) => isSameOrInside(n, folder));
}

/** True for folders that hold the book together (top-level, chapter folders, agent folders, the archive). */
export function isProtectedFolder(p: string): boolean {
  const n = normalizeBookPath(p);
  return (
    STRUCTURAL_FOLDERS.includes(n) ||
    n === BOOK_ARCHIVE_DIR ||
    isChapterFolderPath(n) ||
    AGENT_CRITICAL_FOLDERS.includes(n)
  );
}

/** What the Explorer ⋯ menu may offer for one file or folder. */
export type FileActionPolicy = {
  canRename: boolean;
  canMove: boolean;
  canDuplicate: boolean;
  canArchive: boolean;
  /** Plain-language warning shown before archiving a file agents rely on, or null. */
  archiveWarning: string | null;
};

export const AGENT_FILE_ARCHIVE_WARNING =
  "Agents look for this file by name. While it's archived they won't find it, and parts of the pipeline may stop working until you restore it.";

/**
 * Decide which Explorer actions apply to a book-relative path. Show in file
 * manager and Copy path are always allowed and so aren't listed.
 */
export function getFileActionPolicy(p: string, isDirectory: boolean, bookSlug: string): FileActionPolicy {
  const n = normalizeBookPath(p);
  const none: FileActionPolicy = {
    canRename: false,
    canMove: false,
    canDuplicate: false,
    canArchive: false,
    archiveWarning: null,
  };
  if (n === '' || isArchivePath(n)) return none;

  if (isDirectory) {
    if (isProtectedFolder(n)) return none;
    // A folder holding agent-critical files can't move — the files would vanish from their known paths.
    if (AGENT_CRITICAL_FOLDERS.some((folder) => isSameOrInside(folder, n))) return none;
    if ([...AGENT_CRITICAL_FILES].some((file) => isSameOrInside(file, n))) return none;
    return { canRename: true, canMove: true, canDuplicate: true, canArchive: true, archiveWarning: null };
  }

  if (isAgentCriticalPath(n, bookSlug)) {
    return {
      canRename: false,
      canMove: false,
      canDuplicate: true,
      canArchive: true,
      archiveWarning: AGENT_FILE_ARCHIVE_WARNING,
    };
  }
  return { canRename: true, canMove: true, canDuplicate: true, canArchive: true, archiveWarning: null };
}

/**
 * True when Explorer "Move to…" may put things into `folder` ('' = book
 * root). Excluded: the archive (use Archive), `chapters/` and its chapter
 * folders (chapter structure is changed from the Manuscript, and stray
 * files there get swept up by ChapterValidator), and folders the app
 * enumerates by convention.
 */
export function isValidMoveDestination(folder: string): boolean {
  const n = normalizeBookPath(folder);
  if (isArchivePath(n)) return false;
  if (isSameOrInside(n, 'chapters')) return false;
  return !AGENT_CRITICAL_FOLDERS.some((critical) => isSameOrInside(n, critical));
}

/** Split `name.ext` into base and extension (`.ext`, or '' for none/dotfiles). */
export function splitExtension(name: string): { base: string; ext: string } {
  const dot = name.lastIndexOf('.');
  if (dot <= 0) return { base: name, ext: '' };
  return { base: name.slice(0, dot), ext: name.slice(dot) };
}

const CHAPTER_CONTENT_RE = /^chapters\/[^/]+\/(.+\/)?[^/]+$/;

/**
 * True for a file inside a chapter folder whose name the automatic chapter
 * tidy-up (ChapterValidator, run after each Verity turn) would rename to
 * draft.md/notes.md — or delete as a duplicate. It leaves `draft.md`,
 * `notes.md`, `draft-*.md` and `notes-*.md` alone.
 */
export function isTidiedChapterFileName(p: string): boolean {
  const n = normalizeBookPath(p);
  if (!CHAPTER_CONTENT_RE.test(n)) return false;
  const lower = n.slice(n.lastIndexOf('/') + 1).toLowerCase();
  if (!lower.endsWith('.md') || !/^(draft|notes|chapter|section)/.test(lower)) return false;
  return !(lower === 'draft.md' || lower === 'notes.md' || lower.startsWith('draft-') || lower.startsWith('notes-'));
}

/**
 * A copy or numbered variant of `name` for `folder`: "pitch (copy).md",
 * "pitch (copy 2).md", "pitch (2).md". Inside chapter folders, drafts and
 * notes get hyphenated names ("draft-copy.md", "draft-2.md") so the chapter
 * tidy-up doesn't rename or delete them.
 */
export function variantName(
  folder: string,
  name: string,
  isDirectory: boolean,
  variant: { kind: 'copy' | 'numbered'; n: number },
): string {
  const { base, ext } = isDirectory ? { base: name, ext: '' } : splitExtension(name);
  const inChapter =
    !isDirectory &&
    (isChapterFolderPath(folder) || normalizeBookPath(folder).startsWith('chapters/')) &&
    ext.toLowerCase() === '.md' &&
    /^(draft|notes)/i.test(base);
  if (variant.kind === 'copy') {
    if (inChapter) return variant.n <= 1 ? `${base}-copy${ext}` : `${base}-copy-${variant.n}${ext}`;
    return variant.n <= 1 ? `${base} (copy)${ext}` : `${base} (copy ${variant.n})${ext}`;
  }
  return inChapter ? `${base}-${variant.n}${ext}` : `${base} (${variant.n})${ext}`;
}

/**
 * Validate a new file or folder name typed by the user. Returns a
 * plain-language problem, or null when the name is usable.
 */
export function validateEntryName(name: string): string | null {
  const trimmed = name.trim();
  if (!trimmed) return 'Type a name.';
  if (trimmed === '.' || trimmed === '..') return 'That name is reserved.';
  if (/[/\\]/.test(trimmed)) return "Names can't contain / or \\.";
  if (/[<>:"|?*]/.test(trimmed) || /[\u0000-\u001f]/.test(trimmed)) return 'That name has a character files can’t use.';
  if (trimmed.startsWith(BOOK_ARCHIVE_DIR)) return 'Names starting with _archive are reserved.';
  if (trimmed.length > 200) return 'That name is too long.';
  return null;
}

/**
 * A file or folder name compared loosely: case-insensitive, with `_`, `-` and
 * spaces alike. `scene_outline.md`, `Scene Outline.md` and `scene-outline.md`
 * share a key — names a model may confuse for one another.
 */
export function looseNameKey(name: string): string {
  return name.toLowerCase().replace(/[\s_-]+/g, '-');
}
