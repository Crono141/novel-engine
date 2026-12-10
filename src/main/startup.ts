/** The slice of Electron's `app` the startup sequence needs (easy to fake in tests). */
export type StartupApp = {
  requestSingleInstanceLock(): boolean;
  on(event: 'second-instance', listener: () => void): unknown;
  whenReady(): Promise<unknown>;
  quit(): void;
  exit(code: number): void;
};

/** A spawned relaunch process: we only need to know whether it started. */
export type RelaunchChild = {
  once(event: 'spawn', listener: () => void): unknown;
  once(event: 'error', listener: (err: Error) => void): unknown;
  unref(): void;
};

/**
 * Start the app, or hand over to an X11 copy of itself.
 *
 * Only one instance may run at a time — two copies could both repair the
 * same interrupted chapter change, or write the same files. The lock is
 * taken only on the path that actually starts the app: when this process
 * relaunches itself under X11 it never takes the lock, so the relaunched
 * copy can. A second launch hands over to the first window and quits.
 */
export function runStartup(deps: {
  app: StartupApp;
  /** AppImage path to relaunch under X11, or null to start here. */
  x11Relaunch: string | null;
  relaunch: (target: string) => RelaunchChild;
  initialize: () => void | Promise<void>;
  /** Bring the existing window to the front (second launch). */
  focusExisting: () => void;
  log?: Pick<Console, 'log' | 'error'>;
}): 'relaunching' | 'starting' | 'already-running' {
  const { app, x11Relaunch, relaunch, initialize, focusExisting, log = console } = deps;

  const startHere = (): boolean => {
    if (!app.requestSingleInstanceLock()) {
      log.log('[startup] Novel Engine is already running — switching to that window.');
      app.quit();
      return false;
    }
    app.on('second-instance', focusExisting);
    void app.whenReady().then(initialize);
    return true;
  };

  if (x11Relaunch) {
    const child = relaunch(x11Relaunch);
    child.once('spawn', () => {
      child.unref();
      app.exit(0);
    });
    child.once('error', (err: Error) => {
      log.error('[startup] Relaunch on X11 failed; continuing on Wayland:', err);
      startHere();
    });
    return 'relaunching';
  }
  return startHere() ? 'starting' : 'already-running';
}
