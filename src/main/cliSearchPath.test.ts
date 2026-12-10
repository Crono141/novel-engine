import { describe, expect, it } from 'vitest';
import { cliSearchPath, knownCliDirs, mergePathLists } from './cliSearchPath';

const fakeFs = (dirs: string[], listings: Record<string, string[]> = {}) => ({
  isDirectory: (dir: string) => dirs.includes(dir),
  listDir: (dir: string) => listings[dir] ?? [],
});

describe('mergePathLists', () => {
  it('keeps order and drops duplicates and empty entries', () => {
    expect(mergePathLists(['/a:/b', '/b:/c::', null, '/a:/d'], ':')).toBe('/a:/b:/c:/d');
  });
});

describe('cliSearchPath', () => {
  it('finds a CLI in ~/.local/bin when the login shell PATH misses it (added only in ~/.zshrc)', () => {
    const result = cliSearchPath({
      platform: 'linux',
      home: '/home/u',
      loginShellPath: '/usr/local/bin:/usr/bin:/bin',
      currentPath: '/usr/bin:/bin',
      ...fakeFs(['/home/u/.local/bin', '/usr/local/bin']),
    });
    expect(result.split(':')).toEqual(['/usr/local/bin', '/usr/bin', '/bin', '/home/u/.local/bin']);
  });

  it('keeps folders from the current PATH that the login shell does not report (nothing is dropped)', () => {
    const result = cliSearchPath({
      platform: 'linux',
      home: '/home/u',
      loginShellPath: '/usr/bin',
      currentPath: '/opt/tools/bin:/usr/bin',
      ...fakeFs([]),
    });
    expect(result).toBe('/usr/bin:/opt/tools/bin');
  });

  it('still adds known folders when the login shell could not be read', () => {
    const result = cliSearchPath({
      platform: 'darwin',
      home: '/Users/u',
      loginShellPath: null,
      currentPath: '/usr/bin:/bin',
      ...fakeFs(['/opt/homebrew/bin', '/Users/u/.claude/local']),
    });
    expect(result).toBe('/usr/bin:/bin:/Users/u/.claude/local:/opt/homebrew/bin');
  });

  it('uses ; and Windows paths on Windows', () => {
    const result = cliSearchPath({
      platform: 'win32',
      home: 'C:\\Users\\u',
      currentPath: 'C:\\Windows\\system32',
      ...fakeFs(['C:\\Users\\u\\.local\\bin']),
    });
    expect(result).toBe('C:\\Windows\\system32;C:\\Users\\u\\.local\\bin');
  });
});

describe('knownCliDirs', () => {
  it('lists only folders that exist', () => {
    expect(knownCliDirs({ platform: 'linux', home: '/home/u', ...fakeFs([]) })).toEqual([]);
  });

  it('includes version-manager folders where npm-installed CLIs (e.g. codex) live, newest nvm node first', () => {
    const nvm = '/home/u/.nvm/versions/node';
    const dirs = knownCliDirs({
      platform: 'linux',
      home: '/home/u',
      ...fakeFs(
        [`${nvm}/v9.11.2/bin`, `${nvm}/v22.11.0/bin`, `${nvm}/v20.18.1/bin`, '/home/u/.local/share/mise/shims', '/home/u/.volta/bin'],
        { [nvm]: ['v9.11.2', 'v20.18.1', 'v22.11.0'] },
      ),
    });
    expect(dirs).toEqual([
      '/home/u/.volta/bin',
      '/home/u/.local/share/mise/shims',
      `${nvm}/v22.11.0/bin`,
      `${nvm}/v20.18.1/bin`,
      `${nvm}/v9.11.2/bin`,
    ]);
  });
});
