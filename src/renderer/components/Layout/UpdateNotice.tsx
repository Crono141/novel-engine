import { useEffect } from 'react';
import { RELEASES_URL } from '@domain/constants';
import { useSettingsStore } from '../../stores/settingsStore';
import { shouldShowUpdateNotice, useUpdateStore } from '../../stores/updateStore';

/** Delay before the startup check, so it never competes with app start-up. */
const STARTUP_DELAY_MS = 5_000;

let checkedThisSession = false;

/**
 * Checks the fork's GitHub releases once per session (if enabled in Settings)
 * and shows a slim notice when a newer version is out.
 */
export function UpdateNotice(): React.ReactElement | null {
  const settings = useSettingsStore((s) => s.settings);
  const { result, dismissedVersion, check, dismiss } = useUpdateStore();
  const enabled = settings?.initialized === true && settings.checkForUpdates !== false;

  useEffect(() => {
    if (!enabled || checkedThisSession) return;
    const timer = setTimeout(() => {
      checkedThisSession = true;
      void check();
    }, STARTUP_DELAY_MS);
    return () => clearTimeout(timer);
  }, [enabled, check]);

  if (!shouldShowUpdateNotice({ result, dismissedVersion }) || !result) return null;

  return (
    <div
      role="status"
      className="flex shrink-0 items-center gap-3 border-b border-ne-brass/30 bg-ne-brass/10 px-4 py-1.5 text-xs text-ne-ink-dim"
    >
      <span className="min-w-0 flex-1">
        <strong className="text-ne-ink">Novel Engine {result.latestVersion} is available.</strong> You have{' '}
        {result.currentVersion}.
      </span>
      <button
        onClick={() => void window.novelEngine.shell.openExternal(result.releaseUrl ?? RELEASES_URL)}
        className="shrink-0 rounded-md border border-ne-brass/40 bg-ne-bg2 px-2.5 py-0.5 font-semibold text-ne-brass transition-colors hover:bg-ne-brass/15"
      >
        Download
      </button>
      <button
        onClick={dismiss}
        className="shrink-0 rounded-md border border-ne-line bg-ne-bg2 px-2.5 py-0.5 text-ne-ink-dim transition-colors hover:text-ne-ink"
      >
        Later
      </button>
    </div>
  );
}

/** Test hook: allow another startup check. */
export function resetUpdateNoticeSession(): void {
  checkedThisSession = false;
}
