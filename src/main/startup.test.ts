import { describe, expect, it, vi } from 'vitest';
import { runStartup, type RelaunchChild, type StartupApp } from './startup';
import { x11RelaunchTarget } from './linuxDisplay';

function fakeApp(gotLock = true) {
  const listeners: Record<string, () => void> = {};
  const app: StartupApp & { listeners: typeof listeners } = {
    listeners,
    requestSingleInstanceLock: vi.fn(() => gotLock),
    on: vi.fn((event: string, listener: () => void) => {
      listeners[event] = listener;
    }),
    whenReady: vi.fn(() => Promise.resolve()),
    quit: vi.fn(),
    exit: vi.fn(),
  };
  return app;
}

function fakeChild() {
  const handlers: { spawn?: () => void; error?: (err: Error) => void } = {};
  const child: RelaunchChild & { handlers: typeof handlers } = {
    handlers,
    once: vi.fn((event: 'spawn' | 'error', listener: (() => void) & ((err: Error) => void)) => {
      handlers[event] = listener;
    }) as RelaunchChild['once'],
    unref: vi.fn(),
  };
  return child;
}

const quietLog = { log: vi.fn(), error: vi.fn() };

describe('runStartup', () => {
  it('takes the single-instance lock and starts; a second launch focuses this window', async () => {
    const app = fakeApp(true);
    const initialize = vi.fn();
    const focusExisting = vi.fn();
    expect(runStartup({ app, x11Relaunch: null, relaunch: vi.fn(), initialize, focusExisting, log: quietLog })).toBe('starting');
    await Promise.resolve();
    expect(initialize).toHaveBeenCalled();
    app.listeners['second-instance']();
    expect(focusExisting).toHaveBeenCalled();
  });

  it('a second copy quits without starting', () => {
    const app = fakeApp(false);
    const initialize = vi.fn();
    expect(runStartup({ app, x11Relaunch: null, relaunch: vi.fn(), initialize, focusExisting: vi.fn(), log: quietLog })).toBe('already-running');
    expect(app.quit).toHaveBeenCalled();
    expect(app.whenReady).not.toHaveBeenCalled();
  });

  it('an AppImage on Wayland relaunches under X11 WITHOUT taking the lock, so the relaunched copy can', () => {
    const target = x11RelaunchTarget({
      platform: 'linux',
      env: { APPIMAGE: '/home/u/Novel-Engine.AppImage', WAYLAND_DISPLAY: 'wayland-0', XDG_SESSION_TYPE: 'wayland', DISPLAY: ':0' },
      hasOzoneSwitch: false,
    });
    expect(target).toBe('/home/u/Novel-Engine.AppImage');
    const app = fakeApp(true);
    const child = fakeChild();
    const relaunch = vi.fn(() => child);
    expect(runStartup({ app, x11Relaunch: target, relaunch, initialize: vi.fn(), focusExisting: vi.fn(), log: quietLog })).toBe('relaunching');
    expect(relaunch).toHaveBeenCalledWith('/home/u/Novel-Engine.AppImage');
    expect(app.requestSingleInstanceLock).not.toHaveBeenCalled();
    child.handlers.spawn?.();
    expect(child.unref).toHaveBeenCalled();
    expect(app.exit).toHaveBeenCalledWith(0);
    expect(app.requestSingleInstanceLock).not.toHaveBeenCalled();
  });

  it('if the X11 relaunch fails, starts here instead (taking the lock then)', async () => {
    const app = fakeApp(true);
    const child = fakeChild();
    const initialize = vi.fn();
    runStartup({ app, x11Relaunch: '/x.AppImage', relaunch: () => child, initialize, focusExisting: vi.fn(), log: quietLog });
    child.handlers.error?.(new Error('ENOENT'));
    expect(app.requestSingleInstanceLock).toHaveBeenCalled();
    await Promise.resolve();
    expect(initialize).toHaveBeenCalled();
    expect(app.exit).not.toHaveBeenCalled();
  });
});
