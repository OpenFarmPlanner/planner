import { describe, expect, it, vi } from 'vitest';
import { createWhatsNewStore } from '../whatsNewStore';
import type { WhatsNewStatus, WhatsNewSummary } from '../types';

const status = (overrides: Partial<WhatsNewStatus> = {}): WhatsNewStatus => ({
  account: 7, published: true, auto_show: true, unread: 2, summary_due: true, ...overrides,
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

describe('createWhatsNewStore', () => {
  it('keeps the opening state and never lets an older read overwrite a later write', async () => {
    const slowRead = deferred<WhatsNewStatus>();
    const transport = {
      readStatus: vi.fn().mockResolvedValueOnce(status()).mockReturnValueOnce(slowRead.promise),
      recordSeen: vi.fn().mockResolvedValue(status({ unread: 0, summary_due: false })),
      saveAutoShow: vi.fn(),
      claimSummary: vi.fn(),
    };
    const store = createWhatsNewStore(7, transport);
    const stop = store.start();
    await vi.waitFor(() => expect(store.getSnapshot().openingStatus?.unread).toBe(2));
    const refresh = store.refresh();
    await store.markSeen(['a', 'b']);
    slowRead.resolve(status({ unread: 2 }));
    await refresh;
    expect(store.getSnapshot().status?.unread).toBe(0);
    expect(store.getSnapshot().openingStatus?.summary_due).toBe(true);
    expect(transport.recordSeen).toHaveBeenCalledWith(7, ['a', 'b']);
    stop();
  });

  it('grants the opening check once and stays quiet when the optional read fails', async () => {
    const transport = {
      readStatus: vi.fn().mockRejectedValue(new Error('offline')),
      recordSeen: vi.fn(), saveAutoShow: vi.fn(),
      claimSummary: vi.fn<() => Promise<WhatsNewSummary>>(),
    };
    const store = createWhatsNewStore(7, transport);
    const stop = store.start();
    await vi.waitFor(() => expect(transport.readStatus).toHaveBeenCalled());
    await Promise.resolve();
    expect(store.takeOpeningCheck()).toBe(false);
    expect(store.getSnapshot().status).toBeNull();
    stop();
    const fresh = createWhatsNewStore(7, transport);
    expect(fresh.takeOpeningCheck()).toBe(true);
    expect(fresh.takeOpeningCheck()).toBe(false);
  });

  it('ignores responses that belong to another account', async () => {
    const transport = {
      readStatus: vi.fn().mockResolvedValue(status({ account: 8 })),
      recordSeen: vi.fn(), saveAutoShow: vi.fn(), claimSummary: vi.fn(),
    };
    const store = createWhatsNewStore(7, transport);
    await store.refresh();
    expect(store.getSnapshot().status).toBeNull();
  });
});
