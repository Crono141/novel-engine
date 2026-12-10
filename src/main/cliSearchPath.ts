/**
 * Where to look for the agent CLIs (`claude`, `codex`, `ollama`).
 *
 * Apps started from the desktop don't get the PATH a terminal has. At startup
 * the app asks the user's login shell for its PATH, but a login shell that
 * isn't interactive skips `~/.zshrc` / `~/.bashrc` — exactly where installers
 * and version managers usually add `~/.local/bin`, nvm's node, and so on.
 *
 * So the search path is: the login shell's PATH, then whatever this process
 * already had (nothing is dropped), then well-known per-user install folders
 * that exist on this machine.
 */

import path from 'node:path';

export interface CliSearchPathInput {
  platform: NodeJS.Platform;
  home: string;
  /** PATH reported by the login shell, if it could be read. */
  loginShellPath?: string | null;
  /** The PATH this process started with. */
  currentPath?: string;
  /** Whether a directory exists (injected for tests). */
  isDirectory: (dir: string) => boolean;
  /** Directory entries, or [] when unreadable (injected for tests). */
  listDir: (dir: string) => string[];
}

/** Joins PATH strings, keeping the first occurrence of each entry. */
export function mergePathLists(lists: ReadonlyArray<string | null | undefined>, delimiter: string): string {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const list of lists) {
    if (!list) continue;
    for (const entry of list.split(delimiter)) {
      if (!entry || seen.has(entry)) continue;
      seen.add(entry);
      out.push(entry);
    }
  }
  return out.join(delimiter);
}

/** Compares `v22.11.0`-style version folder names, newest first. */
function newestVersionFirst(a: string, b: string): number {
  const parts = (v: string) => v.replace(/^v/, '').split('.').map((n) => Number.parseInt(n, 10) || 0);
  const pa = parts(a);
  const pb = parts(b);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const diff = (pb[i] ?? 0) - (pa[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

/** Per-user install folders for the agent CLIs that exist on this machine. */
export function knownCliDirs(input: Pick<CliSearchPathInput, 'platform' | 'home' | 'isDirectory' | 'listDir'>): string[] {
  const { platform, home, isDirectory, listDir } = input;
  const p = platform === 'win32' ? path.win32 : path.posix;
  const inHome = (...parts: string[]) => p.join(home, ...parts);

  const candidates = [
    inHome('.local', 'bin'), // Claude's native installer (all platforms), pipx, etc.
    inHome('.claude', 'local'), // Claude's older "local" install
    inHome('.npm-global', 'bin'),
    inHome('.bun', 'bin'),
    inHome('.volta', 'bin'),
    inHome('.local', 'share', 'mise', 'shims'),
    inHome('.asdf', 'shims'),
    inHome('.local', 'share', 'fnm', 'aliases', 'default', 'bin'),
    inHome('.fnm', 'aliases', 'default', 'bin'),
    // nvm: global npm packages live in each node version's bin folder.
    ...listDir(inHome('.nvm', 'versions', 'node'))
      .sort(newestVersionFirst)
      .map((version) => inHome('.nvm', 'versions', 'node', version, 'bin')),
  ];
  if (platform === 'darwin') candidates.push('/opt/homebrew/bin', '/usr/local/bin');
  if (platform === 'linux') candidates.push('/usr/local/bin', '/home/linuxbrew/.linuxbrew/bin');

  return candidates.filter((dir) => isDirectory(dir));
}

/** The PATH to use for finding and running the agent CLIs. */
export function cliSearchPath(input: CliSearchPathInput): string {
  const delimiter = input.platform === 'win32' ? ';' : ':';
  return mergePathLists([input.loginShellPath, input.currentPath, knownCliDirs(input).join(delimiter)], delimiter);
}
