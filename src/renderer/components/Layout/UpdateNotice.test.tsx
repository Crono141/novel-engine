import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, screen } from '@testing-library/react';
import { renderApp } from '../../../test/renderWithState';
import { resetStoresBeforeEach } from '../../../test/resetStores';
import { makeAppSettings, makeUpdateCheckResult } from '../../../test/novelEngineMock';
import { useSettingsStore } from '../../stores/settingsStore';
import { useUpdateStore } from '../../stores/updateStore';
import { resetUpdateNoticeSession, UpdateNotice } from './UpdateNotice';

resetStoresBeforeEach(useSettingsStore, useUpdateStore);

const NEWER = makeUpdateCheckResult({
  latestVersion: '0.11.0',
  updateAvailable: true,
  releaseUrl: 'https://github.com/Crono141/novel-engine/releases/tag/v0.11.0',
});

function render(checkForUpdates: boolean, result = NEWER) {
  return renderApp(<UpdateNotice />, {
    stores: [[useSettingsStore, { settings: makeAppSettings({ initialized: true, checkForUpdates }) }]],
    bridge: { updates: { check: vi.fn(async () => result) } },
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  resetUpdateNoticeSession();
  localStorage.removeItem('novel-engine:dismissed-update');
});
afterEach(() => vi.useRealTimers());

describe('UpdateNotice', () => {
  it('checks once a few seconds after start and offers the newer release', async () => {
    const { bridge } = render(true);
    expect(bridge.updates.check).not.toHaveBeenCalled();
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });

    expect(bridge.updates.check).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('status')).toHaveTextContent('Novel Engine 0.11.0 is available. You have 0.10.0.');
    fireEvent.click(screen.getByRole('button', { name: 'Download' }));
    expect(bridge.shell.openExternal).toHaveBeenCalledWith(NEWER.releaseUrl);
  });

  it('"Later" hides the notice', async () => {
    render(true);
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
    fireEvent.click(screen.getByRole('button', { name: 'Later' }));
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('does not contact GitHub when the setting is off', async () => {
    const { bridge } = render(false);
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    expect(bridge.updates.check).not.toHaveBeenCalled();
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('shows nothing when already up to date', async () => {
    render(true, makeUpdateCheckResult());
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
    expect(screen.queryByRole('status')).toBeNull();
  });
});
