import { act, cleanup, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { MemoryRouter, useNavigate } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useUnsavedWorkRegistration } from '../../hooks/unsavedWorkRegistry';
import { getDeployStatus, noteMaintenanceRefusal, resetDeployStatusStore } from '../deployStatusStore';
import { useDeployAnnouncement } from '../useDeployAnnouncement';

const { getMock, reloadPageMock } = vi.hoisted(() => ({ getMock: vi.fn(), reloadPageMock: vi.fn() }));

vi.mock('../../api/api', async () => {
  const actual = await vi.importActual<typeof import('../../api/api')>('../../api/api');
  return { ...actual, deployAnnouncementAPI: { get: getMock } };
});
vi.mock('../../runtime/chunkLoadErrors', async () => {
  const actual = await vi.importActual<typeof import('../../runtime/chunkLoadErrors')>(
    '../../runtime/chunkLoadErrors',
  );
  return { ...actual, reloadPage: reloadPageMock };
});

const CLIENT = '1.2.3';
const answer = (
  remaining: number | null,
  version = CLIENT,
  extra: {
    maintenance_locked?: boolean;
    expected_duration_seconds?: number;
    update_remaining_seconds?: number | null;
  } = {},
) => ({
  data: {
    announcement: remaining === null ? null : { remaining_seconds: remaining },
    version,
    ...extra,
  },
});

function setVisibility(state: 'visible' | 'hidden'): void {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
  document.dispatchEvent(new Event('visibilitychange'));
}

function useHarness(dirty = false) {
  useUnsavedWorkRegistration(dirty);
  return { deploy: useDeployAnnouncement(true, CLIENT), navigate: useNavigate() };
}

function renderDeploy(dirty = false) {
  const wrapper = ({ children }: { children: ReactNode }) => (
    <MemoryRouter initialEntries={['/app/dashboard']}>{children}</MemoryRouter>
  );
  return renderHook(() => useHarness(dirty), { wrapper });
}

async function settle(): Promise<void> {
  await act(async () => { await Promise.resolve(); });
}

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: false });
  getMock.mockReset();
  reloadPageMock.mockReset();
  window.sessionStorage.clear();
  resetDeployStatusStore();
  setVisibility('visible');
});

afterEach(() => {
  // Unmount before restoring real timers and firing visibilitychange so a still-mounted
  // listener cannot run refresh(false) after a mockResolvedValueOnce mock is exhausted (#2928).
  cleanup();
  resetDeployStatusStore();
  vi.useRealTimers();
  setVisibility('visible');
});

