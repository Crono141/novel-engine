import { describe, expect, it } from 'vitest';
import { readAmdFreeVramBytes } from './systemMemory';

describe('readAmdFreeVramBytes', () => {
  const MiB = 1024 * 1024;
  const files: Record<string, string> = {
    '/drm/card1/device/mem_info_vram_total': String(8192 * MiB),
    '/drm/card1/device/mem_info_vram_used': String(3077 * MiB),
  };
  const read = (p: string) => {
    if (!(p in files)) throw new Error('ENOENT');
    return files[p];
  };

  it('sums total − used over amdgpu cards, ignoring connector entries', () => {
    const list = () => ['card1', 'card1-DP-1', 'card1-HDMI-A-1', 'renderD128', 'version'];
    expect(readAmdFreeVramBytes('/drm', read, list)).toBe((8192 - 3077) * MiB);
  });

  it('is unknown without amdgpu counters or the drm folder', () => {
    expect(readAmdFreeVramBytes('/drm', read, () => ['card0'])).toBeNull();
    expect(readAmdFreeVramBytes('/drm', read, () => { throw new Error('ENOENT'); })).toBeNull();
  });
});
