import type { IFileSystemService } from '@domain/interfaces';
import type { FileEntry } from '@domain/types';

type GuardFs = Pick<
  IFileSystemService,
  'readFile' | 'writeFile' | 'deleteFile' | 'fileExists' | 'listDirectory' | 'getAbsolutePath'
>;

/** Text files whose content the guard can snapshot and put back. */
const TEXT_FILE = /\.(md|txt|json)$/i;

export type GuardReport = {
  /** Protected files whose earlier content was put back. */
  restored: string[];
  /** Files the agent created inside a protected area, removed again. */
  removed: string[];
  /** Protected files that changed but could not be put back. */
  failed: string[];
};

/**
 * Keeps an agent from changing files it must not touch during one turn.
 *
 * Before the agent runs, `capture()` snapshots the protected files (e.g. the
 * pitch and every chapter). `enforce()` is then given the paths the agent
 * wrote to: any protected one that changed gets its earlier content back,
 * and any file the agent created inside a protected area is removed.
 *
 * Only paths the agent itself wrote are checked, so edits the author makes in
 * the editor while the agent is running are left alone. The one exception is
 * a protected file that vanished: `sweepDeleted()` puts those back, since the
 * agent may delete through shell commands that are not reported as writes.
 */
export class ProtectedFileGuard {
  /** Paths already reported as impossible to restore (reported once). */
  private readonly failed = new Set<string>();

  private constructor(
    private readonly fs: GuardFs,
    private readonly bookSlug: string,
    private readonly files: readonly string[],
    private readonly dirs: readonly string[],
    private readonly snapshot: Map<string, string>,
    private readonly existing: Set<string>,
  ) {}

  /** Snapshot the protected files of a book. */
  static async capture(
    fs: GuardFs,
    bookSlug: string,
    files: readonly string[],
    dirs: readonly string[],
  ): Promise<ProtectedFileGuard> {
    const snapshot = new Map<string, string>();
    const existing = new Set<string>();

    const remember = async (relativePath: string): Promise<void> => {
      existing.add(relativePath);
      if (!TEXT_FILE.test(relativePath)) return;
      try {
        snapshot.set(relativePath, await fs.readFile(bookSlug, relativePath));
      } catch (err) {
        console.error(`[ProtectedFileGuard] Could not snapshot ${relativePath}:`, err);
      }
    };

    for (const file of files) {
      if (await fs.fileExists(bookSlug, file)) await remember(file);
    }
    for (const dir of dirs) {
      for (const file of await listFilesUnder(fs, bookSlug, dir.replace(/\/+$/, ''))) {
        await remember(file);
      }
    }

    return new ProtectedFileGuard(fs, bookSlug, files, dirs, snapshot, existing);
  }

  /** Whether a book-relative path is protected. */
  isProtected(relativePath: string): boolean {
    return this.files.includes(relativePath) || this.dirs.some((d) => relativePath.startsWith(d));
  }

  /**
   * Map a path reported by a provider (absolute, or relative to the book) to a
   * book-relative path. Returns null for paths outside this book.
   */
  toBookRelative(reportedPath: string): string | null {
    const p = reportedPath.replace(/\\/g, '/');
    const isAbsolute = p.startsWith('/') || /^[A-Za-z]:\//.test(p);
    if (isAbsolute) {
      const root = this.fs.getAbsolutePath(this.bookSlug, '').replace(/\\/g, '/').replace(/\/+$/, '');
      const caseInsensitive = /^[A-Za-z]:\//.test(root);
      const hay = caseInsensitive ? p.toLowerCase() : p;
      const prefix = (caseInsensitive ? root.toLowerCase() : root) + '/';
      if (!hay.startsWith(prefix)) return null;
      return normalizeRelative(p.slice(prefix.length));
    }
    return normalizeRelative(p);
  }

  /**
   * Put back protected files among `reportedPaths` that the agent changed.
   * A path is checked every time it is reported, so a second write to the
   * same file is caught too; unchanged files produce no finding.
   */
  async enforce(reportedPaths: Iterable<string>): Promise<GuardReport> {
    const report: GuardReport = { restored: [], removed: [], failed: [] };
    const seen = new Set<string>();
    for (const reported of reportedPaths) {
      const rel = this.toBookRelative(reported);
      if (rel === null || !this.isProtected(rel) || seen.has(rel) || this.failed.has(rel)) continue;
      seen.add(rel);
      await this.restore(rel, report);
    }
    return report;
  }

