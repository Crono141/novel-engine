#!/usr/bin/env node
/**
 * Regenerates agents/shipped-versions.json — the SHA-256 of every version of
 * every agent prompt (agents/*.md) that has ever been committed.
 *
 * At startup, ensureAgents() (src/main/bootstrap.ts) uses this list to tell
 * an untouched older default (safe to replace with the new bundled version)
 * from a file the user edited (left alone). Run this after changing any file
 * in agents/; bootstrap.test.ts fails if the current files are missing.
 *
 *   node scripts/agent-shipped-versions.mjs
 *
 * Hashes are taken over the content with CRLF normalized to LF, matching
 * hashAgentContent() in bootstrap.ts. Keys are lower-case file names so the
 * old FORGE.MD / Quill.md spellings map onto the current files.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const agentsDir = path.join(root, 'agents');
const outFile = path.join(agentsDir, 'shipped-versions.json');

const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
const hash = (text) => createHash('sha256').update(text.replace(/\r\n/g, '\n'), 'utf8').digest('hex');

/** @type {Map<string, Set<string>>} */
const versions = new Map();
const add = (fileName, digest) => {
  const key = fileName.toLowerCase();
  if (!versions.has(key)) versions.set(key, new Set());
  versions.get(key).add(digest);
};

// Every blob ever committed under agents/ (all branches), with its path.
const objects = git('rev-list', '--all', '--objects', '--', 'agents').split('\n');
for (const line of objects) {
  const space = line.indexOf(' ');
  if (space < 0) continue;
  const sha = line.slice(0, space);
  const filePath = line.slice(space + 1);
  if (!/^agents\/[^/]+\.md$/i.test(filePath)) continue;
  if (git('cat-file', '-t', sha).trim() !== 'blob') continue;
  add(path.basename(filePath), hash(git('cat-file', '-p', sha)));
}

// The working tree too, so uncommitted edits are covered before the commit.
for (const name of readdirSync(agentsDir)) {
  if (!name.toLowerCase().endsWith('.md')) continue;
  add(name, hash(readFileSync(path.join(agentsDir, name), 'utf8')));
}

const sorted = Object.fromEntries(
  [...versions.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([name, set]) => [name, [...set].sort()]),
);
writeFileSync(outFile, JSON.stringify(sorted, null, 2) + '\n', 'utf8');
console.log(`Wrote ${path.relative(root, outFile)}: ${versions.size} files, ` +
  `${[...versions.values()].reduce((n, s) => n + s.size, 0)} versions.`);
