#!/usr/bin/env node
/**
 * Smoke test for a packaged Novel Engine build.
 *
 * Launches the app with a throwaway profile, drives it over the Chrome DevTools
 * Protocol, and checks that the window loads, the preload bridge works, the
 * database and file system work, and the bundled Pandoc exports DOCX and EPUB.
 * Exits non-zero on any failure.
 *
 * Usage:
 *   node scripts/smoke-test.mjs --app "out/Novel Engine-linux-x64/novel-engine"
 *   node scripts/smoke-test.mjs --app path/to/Novel-Engine.AppImage
 *   node scripts/smoke-test.mjs --app "out/Novel Engine-win32-x64/novel-engine.exe" --wine
 *   node scripts/smoke-test.mjs --app "C:\...\novel-engine.exe"        (on Windows)
 *
 * Options: --wine (run through Wine; honours WINEPREFIX), --port <n> (default
 * 9339), --timeout <seconds> (default 180), --keep (keep the temp profile).
 * On a headless Linux CI runner, wrap it in `xvfb-run -a`.
 */
import { spawn, execFileSync } from 'node:child_process';
import { closeSync, mkdtempSync, openSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : fallback;
};
const flag = (name) => args.includes(`--${name}`);

const app = opt('app');
if (!app) {
  console.error('Usage: node scripts/smoke-test.mjs --app <path to packaged app> [--wine] [--port 9339] [--timeout 180] [--keep]');
  process.exit(2);
}
const useWine = flag('wine');
const port = Number(opt('port', '9339'));
const timeoutMs = Number(opt('timeout', '180')) * 1000;
const deadline = Date.now() + timeoutMs;

const profileDir = mkdtempSync(path.join(tmpdir(), 'novel-engine-smoke-'));
// Wine maps the Linux root to drive Z:.
const profileArg = useWine ? `Z:${profileDir.replaceAll('/', '\\')}` : profileDir;

const appArgs = [`--user-data-dir=${profileArg}`, `--remote-debugging-port=${port}`];
if (process.platform === 'linux' && !useWine) appArgs.push('--ozone-platform=x11');

const command = useWine ? 'wine' : app;
const commandArgs = useWine ? [app, ...appArgs] : appArgs;
// The AppImage unpacks itself (about 470 MB) under TMPDIR and, as the app is
// stopped with a kill, never removes it: give it a folder we delete at the end,
// so runs don't pile up in /tmp (which is often a small RAM disk).
const extractDir = mkdtempSync(path.join(tmpdir(), 'novel-engine-smoke-extract-'));
const env = {
  ...process.env,
  APPIMAGE_EXTRACT_AND_RUN: '1',
  TMPDIR: extractDir,
  ...(useWine ? { WINEDEBUG: '-all' } : {}),
};

// App output goes to a file: under Wine, Electron's Node cannot open a pipe as stdout (EISDIR).
const logPath = path.join(profileDir, 'smoke-app.log');
const logFd = openSync(logPath, 'w');
const child = spawn(command, commandArgs, { env, stdio: ['ignore', logFd, logFd], detached: process.platform !== 'win32' });
closeSync(logFd);
let exited = null;
child.on('exit', (code, signal) => { exited = { code, signal }; });

