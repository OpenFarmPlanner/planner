import { useSyncExternalStore, type ReactNode } from 'react';
import { vi } from 'vitest';
import { AccountHintsContext } from '../../auth/accountHintsContext';
import { createAccountHintStore } from '../../auth/accountHintStore';
import type { AccountHintEvent, AccountHintsState } from '../../auth/types';

export const emptyHints = (generation = 0): AccountHintsState => ({
  generation, retired: [], table_edit: { done: false, shown_count: 0 }, task_drag_done: false,
});

export function createHintHarness(seed = emptyHints(), account = 7) {
  let server = seed;
  const read = vi.fn(async () => server);
  const write = vi.fn(async (_account: number, generation: number, event: AccountHintEvent | { event: 'reset' }) => {
    if (generation !== server.generation) return server;
    if (event.event === 'reset') server = emptyHints(generation + 1);
    else if (event.hint === 'table-edit') {
      const count = server.table_edit.shown_count + Number(event.event === 'shown');
      server = { ...server, table_edit: { done: event.event !== 'shown' || count >= 3, shown_count: count } };
    } else if (event.hint === 'task-drag') server = { ...server, task_drag_done: true };
    else server = { ...server, retired: [...new Set([...server.retired, event.hint])] };
    return server;
  });
  const store = createAccountHintStore(account, { read, write });
  store.accept(seed);
  const record = vi.fn((event: AccountHintEvent) => { void store.record(event).catch(() => undefined); });
  const Wrapper = ({ children }: { children: ReactNode }) => {
    const state = useSyncExternalStore(store.subscribe, store.getSnapshot);
    return <AccountHintsContext.Provider value={state && {
      account, state, legacyReady: true, record, reset: store.reset,
    }}>{children}</AccountHintsContext.Provider>;
  };
  return { Wrapper, store, record, read, write };
}
