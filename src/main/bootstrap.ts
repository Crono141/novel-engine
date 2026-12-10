import { mkdir, readdir, copyFile, readFile, writeFile, access, rename, stat } from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { constants as fsConstants } from 'node:fs';

const INITIALIZED_FLAG = '.initialized';

/**
 * Bundled alongside the agent prompts: lower-case file name -> SHA-256 of
 * every version of that prompt ever shipped. Regenerate with
 * `node scripts/agent-shipped-versions.mjs` after editing anything in agents/.
 */
export const SHIPPED_VERSIONS_FILE = 'shipped-versions.json';

type ShippedVersions = Record<string, string[]>;

/** SHA-256 of an agent prompt, with CRLF normalized so checkouts on Windows hash the same. */
export function hashAgentContent(content: string): string {
  return createHash('sha256').update(content.replace(/\r\n/g, '\n'), 'utf8').digest('hex');
}

async function loadShippedVersions(agentsSourceDir: string): Promise<ShippedVersions | null> {
  const file = path.join(agentsSourceDir, SHIPPED_VERSIONS_FILE);
  try {
    const parsed: unknown = JSON.parse(await readFile(file, 'utf-8'));
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      console.warn(`[bootstrap] ${SHIPPED_VERSIONS_FILE} is not an object; agent prompts will not be updated.`);
      return null;
    }
    const result: ShippedVersions = {};
    for (const [name, hashes] of Object.entries(parsed as Record<string, unknown>)) {
      if (Array.isArray(hashes)) {
        result[name.toLowerCase()] = hashes.filter((h): h is string => typeof h === 'string');
      }
    }
    return result;
  } catch (err: unknown) {
    console.warn(
      `[bootstrap] Could not read ${SHIPPED_VERSIONS_FILE}; existing agent prompts will not be updated:`,
      err instanceof Error ? err.message : err,
    );
    return null;
  }
}

const AUTHOR_PROFILE_TEMPLATE = `# Author Profile

Describe your writing voice, themes, genres, and style here.
This is loaded by Spark and Quill to understand your creative DNA.
`;

/**
 * Check whether the first-run bootstrap has already completed.
 * Returns `true` if the `.initialized` flag file does NOT exist.
 */
export async function needsBootstrap(userDataPath: string): Promise<boolean> {
  try {
    await access(path.join(userDataPath, INITIALIZED_FLAG), fsConstants.F_OK);
    return false;
  } catch {
    // ENOENT — flag file doesn't exist, bootstrap needed
    return true;
  }
}

/**
 * Bring the user's `custom-agents/` directory up to date with the bundled
 * agent `.md` files in `agentsSourceDir`. Runs on every startup, idempotent.
 *
 * - A missing file is copied in (new prompts reach existing installs).
 * - An existing file that is byte-for-byte a version the app once shipped
 *   (per `shipped-versions.json`) is an untouched default, so it is replaced
 *   with the current bundled version (edited prompts reach existing installs).
 * - Any other existing file was edited by the user and is left alone.
 *
 * Without a readable `shipped-versions.json`, existing files are never
 * replaced (the old behaviour).
 *
 * This is intentionally separate from the one-time bootstrap so that users
 * who ran the app before the source directory was properly populated can
 * recover automatically without manual intervention.
 */
