/**
 * Ensures better-sqlite3 is compiled for the current Node ABI before tests run.
 *
 * `npm start` (Electron Forge) rebuilds native modules for Electron's ABI,
 * which Vitest (plain Node) cannot load. This flips it back only when needed —
 * a no-op when the ABI already matches.
 *
 * The load check runs in a child process: loading a mismatched binary here and
 * then rebuilding it in place can crash this process on exit (SIGSEGV), which
 * aborts `npm test` even though the rebuild succeeded.
 */
const { execSync, spawnSync } = require('child_process');

// The native binding loads lazily inside the constructor — requiring alone is not enough.
const PROBE = "const Database = require('better-sqlite3'); new Database(':memory:').close();";

function loadsInNode() {
  const result = spawnSync(process.execPath, ['-e', PROBE], { stdio: 'pipe' });
  return result.status === 0;
}

if (!loadsInNode()) {
  console.log('[pretest] better-sqlite3 ABI mismatch — rebuilding for Node (Electron Forge rebuilds it back on npm start)...');
  execSync('npm rebuild better-sqlite3', { stdio: 'inherit' });
  if (!loadsInNode()) {
    console.error('[pretest] better-sqlite3 still does not load after rebuilding. Check that you are on Node 22 (see .nvmrc).');
    process.exit(1);
  }
}
