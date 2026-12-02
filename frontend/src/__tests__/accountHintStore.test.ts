import { describe, expect, it, vi } from 'vitest';
import { createAccountHintStore } from '../auth/accountHintStore';
import { AuthApiError } from '../auth/authApi';
import type { AccountHintsState } from '../auth/types';
import { emptyHints } from './helpers/accountHints';

const tableMouse = { event: 'used', hint: 'table-context-menu-mouse' } as const;

describe('account hint persistence', () => {
  it('keeps a failed meaningful event queued and retries it with the same generation', async () => {
    const server = emptyHints();
    const read = vi.fn(async () => server);
    const write = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({
      ...server, retired: [tableMouse.hint],
    });
    const store = createAccountHintStore(8, { read, write });
    expect(store.getSnapshot()).toBeNull();
    await store.refresh();
    await expect(store.record(tableMouse)).rejects.toThrow('offline');
    expect(store.getSnapshot()?.retired).toEqual([tableMouse.hint]);
    await store.retry();
    expect(write.mock.calls).toEqual([[8, 0, tableMouse], [8, 0, tableMouse]]);
    expect(store.getSnapshot()?.retired).toEqual([tableMouse.hint]);
  });

  it('ignores a late old-generation receipt after reset and does not queue it again', async () => {
    const initial = emptyHints();
    let resolveLate: (state: AccountHintsState) => void = () => {};
    const late = new Promise<AccountHintsState>(resolve => { resolveLate = resolve; });
    const write = vi.fn().mockReturnValueOnce(late).mockResolvedValueOnce(emptyHints(1));
    const store = createAccountHintStore(8, { read: vi.fn(async () => initial), write });
    store.accept(initial);
    const pending = store.record(tableMouse);
    await store.reset();
    resolveLate({ ...initial, retired: [tableMouse.hint] });
    await pending;
    await store.retry();
    store.accept(initial);
    expect(write.mock.calls).toEqual([[8, 0, tableMouse], [8, 0, { event: 'reset' }]]);
    expect(store.getSnapshot()).toEqual(emptyHints(1));
  });

  it('refreshes and reapplies an explicit reset when another device reset first', async () => {
    const changed = { ...emptyHints(1), retired: [tableMouse.hint] };
    const conflict = new AuthApiError('The account changed.', { status: 409, code: 'hint_reset_stale' });
    const write = vi.fn().mockRejectedValueOnce(conflict).mockResolvedValueOnce(emptyHints(2));
    const read = vi.fn(async () => changed);
    const store = createAccountHintStore(8, { read, write });
    store.accept(emptyHints());
    await store.reset();
    expect(read).toHaveBeenCalledWith(8);
    expect(write.mock.calls).toEqual([[8, 0, { event: 'reset' }], [8, 1, { event: 'reset' }]]);
    expect(store.getSnapshot()).toEqual(emptyHints(2));
  });
});