export async function ensureAgents(agentsDir: string, agentsSourceDir: string): Promise<void> {
  // Ensure the destination directory exists (idempotent).
  await mkdir(agentsDir, { recursive: true });

  // One-time rename migration: standardize agent filenames to UPPER-CASE.md.
  // Compares against readdir's exact on-disk names — access() would match
  // case-insensitively on APFS/NTFS and silently skip these case-only renames.
  const AGENT_RENAMES: [string, string][] = [
    ['FORGE.MD', 'FORGE.md'],
    ['Quill.md', 'QUILL.md'],
  ];
  const existingNames = new Set(await readdir(agentsDir));
  for (const [oldName, newName] of AGENT_RENAMES) {
    // Skip if there's nothing to migrate, or if both files genuinely coexist
    // (possible only on case-sensitive filesystems — partial migration state).
    if (!existingNames.has(oldName) || existingNames.has(newName)) continue;
    await rename(path.join(agentsDir, oldName), path.join(agentsDir, newName));
  }

  let entries: string[];
  try {
    entries = await readdir(agentsSourceDir);
  } catch (err: unknown) {
    if (err instanceof Error && 'code' in err && (err as NodeJS.ErrnoException).code === 'ENOENT') {
      console.warn('[bootstrap] Agent source directory not found:', agentsSourceDir);
      return;
    }
    throw err;
  }

  /** Files to skip during agent restoration — legacy files that should not be copied. */
  const SKIP_FILES = new Set(['VERITY-LEGACY.md']);

  const mdFiles = entries.filter((f) => (f.endsWith('.md') || f.endsWith('.MD')) && !SKIP_FILES.has(f));
  const shipped = await loadShippedVersions(agentsSourceDir);

  await Promise.all(
    mdFiles.map(async (filename) => {
      const src = path.join(agentsSourceDir, filename);
      const dest = path.join(agentsDir, filename);
      try {
        // COPYFILE_EXCL: only copies when the user does not have the file yet.
        await copyFile(src, dest, fsConstants.COPYFILE_EXCL);
        return;
      } catch (err: unknown) {
        if (!(err instanceof Error && 'code' in err && (err as NodeJS.ErrnoException).code === 'EEXIST')) {
          throw err;
        }
      }

      // The user already has this file. Replace it only if it is an untouched
      // earlier default; anything else is a customisation and stays.
      if (!shipped) return;
      const [installed, bundled] = await Promise.all([readFile(dest, 'utf-8'), readFile(src, 'utf-8')]);
      const installedHash = hashAgentContent(installed);
      if (installedHash === hashAgentContent(bundled)) return; // already current
      if (!(shipped[filename.toLowerCase()] ?? []).includes(installedHash)) {
        console.log(`[bootstrap] Keeping customised agent prompt ${filename} (not updated to the new default).`);
        return;
      }
      await copyFile(src, dest);
      console.log(`[bootstrap] Updated agent prompt ${filename} to the new default.`);
    }),
  );
}

/**
 * Perform first-run initialization:
 *
 * 1. Create `books/` and `custom-agents/` directories.
 * 2. Copy bundled agent `.md` files into `custom-agents/` via `ensureAgents`.
 * 3. Create a template `author-profile.md` (skip if already present).
 * 4. Create `active-book.json` pointing to no book (skip if already present).
 * 5. Write the `.initialized` flag with the current ISO timestamp.
 *
 * `agentsSourceDir` — the directory containing the bundled agent `.md` files.
 * In production this is `process.resourcesPath/agents`; in dev it is
 * `{projectRoot}/agents` (the directory tracked in source control).
 */
export async function bootstrap(userDataPath: string, agentsSourceDir: string): Promise<void> {
  const booksDir = path.join(userDataPath, 'books');
  const agentsDir = path.join(userDataPath, 'custom-agents');

  // 1. Create directories (recursive — idempotent).
  await mkdir(booksDir, { recursive: true });
  await mkdir(path.join(userDataPath, 'series'), { recursive: true });

  // 2. Copy bundled agent .md files (shared logic with the recovery path).
  await ensureAgents(agentsDir, agentsSourceDir);

  // 3. Create author-profile.md template (if not already present).
  const authorProfilePath = path.join(userDataPath, 'author-profile.md');
  await writeFileIfMissing(authorProfilePath, AUTHOR_PROFILE_TEMPLATE);

  // 4. Create active-book.json pointing to no book (if not already present).
  const activeBookPath = path.join(userDataPath, 'active-book.json');
  await writeFileIfMissing(activeBookPath, JSON.stringify({ book: '' }, null, 2) + '\n');

  // 5. Write the initialization flag.
  const flagPath = path.join(userDataPath, INITIALIZED_FLAG);
  await writeFile(flagPath, new Date().toISOString(), 'utf-8');
}

/**
 * Copy the user guide to the userData directory so the Helper agent can
 * access it at runtime. Always overwrites the destination to keep the
 * guide up-to-date with the installed app version.
 *
 * @param userDataPath — the app's userData directory
 * @param guideSourcePath — absolute path to the bundled USER_GUIDE.md
 */
export async function ensureUserGuide(userDataPath: string, guideSourcePath: string): Promise<void> {
  const dest = path.join(userDataPath, 'USER_GUIDE.md');
  try {
    // Verify source exists before copying
    await stat(guideSourcePath);
    await copyFile(guideSourcePath, dest);
  } catch {
    // Source not found or copy failed — helper will work without it (degraded)
  }
}

/**
 * Write a file only if it doesn't already exist.
 */
async function writeFileIfMissing(filePath: string, content: string): Promise<void> {
  try {
    await access(filePath, fsConstants.F_OK);
    // File exists — leave it alone.
  } catch {
    await writeFile(filePath, content, 'utf-8');
  }
}