describe('announcement', () => {
  it('shows the countdown for a tab opened late, from the server remaining time', async () => {
    getMock.mockResolvedValue(answer(180));
    const { result } = renderDeploy();
    await settle();
    expect(result.current.deploy.phase).toBe('countdown');
    // The device clock is irrelevant: only the server's seconds count.
    expect(result.current.deploy.deadline).not.toBeNull();
  });

  it('is not influenced by the device clock during countdown or update', async () => {
    getMock
      .mockResolvedValueOnce(answer(null, CLIENT, {
        maintenance_locked: true,
        expected_duration_seconds: 240,
        update_remaining_seconds: 120,
      }))
      .mockRejectedValue(new Error('503'));
    vi.setSystemTime(new Date('1999-01-01T00:00:00Z'));
    const { result } = renderDeploy();
    await settle();
    const updateDeadline = result.current.deploy.updateDeadline as number;
    expect(result.current.deploy.phase).toBe('updating');
    vi.setSystemTime(new Date('2099-01-01T00:00:00Z'));
    await act(async () => { vi.advanceTimersByTime(30_000); });
    expect(result.current.deploy.updateDeadline).toBe(updateDeadline);
    expect(result.current.deploy.phase).toBe('updating');
  });

  it('turns into the updating state when the countdown runs out', async () => {
    getMock.mockResolvedValue(answer(5));
    const { result } = renderDeploy();
    await settle();
    await act(async () => { vi.advanceTimersByTime(5_100); });
    expect(result.current.deploy.phase).toBe('updating');
  });

  it('does not show updated or reload while writes are still locked even with a new version', async () => {
    getMock.mockResolvedValue(answer(null, '1.3.0', {
      maintenance_locked: true,
      expected_duration_seconds: 240,
      update_remaining_seconds: 45,
    }));
    setVisibility('hidden');
    const { result } = renderDeploy();
    await settle();
    expect(result.current.deploy.phase).toBe('updating');
    expect(reloadPageMock).not.toHaveBeenCalled();

    // Unlocking flips to updated and triggers the background reload.
    getMock.mockResolvedValue(answer(null, '1.3.0', {
      maintenance_locked: false,
      expected_duration_seconds: 240,
      update_remaining_seconds: null,
    }));
    await act(async () => { vi.advanceTimersByTime(5_000); });
    expect(result.current.deploy.phase).toBe('updated');
    expect(reloadPageMock).toHaveBeenCalledTimes(1);
    expect(getDeployStatus().unlockSeq).toBe(1);
  });

  it('does not reload on navigation while locked with a new version', async () => {
    getMock.mockResolvedValue(answer(null, '1.3.0', {
      maintenance_locked: true,
      expected_duration_seconds: 240,
      update_remaining_seconds: 60,
    }));
    const { result } = renderDeploy();
    await settle();
    act(() => result.current.navigate('/app/crops'));
    expect(reloadPageMock).not.toHaveBeenCalled();
    expect(result.current.deploy.phase).toBe('updating');
  });

  it('refreshes immediately when a maintenance refusal is reported', async () => {
    getMock.mockResolvedValueOnce(answer(null));
    const { result } = renderDeploy();
    await settle();
    expect(result.current.deploy.phase).toBe('idle');
    getMock.mockResolvedValueOnce(answer(null, CLIENT, {
      maintenance_locked: true,
      expected_duration_seconds: 240,
      update_remaining_seconds: 200,
    }));
    act(() => noteMaintenanceRefusal());
    await settle();
    expect(result.current.deploy.phase).toBe('updating');
  });

  it('follows the socket event and a withdrawal', async () => {
    getMock.mockResolvedValue(answer(null));
    const { result } = renderDeploy();
    await settle();
    expect(result.current.deploy.phase).toBe('idle');
    act(() => result.current.deploy.realtime.onEvent({
      type: 'deploy.announcement', announcement: { remaining_seconds: 300 }, version: CLIENT,
    }));
    expect(result.current.deploy.phase).toBe('countdown');
    act(() => result.current.deploy.realtime.onEvent({
      type: 'deploy.announcement', announcement: null, version: CLIENT,
    }));
    expect(result.current.deploy.phase).toBe('idle');
  });

  it('ignores malformed socket events', async () => {
    getMock.mockResolvedValue(answer(null));
    const { result } = renderDeploy();
    await settle();
    act(() => result.current.deploy.realtime.onEvent({ type: 'deploy.announcement', announcement: 5 }));
    act(() => result.current.deploy.realtime.onEvent({ type: 'notifications.updated' }));
    expect(result.current.deploy.phase).toBe('idle');
  });

  it('falls back to REST when the socket is down and when it reconnects', async () => {
    getMock.mockResolvedValue(answer(null));
    const { result } = renderDeploy();
    await settle();
    getMock.mockResolvedValue(answer(240));
    act(() => result.current.deploy.realtime.onFallbackPoll());
    await settle();
    expect(result.current.deploy.phase).toBe('countdown');
    getMock.mockResolvedValue(answer(null));
    act(() => result.current.deploy.realtime.onReconnect());
    await settle();
    expect(result.current.deploy.phase).toBe('idle');
  });

  it('does not let an older answer overwrite a newer one', async () => {
    let resolveFirst: (value: ReturnType<typeof answer>) => void = () => undefined;
    getMock.mockReturnValueOnce(new Promise((resolve) => { resolveFirst = resolve; }));
    const { result } = renderDeploy();
    getMock.mockResolvedValueOnce(answer(120));
    act(() => result.current.deploy.realtime.onReconnect());
    await settle();
    expect(result.current.deploy.phase).toBe('countdown');
    resolveFirst(answer(null));
    await settle();
    expect(result.current.deploy.phase).toBe('countdown');
  });

  it('keeps asking the server every 5 seconds while it is being updated, and survives refusals', async () => {
    getMock.mockResolvedValueOnce(answer(0));
    const { result } = renderDeploy();
    await settle();
    expect(result.current.deploy.phase).toBe('updating');
    getMock.mockRejectedValueOnce(new Error('503'));
    await act(async () => { vi.advanceTimersByTime(5_000); });
    expect(result.current.deploy.phase).toBe('updating');
    getMock.mockResolvedValueOnce(answer(null, '1.3.0'));
    await act(async () => { vi.advanceTimersByTime(5_000); });
    expect(result.current.deploy.phase).toBe('updated');
  });
});