  /** Put back protected files that existed before the turn and are now gone. */
  async sweepDeleted(): Promise<GuardReport> {
    const report: GuardReport = { restored: [], removed: [], failed: [] };
    for (const rel of this.snapshot.keys()) {
      if (this.failed.has(rel)) continue;
      try {
        if (await this.fs.fileExists(this.bookSlug, rel)) continue;
      } catch (err) {
        console.error(`[ProtectedFileGuard] Could not check ${rel}:`, err);
        continue;
      }
      await this.restore(rel, report);
    }
    return report;
  }

  private async restore(rel: string, report: GuardReport): Promise<void> {
    try {
      const existsNow = await this.fs.fileExists(this.bookSlug, rel);
      const before = this.snapshot.get(rel);

      if (before !== undefined) {
        const now = existsNow ? await this.fs.readFile(this.bookSlug, rel) : null;
        if (now === before) return; // unchanged (e.g. a rejected write)
        await this.fs.writeFile(this.bookSlug, rel, before);
        report.restored.push(rel);
        return;
      }

      if (this.existing.has(rel)) {
        // Existed before but could not be snapshotted (binary or unreadable).
        this.failed.add(rel);
        report.failed.push(rel);
        return;
      }

      if (existsNow) {
        await this.fs.deleteFile(this.bookSlug, rel);
        report.removed.push(rel);
      }
    } catch (err) {
      console.error(`[ProtectedFileGuard] Could not restore ${rel}:`, err);
      this.failed.add(rel);
      report.failed.push(rel);
    }
  }
}

/** True when a guard report contains anything worth telling the author. */
export function hasGuardFindings(report: GuardReport): boolean {
  return report.restored.length + report.removed.length + report.failed.length > 0;
}

/** Plain-language notice for the author about what the guard did. */
export function describeGuardReport(
  report: GuardReport,
  agentName: string,
  /** What kind of session it was, and where it must not add files. */
  where: { session: string; area: string } = { session: 'a planning session', area: 'your written chapters' },
): string {
  const parts: string[] = [];
  const list = (paths: string[]) => paths.map((p) => `\`${p}\``).join(', ');
  if (report.restored.length > 0) {
    parts.push(`${agentName} changed ${list(report.restored)}, which ${where.session} must not touch. The earlier version has been put back.`);
  }
  if (report.removed.length > 0) {
    parts.push(`${agentName} created ${list(report.removed)} inside ${where.area}. It has been removed.`);
  }
  if (report.failed.length > 0) {
    parts.push(`${agentName} changed ${list(report.failed)} and it could not be put back automatically. Use Version History to restore it.`);
  }
  return parts.join(' ');
}

async function listFilesUnder(fs: GuardFs, bookSlug: string, dir: string): Promise<string[]> {
  let entries: FileEntry[];
  try {
    // A missing directory lists as empty.
    entries = await fs.listDirectory(bookSlug, dir);
  } catch (err) {
    console.error(`[ProtectedFileGuard] Could not list ${dir}:`, err);
    return [];
  }
  const out: string[] = [];
  const walk = async (list: FileEntry[]): Promise<void> => {
    for (const entry of list) {
      if (!entry.isDirectory) {
        out.push(entry.path.replace(/\\/g, '/'));
        continue;
      }
      let children = entry.children;
      if (children === undefined) {
        try {
          children = await fs.listDirectory(bookSlug, entry.path);
        } catch (err) {
          console.error(`[ProtectedFileGuard] Could not list ${entry.path}:`, err);
          children = [];
        }
      }
      await walk(children);
    }
  };
  await walk(entries);
  return out;
}

/** Collapse `./` and `..` segments. Returns null if the path escapes its root. */
function normalizeRelative(p: string): string | null {
  const out: string[] = [];
  for (const segment of p.split('/')) {
    if (segment === '' || segment === '.') continue;
    if (segment === '..') {
      if (out.length === 0) return null;
      out.pop();
      continue;
    }
    out.push(segment);
  }
  return out.length > 0 ? out.join('/') : null;
}
