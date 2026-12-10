import { describe, expect, it, vi } from 'vitest';
import { installNovelEngineMock, makeUpdateCheckResult } from '../../test/novelEngineMock';
import { resetStoresBeforeEach } from '../../test/resetStores';
import { shouldShowUpdateNotice, useUpdateStore } from './updateStore';

resetStoresBeforeEach(useUpdateStore);

describe('updateStore', () => {
  it('stores the result of a check', async () => {
    const newer = makeUpdateCheckResult({ latestVersion: '0.11.0', updateAvailable: true });
    installNovelEngineMock({ updates: { check: vi.fn(async () => newer) } });

    await expect(useUpdateStore.getState().check()).resolves.toEqual(newer);
    expect(useUpdateStore.getState()).toMatchObject({ result: newer, checking: false });
  });

  it('reports null and stays usable when the bridge call fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    installNovelEngineMock({ updates: { check: vi.fn(async () => { throw new Error('ipc down'); }) } });

    await expect(useUpdateStore.getState().check()).resolves.toBeNull();
    expect(useUpdateStore.getState().checking).toBe(false);
    vi.restoreAllMocks();
  });

  it('"Later" hides that version (remembered across restarts) but not a newer one', async () => {
    installNovelEngineMock({ updates: { check: vi.fn(async () => makeUpdateCheckResult({ latestVersion: '0.11.0', updateAvailable: true })) } });
    await useUpdateStore.getState().check();
    expect(shouldShowUpdateNotice(useUpdateStore.getState())).toBe(true);

    useUpdateStore.getState().dismiss();
    expect(shouldShowUpdateNotice(useUpdateStore.getState())).toBe(false);
    expect(localStorage.getItem('novel-engine:dismissed-update')).toBe('0.11.0');

    const later = makeUpdateCheckResult({ latestVersion: '0.12.0', updateAvailable: true });
    expect(shouldShowUpdateNotice({ result: later, dismissedVersion: '0.11.0' })).toBe(true);
    localStorage.removeItem('novel-engine:dismissed-update');
  });

  it('never shows a notice when up to date or when the check failed', () => {
    expect(shouldShowUpdateNotice({ result: makeUpdateCheckResult(), dismissedVersion: null })).toBe(false);
    expect(shouldShowUpdateNotice({ result: makeUpdateCheckResult({ latestVersion: null, error: 'offline' }), dismissedVersion: null })).toBe(false);
    expect(shouldShowUpdateNotice({ result: null, dismissedVersion: null })).toBe(false);
  });
});
