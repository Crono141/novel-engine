import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, openSync, closeSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { cleanRelaunchCommand, hasOzoneArg, x11RelaunchTarget } from './linuxDisplay';

const appImageOnWayland = {
  platform: 'linux' as const,
  env: { WAYLAND_DISPLAY: 'wayland-1', APPIMAGE: '/home/u/Novel-Engine.AppImage' },
  hasOzoneSwitch: false,
};

describe('hasOzoneArg', () => {
  it('sees an explicit display flag in argv, in either form', () => {
    expect(hasOzoneArg(['/app/novel-engine', '--ozone-platform=wayland'])).toBe(true);
    expect(hasOzoneArg(['/app/novel-engine', '--ozone-platform', 'x11'])).toBe(true);
  });

  it('ignores unrelated flags (including --ozone-platform-hint)', () => {
    expect(hasOzoneArg(['/app/novel-engine', '--ozone-platform-hint=auto', '--no-sandbox'])).toBe(false);
  });
});

describe('x11RelaunchTarget', () => {
  it('relaunches an AppImage on a Wayland session through the AppImage file', () => {
    expect(x11RelaunchTarget(appImageOnWayland)).toBe('/home/u/Novel-Engine.AppImage');
  });

  it('does not relaunch once a display backend was chosen (no relaunch loop, user can pick wayland)', () => {
    expect(x11RelaunchTarget({ ...appImageOnWayland, hasOzoneSwitch: true })).toBeNull();
  });

  it('does not relaunch on an X11 session', () => {
    expect(x11RelaunchTarget({ ...appImageOnWayland, env: { APPIMAGE: '/x.AppImage' } })).toBeNull();
  });

  it('does not relaunch outside an AppImage (npm start passes the flag itself)', () => {
    expect(x11RelaunchTarget({ ...appImageOnWayland, env: { WAYLAND_DISPLAY: 'wayland-0' } })).toBeNull();
  });

  it('does nothing on Windows or macOS', () => {
    expect(x11RelaunchTarget({ ...appImageOnWayland, platform: 'win32' })).toBeNull();
    expect(x11RelaunchTarget({ ...appImageOnWayland, platform: 'darwin' })).toBeNull();
  });
});

describe('cleanRelaunchCommand', () => {
  const target = '/home/u/Novel Engine.AppImage';
  const args = ['--user-data-dir=/tmp/a b', '--ozone-platform=x11'];

  it('runs the AppImage through bash, passing its arguments through untouched', () => {
    const cmd = cleanRelaunchCommand(target, args, { bash: '/bin/bash', targetIsExecutable: true });
    expect(cmd.file).toBe('/bin/bash');
    expect(cmd.args[0]).toBe('-c');
    expect(cmd.args.slice(3)).toEqual([target, ...args]);
  });

  it('runs the AppImage directly when bash is missing or the AppImage is not runnable (spawn error → stay on Wayland)', () => {
    expect(cleanRelaunchCommand(target, args, { bash: null, targetIsExecutable: true })).toEqual({ file: target, args });
    expect(cleanRelaunchCommand(target, args, { bash: '/bin/bash', targetIsExecutable: false })).toEqual({ file: target, args });
  });

  // Hand the child an extra open file on descriptor 3 (as the AppImage
  // launcher's keepalive pipe would be) and ask the final program whether it
  // still has it.
  const reportFd3 = ['-c', '[ -e /proc/$$/fd/3 ] && echo open || echo closed'];
  const fd3Of = async (cmd: { file: string; args: string[] }): Promise<string> => {
    const dir = mkdtempSync(path.join(tmpdir(), 'ne-relaunch-'));
    const extra = openSync(path.join(dir, 'keepalive'), 'w');
    try {
      const child = spawn(cmd.file, cmd.args, { stdio: ['ignore', 'pipe', 'inherit', extra] });
      let out = '';
      child.stdout?.on('data', (d: Buffer) => (out += d.toString()));
      await new Promise((resolve) => child.on('close', resolve));
      return out.trim();
    } finally {
      closeSync(extra);
    }
  };
  const linuxWithBash = process.platform === 'linux' && existsSync('/bin/bash');

  it.runIf(linuxWithBash)('the relaunched program does not inherit open files (so the first launcher can exit)', async () => {
    expect(await fd3Of({ file: '/bin/sh', args: reportFd3 })).toBe('open'); // control: plain spawn leaks it
    expect(await fd3Of(cleanRelaunchCommand('/bin/sh', reportFd3, { bash: '/bin/bash', targetIsExecutable: true }))).toBe('closed');
  });
});
