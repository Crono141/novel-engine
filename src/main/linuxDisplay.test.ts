import { describe, expect, it } from 'vitest';
import { hasOzoneArg, x11RelaunchTarget } from './linuxDisplay';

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
