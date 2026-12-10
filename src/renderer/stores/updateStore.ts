import { create } from 'zustand';
import type { UpdateCheckResult } from '@domain/types';

const DISMISSED_KEY = 'novel-engine:dismissed-update';

function readDismissed(): string | null {
  try {
    return localStorage.getItem(DISMISSED_KEY);
  } catch {
    return null;
  }
}

type UpdateState = {
  result: UpdateCheckResult | null;
  checking: boolean;
  /** Version the user said "Later" to; its notice stays hidden until a newer one. */
  dismissedVersion: string | null;
  /** Ask GitHub now. Never rejects; failures land in result.error. */
  check: () => Promise<UpdateCheckResult | null>;
  dismiss: () => void;
};

export const useUpdateStore = create<UpdateState>((set, get) => ({
  result: null,
  checking: false,
  dismissedVersion: readDismissed(),

  check: async () => {
    if (get().checking) return get().result;
    set({ checking: true });
    try {
      const result = await window.novelEngine.updates.check();
      set({ result, checking: false });
      return result;
    } catch (err) {
      console.error('[updates] check failed:', err);
      set({ checking: false });
      return null;
    }
  },

  dismiss: () => {
    const version = get().result?.latestVersion ?? null;
    if (!version) return;
    try {
      localStorage.setItem(DISMISSED_KEY, version);
    } catch {
      // Storage unavailable: the notice is hidden for this session only.
    }
    set({ dismissedVersion: version });
  },
}));

/** Whether the "new version available" notice should show. */
export function shouldShowUpdateNotice(state: Pick<UpdateState, 'result' | 'dismissedVersion'>): boolean {
  const { result, dismissedVersion } = state;
  return !!result?.updateAvailable && !!result.latestVersion && result.latestVersion !== dismissedVersion;
}
