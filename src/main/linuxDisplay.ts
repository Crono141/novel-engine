/**
 * Linux display backend selection.
 *
 * Electron 45 runs natively on Wayland by default, and on some GPU drivers
 * (seen on AMD Polaris with Mesa) its GPU process crashes there, leaving the
 * app on slow software rendering. Under X11 (XWayland) the same machines get
 * full GPU acceleration, which is also what Electron did by default before.
 *
 * The display backend must be chosen on the command line; switches appended
 * from JavaScript arrive too late. `npm start` passes `--ozone-platform=x11`
 * itself, but an AppImage's AppRun is a plain link to the Electron binary and
 * cannot add flags, so the AppImage relaunches itself once with the flag.
 * Passing any `--ozone-platform=…` (e.g. `wayland`) skips this.
 */

export interface DisplayContext {
  platform: NodeJS.Platform;
  env: Readonly<Record<string, string | undefined>>;
  /** Whether `--ozone-platform` was already given on the command line. */
  hasOzoneSwitch: boolean;
}

export const X11_SWITCH = '--ozone-platform=x11';

/**
 * Whether `--ozone-platform` was passed on the command line. Use the real
 * argv: by the time app code runs, Electron has already added its own
 * auto-detected value to `app.commandLine`.
 */
export function hasOzoneArg(argv: readonly string[]): boolean {
  return argv.some((arg) => arg === '--ozone-platform' || arg.startsWith('--ozone-platform='));
}

/**
 * Returns the executable to relaunch with {@link X11_SWITCH}, or null to keep
 * starting normally.
 */
export function x11RelaunchTarget({ platform, env, hasOzoneSwitch }: DisplayContext): string | null {
  if (platform !== 'linux') return null;
  if (hasOzoneSwitch) return null; // the user or a launcher already chose
  if (!env.WAYLAND_DISPLAY) return null; // not a Wayland session: already X11
  if (!env.APPIMAGE) return null; // only the AppImage has no launcher that can pass flags
  return env.APPIMAGE;
}

/**
 * Bash script that closes every inherited file descriptor above stderr and
 * then runs its arguments.
 *
 * Electron's child processes inherit every descriptor the main process has
 * open, and an AppImage's main process holds one end of the "keep the mount
 * alive" pipe of the AppImage launcher that started it. Without this, the
 * relaunched copy keeps that pipe open, so the first launcher and its mount
 * stay around, idle, until the app quits. Node's spawn cannot close them.
 */
const CLOSE_INHERITED_FDS_AND_EXEC =
  'for fd in /proc/$$/fd/*; do fd=${fd##*/}; [ "$fd" -gt 2 ] && exec {fd}>&-; done; exec "$@"';

/**
 * The command that relaunches `target` with `args` carrying none of this
 * process's open files. Falls back to running `target` directly (inheriting
 * them, as before) when bash is not available, or when `target` is not
 * runnable — so the spawn fails here and startup can stay on Wayland instead
 * of a relaunch that silently never starts.
 */
export function cleanRelaunchCommand(
  target: string,
  args: readonly string[],
  canRun: { bash: string | null; targetIsExecutable: boolean },
): { file: string; args: string[] } {
  if (!canRun.bash || !canRun.targetIsExecutable) return { file: target, args: [...args] };
  return { file: canRun.bash, args: ['-c', CLOSE_INHERITED_FDS_AND_EXEC, 'novel-engine-relaunch', target, ...args] };
}