const results = [];
let failed = false;
const pass = (name, detail = '') => { results.push(`PASS  ${name}${detail ? ` — ${detail}` : ''}`); };
const fail = (name, detail) => { failed = true; results.push(`FAIL  ${name} — ${detail}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function stopApp() {
  if (exited) return;
  try {
    if (process.platform === 'win32') execFileSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
    else process.kill(-child.pid, 'SIGKILL');
  } catch { /* already gone */ }
  if (useWine) {
    try { execFileSync('wineserver', ['-k'], { stdio: 'ignore', env }); } catch { /* no wineserver running */ }
  }
}

async function findPage() {
  while (Date.now() < deadline) {
    if (exited) throw new Error(`app exited early (${JSON.stringify(exited)})`);
    try {
      const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      const page = targets.find((t) => t.type === 'page' && !t.url.startsWith('devtools://'));
      if (page) return page;
    } catch { /* not listening yet */ }
    await sleep(1000);
  }
  throw new Error('timed out waiting for the app window');
}

async function main() {
  const page = await findPage();
  pass('window opened', page.url.split('?')[0].slice(0, 80));

  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
  let nextId = 0;
  const pending = new Map();
  const exceptions = [];
  const consoleErrors = [];
  ws.onmessage = (m) => {
    const msg = JSON.parse(m.data);
    if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); }
    if (msg.method === 'Runtime.exceptionThrown') exceptions.push(msg.params.exceptionDetails.exception?.description ?? msg.params.exceptionDetails.text);
    if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
      consoleErrors.push(msg.params.args.map((a) => a.value ?? a.description ?? '').join(' ').slice(0, 200));
    }
  };
  const send = (method, params = {}) => new Promise((resolve) => {
    const id = ++nextId; pending.set(id, resolve); ws.send(JSON.stringify({ id, method, params }));
  });
  const evaluate = async (expression) => {
    const res = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (res.result?.exceptionDetails) throw new Error(res.result.exceptionDetails.exception?.description ?? res.result.exceptionDetails.text);
    return res.result?.result?.value;
  };
  await send('Runtime.enable');

  // Wait for the renderer and the preload bridge.
  while (Date.now() < deadline) {
    if (await evaluate("document.readyState === 'complete' && typeof window.novelEngine === 'object'")) break;
    await sleep(500);
  }
  const bridge = await evaluate('Object.keys(window.novelEngine ?? {})');
  if (['books', 'files', 'build', 'chat'].every((k) => bridge.includes(k))) pass('preload bridge', `${bridge.length} APIs`);
  else return fail('preload bridge', `got ${JSON.stringify(bridge)}`);

  const slug = await evaluate("window.novelEngine.books.create('Smoke Test').then((m) => m.slug)");
  pass('database + book creation', slug);

  await evaluate(`window.novelEngine.files.write(${JSON.stringify(slug)}, 'chapters/02-smoke/draft.md',
    '# Smoke\\n\\nA **bold** line with [underline]{.underline}.\\n')`);
  const back = await evaluate(`window.novelEngine.files.read(${JSON.stringify(slug)}, 'chapters/02-smoke/draft.md')`);
  if (back.includes('[underline]{.underline}')) pass('file write/read');
  else fail('file write/read', `read back ${JSON.stringify(back).slice(0, 80)}`);

  if (await evaluate('window.novelEngine.build.isPandocAvailable()')) pass('bundled Pandoc found');
  else fail('bundled Pandoc found', 'isPandocAvailable() returned false');

  const build = await evaluate(`window.novelEngine.build.run(${JSON.stringify(slug)})`);
  const formats = (build?.formats ?? []).map((f) => f.format);
  if (build?.success && formats.includes('docx') && formats.includes('epub')) pass('export DOCX + EPUB', formats.join(', '));
  else fail('export DOCX + EPUB', JSON.stringify(build).slice(0, 200));

  if (exceptions.length > 0) fail('no uncaught renderer exceptions', exceptions.slice(0, 3).join(' | '));
  else pass('no uncaught renderer exceptions');
  if (consoleErrors.length > 0) results.push(`NOTE  renderer console errors: ${consoleErrors.slice(0, 3).join(' | ')}`);
  ws.close();
}

try {
  await main();
} catch (err) {
  fail('smoke test', err instanceof Error ? err.message : String(err));
} finally {
  stopApp();
}
const appOutput = readFileSync(logPath, 'utf-8');
if (!flag('keep')) {
  // Windows can hold files in the profile for a moment after the app exits.
  try {
    rmSync(profileDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
    rmSync(extractDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
  } catch (err) {
    console.warn(`(could not remove the temporary profile ${profileDir}: ${err instanceof Error ? err.message : err})`);
  }
}

console.log(`Novel Engine smoke test: ${app}${useWine ? ' (Wine)' : ''}`);
for (const line of results) console.log(`  ${line}`);
if (failed) {
  console.log('\nApp output (last 40 lines):');
  console.log(appOutput.split('\n').slice(-40).join('\n'));
  process.exit(1);
}
console.log('All checks passed.');
process.exit(0);