describe('after the update, in a visible tab', () => {
  async function updatedTab(dirty = false) {
    getMock.mockResolvedValue(answer(0));
    const view = renderDeploy(dirty);
    await settle();
    act(() => view.result.current.deploy.realtime.onEvent({
      type: 'deploy.announcement', announcement: null, version: '1.3.0',
    }));
    return view;
  }

  it('does not reload under the user and offers the reload button', async () => {
    const { result } = await updatedTab();
    expect(result.current.deploy.phase).toBe('updated');
    expect(reloadPageMock).not.toHaveBeenCalled();
    act(() => result.current.deploy.reload());
    expect(reloadPageMock).toHaveBeenCalledTimes(1);
  });

  it('reloads once at the next page change, onto the requested page', async () => {
    const { result } = await updatedTab();
    act(() => result.current.navigate('/app/crops'));
    expect(reloadPageMock).toHaveBeenCalledTimes(1);
    act(() => result.current.navigate('/app/fields'));
    expect(reloadPageMock).toHaveBeenCalledTimes(1);
  });

  it('also reloads on browser Back', async () => {
    getMock.mockResolvedValue(answer(0));
    const view = renderDeploy();
    await settle();
    act(() => view.result.current.navigate('/app/crops'));
    act(() => view.result.current.deploy.realtime.onEvent({
      type: 'deploy.announcement', announcement: null, version: '1.3.0',
    }));
    act(() => view.result.current.navigate(-1));
    expect(reloadPageMock).toHaveBeenCalledTimes(1);
  });

  it('keeps the page when the app redirects by itself', async () => {
    const { result } = await updatedTab();
    act(() => result.current.navigate('/app/crops', { replace: true }));
    expect(reloadPageMock).not.toHaveBeenCalled();
  });

  it('keeps the page when only the query changes', async () => {
    const { result } = await updatedTab();
    act(() => result.current.navigate('/app/dashboard?filter=a'));
    expect(reloadPageMock).not.toHaveBeenCalled();
  });

  it('never reloads by itself while a form has unsaved work', async () => {
    const { result } = await updatedTab(true);
    act(() => result.current.navigate('/app/crops'));
    expect(reloadPageMock).not.toHaveBeenCalled();
    expect(result.current.deploy.phase).toBe('updated');
  });
});

describe('after the update, in a background tab', () => {
  it('reloads right away when nothing is open or unsaved', async () => {
    getMock.mockResolvedValue(answer(null, '1.3.0'));
    setVisibility('hidden');
    renderDeploy();
    await settle();
    expect(reloadPageMock).toHaveBeenCalledTimes(1);
  });

  it('reloads only once per server version', async () => {
    getMock.mockResolvedValue(answer(null, '1.3.0'));
    setVisibility('hidden');
    renderDeploy();
    await settle();
    setVisibility('visible');
    setVisibility('hidden');
    renderDeploy();
    await settle();
    expect(reloadPageMock).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['unsaved work', true, ''],
    ['an open dialog', false, '<div role="dialog" id="blocker"></div>'],
    ['an active edit', false, '<div class="MuiDataGrid-cell--editing" id="blocker"></div>'],
  ])('does not reload with %s', async (_label, dirty, markup) => {
    getMock.mockResolvedValue(answer(null, '1.3.0'));
    setVisibility('hidden');
    document.body.insertAdjacentHTML('beforeend', markup);
    renderDeploy(dirty);
    await settle();
    document.getElementById('blocker')?.remove();
    expect(reloadPageMock).not.toHaveBeenCalled();
  });

  it('a visible tab reloads once the user switches away from it, if still idle', async () => {
    getMock.mockResolvedValue(answer(null, '1.3.0'));
    renderDeploy();
    await settle();
    expect(reloadPageMock).not.toHaveBeenCalled();
    setVisibility('hidden');
    expect(reloadPageMock).toHaveBeenCalledTimes(1);
  });

  it('a tab with unsaved work stays put when the user switches away', async () => {
    getMock.mockResolvedValue(answer(null, '1.3.0'));
    renderDeploy(true);
    await settle();
    setVisibility('hidden');
    expect(reloadPageMock).not.toHaveBeenCalled();
  });

  it('does not refresh or throw when visibility changes after unmount', async () => {
    getMock.mockResolvedValueOnce(answer(null));
    const { unmount } = renderDeploy();
    await settle();
    unmount();
    getMock.mockReset();
    const nowSpy = vi.spyOn(performance, 'now').mockReturnValue(60_000);
    try {
      expect(() => {
        setVisibility('hidden');
        setVisibility('visible');
      }).not.toThrow();
      expect(getMock).not.toHaveBeenCalled();
    } finally {
      nowSpy.mockRestore();
    }
  });
});
