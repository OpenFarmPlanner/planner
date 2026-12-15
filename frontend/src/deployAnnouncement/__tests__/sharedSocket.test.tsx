import { renderHook } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useNotifications } from '../../notifications/useNotifications';

const { socketOptions, listMock } = vi.hoisted(() => ({
  socketOptions: [] as Array<{
    path: string | null;
    onEvent: (event: { type: string }) => void;
    onFallbackPoll: () => void;
    onReconnect: () => void;
  }>,
  listMock: vi.fn(),
}));

vi.mock('../../api/api', async () => {
  const actual = await vi.importActual<typeof import('../../api/api')>('../../api/api');
  return { ...actual, notificationAPI: { list: listMock, markRead: vi.fn(), markAllRead: vi.fn() } };
});
vi.mock('../../realtime/useWebSocket', () => ({
  useWebSocket: (options: (typeof socketOptions)[number]) => { socketOptions.push(options); },
}));

beforeEach(() => {
  socketOptions.length = 0;
  listMock.mockReset();
  listMock.mockResolvedValue({ data: { results: [], unread_count: 0 } });
});

describe('the notification socket carries the deploy announcement', () => {
  it('hands every event, fallback poll and reconnect to the shared handlers too', () => {
    const shared = { onEvent: vi.fn(), onFallbackPoll: vi.fn(), onReconnect: vi.fn() };
    renderHook(() => useNotifications(true, shared), { wrapper: MemoryRouter });
    const options = socketOptions.at(-1)!;
    expect(options.path).toBe('ws/notifications/');
    options.onEvent({ type: 'deploy.announcement' });
    options.onFallbackPoll();
    options.onReconnect();
    expect(shared.onEvent).toHaveBeenCalledWith({ type: 'deploy.announcement' });
    expect(shared.onFallbackPoll).toHaveBeenCalledTimes(1);
    expect(shared.onReconnect).toHaveBeenCalledTimes(1);
  });

  it('keeps working without shared handlers', () => {
    renderHook(() => useNotifications(true), { wrapper: MemoryRouter });
    const options = socketOptions.at(-1)!;
    expect(() => {
      options.onEvent({ type: 'notifications.updated' });
      options.onFallbackPoll();
      options.onReconnect();
    }).not.toThrow();
  });
});
