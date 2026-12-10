/**
 * Free memory on this machine, for sizing local Ollama contexts.
 * Best effort: anything that can't be read is reported as unknown (null).
 */

import { execFile as execFileCb } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { freemem, totalmem } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const execFile = promisify(execFileCb);

export interface MemoryReaders {
  /** Free RAM in bytes (Node's freemem is MemAvailable on Linux). */
  freeRamBytes: () => number;
  /** Total RAM in bytes. */
  totalRamBytes: () => number;
  /** Free GPU memory in bytes across all GPUs, or null if it can't be read. */
  freeGpuBytes: () => Promise<number | null>;
}

const DRM_DIR = '/sys/class/drm';

/** Free VRAM of AMD GPUs on Linux, from the amdgpu driver's sysfs counters. */
export function readAmdFreeVramBytes(drmDir = DRM_DIR, read = (p: string) => readFileSync(p, 'utf-8'), list = (p: string) => readdirSync(p)): number | null {
  let total = 0;
  let found = false;
  let cards: string[];
  try {
    cards = list(drmDir).filter((name) => /^card\d+$/.test(name));
  } catch {
    return null;
  }
  for (const card of cards) {
    try {
      const device = path.posix.join(drmDir, card, 'device');
      const vramTotal = Number.parseInt(read(path.posix.join(device, 'mem_info_vram_total')).trim(), 10);
      const vramUsed = Number.parseInt(read(path.posix.join(device, 'mem_info_vram_used')).trim(), 10);
      if (Number.isFinite(vramTotal) && Number.isFinite(vramUsed) && vramTotal > 0) {
        total += Math.max(0, vramTotal - vramUsed);
        found = true;
      }
    } catch {
      // Not an amdgpu card (or no access) — skip.
    }
  }
  return found ? total : null;
}

/** Free VRAM of NVIDIA GPUs, via nvidia-smi (MiB per GPU). */
async function readNvidiaFreeVramBytes(): Promise<number | null> {
  try {
    const { stdout } = await execFile('nvidia-smi', ['--query-gpu=memory.free', '--format=csv,noheader,nounits'], { timeout: 3_000 });
    const mib = stdout.split('\n').map((l) => Number.parseInt(l.trim(), 10)).filter((n) => Number.isFinite(n));
    return mib.length > 0 ? mib.reduce((a, b) => a + b, 0) * 1024 * 1024 : null;
  } catch {
    return null;
  }
}

export const systemMemory: MemoryReaders = {
  freeRamBytes: () => freemem(),
  totalRamBytes: () => totalmem(),
  freeGpuBytes: async () => {
    const amd = process.platform === 'linux' ? readAmdFreeVramBytes() : null;
    const nvidia = await readNvidiaFreeVramBytes();
    if (amd === null && nvidia === null) return null;
    return (amd ?? 0) + (nvidia ?? 0);
  },
};
