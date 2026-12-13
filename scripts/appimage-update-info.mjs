#!/usr/bin/env node
/**
 * Writes AppImage update information into a built AppImage, so updaters
 * (Gear Lever's "Default" source, AppImageUpdate, appimaged) can find new
 * releases without any setup. See the AppImage spec, "update information".
 *
 * The type-2 runtime reserves an ELF section, `.upd_info`, for a string such as
 *   gh-releases-zsync|Owner|repo|latest|Novel-Engine-*-linux-x64.AppImage.zsync
 * This writes the string into that section in place (padded with NULs), so the
 * squashfs image appended after the runtime is untouched — `objcopy` would
 * rewrite the ELF and drop it.
 *
 * Usage:
 *   node scripts/appimage-update-info.mjs --repo Owner/repo Novel-Engine-1.2.3-linux-x64.AppImage
 *   node scripts/appimage-update-info.mjs --read Novel-Engine-1.2.3-linux-x64.AppImage
 *
 * The architecture comes from the file name (…-linux-<arch>.AppImage), so each
 * build only ever matches its own kind of file.
 */
import { openSync, readSync, writeSync, closeSync, fstatSync } from 'node:fs';
import { basename } from 'node:path';

/** The update string for an AppImage file name, or null if the name has no architecture. */
export function updateInfoFor(fileName, repo) {
  const match = /-linux-([A-Za-z0-9_]+)\.AppImage$/.exec(basename(fileName));
  if (!match) return null;
  const [owner, name] = repo.split('/');
  if (!owner || !name) throw new Error(`--repo must be Owner/name, got "${repo}"`);
  return `gh-releases-zsync|${owner}|${name}|latest|Novel-Engine-*-linux-${match[1]}.AppImage.zsync`;
}

/** Finds the `.upd_info` section of a 64-bit little-endian ELF: its file offset and size. */
export function findUpdateInfoSection(fd) {
  const size = fstatSync(fd).size;
  const read = (offset, length) => {
    const buf = Buffer.alloc(length);
    const n = readSync(fd, buf, 0, length, offset);
    if (n !== length) throw new Error('Unexpected end of file while reading the ELF header');
    return buf;
  };
  const ident = read(0, 16);
  if (ident.readUInt32BE(0) !== 0x7f454c46) throw new Error('Not an ELF file (is this an AppImage?)');
  if (ident[4] !== 2 || ident[5] !== 1) throw new Error('Only 64-bit little-endian AppImages are supported');

  const header = read(0, 64);
  const shoff = Number(header.readBigUInt64LE(0x28));
  const shentsize = header.readUInt16LE(0x3a);
  const shnum = header.readUInt16LE(0x3c);
  const shstrndx = header.readUInt16LE(0x3e);
  if (shoff <= 0 || shoff + shentsize * shnum > size) throw new Error('ELF section table is out of range');

  const sections = [];
  for (let i = 0; i < shnum; i++) {
    const sh = read(shoff + i * shentsize, shentsize);
    sections.push({
      nameOffset: sh.readUInt32LE(0),
      offset: Number(sh.readBigUInt64LE(0x18)),
      size: Number(sh.readBigUInt64LE(0x20)),
    });
  }
  const strtab = sections[shstrndx];
  const names = read(strtab.offset, strtab.size);
  for (const section of sections) {
    const end = names.indexOf(0, section.nameOffset);
    if (names.toString('latin1', section.nameOffset, end) === '.upd_info') {
      return { offset: section.offset, size: section.size };
    }
  }
  throw new Error('No .upd_info section found (the AppImage runtime is not type 2?)');
}

/** The update string currently in the AppImage ('' when empty). */
export function readUpdateInfo(file) {
  const fd = openSync(file, 'r');
  try {
    const { offset, size } = findUpdateInfoSection(fd);
    const buf = Buffer.alloc(size);
    readSync(fd, buf, 0, size, offset);
    const end = buf.indexOf(0);
    return buf.toString('utf8', 0, end === -1 ? size : end);
  } finally {
    closeSync(fd);
  }
}

/** Writes the update string into the AppImage in place. */
export function writeUpdateInfo(file, info) {
  const fd = openSync(file, 'r+');
  try {
    const { offset, size } = findUpdateInfoSection(fd);
    const bytes = Buffer.from(info, 'utf8');
    if (bytes.length >= size) throw new Error(`Update information (${bytes.length} bytes) does not fit the ${size}-byte section`);
    const padded = Buffer.alloc(size); // NUL-filled
    bytes.copy(padded);
    writeSync(fd, padded, 0, size, offset);
  } finally {
    closeSync(fd);
  }
}

// ── CLI ────────────────────────────────────────────────────────────
if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  const args = process.argv.slice(2);
  const readOnly = args.includes('--read');
  const repoAt = args.indexOf('--repo');
  const repo = repoAt >= 0 ? args[repoAt + 1] : undefined;
  const files = args.filter((a, i) => !a.startsWith('--') && (repoAt < 0 || i !== repoAt + 1));
  if (files.length === 0 || (!readOnly && !repo)) {
    console.error('Usage: appimage-update-info.mjs (--repo Owner/name | --read) <file.AppImage>...');
    process.exit(2);
  }
  for (const file of files) {
    if (readOnly) {
      console.log(`${basename(file)}: ${readUpdateInfo(file) || '(empty)'}`);
      continue;
    }
    const info = updateInfoFor(file, repo);
    if (!info) {
      console.error(`${basename(file)}: no -linux-<arch>.AppImage in the name; not changed`);
      process.exit(1);
    }
    writeUpdateInfo(file, info);
    const check = readUpdateInfo(file);
    if (check !== info) throw new Error(`${basename(file)}: wrote "${info}" but read back "${check}"`);
    console.log(`${basename(file)}: ${check}`);
  }
}
