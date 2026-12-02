import { readAccountHints, writeAccountHint } from './accountHintApi';
import { AuthApiError } from './authApi';
import type { AccountHintEvent, AccountHintsState } from './types';

export const TABLE_EDIT_HINT_MAX_SHOWN = 3;

type PendingEvent = {
  event: AccountHintEvent;
  generation: number;
  saving: boolean;
  displayCount?: number;
};

function mergeProgress(current: AccountHintsState, next: AccountHintsState): AccountHintsState {
  return {
    generation: current.generation,
    retired: [...new Set([...current.retired, ...next.retired])],
    table_edit: {
      done: current.table_edit.done || next.table_edit.done,
      shown_count: Math.max(current.table_edit.shown_count, next.table_edit.shown_count),
    },
    task_drag_done: current.task_drag_done || next.task_drag_done,
  };
}

function previewEvent(state: AccountHintsState, { event: data, displayCount }: PendingEvent): AccountHintsState {
  switch (data.hint) {
    case 'table-edit': {
      if (state.table_edit.done) return state;
      const count = Math.max(state.table_edit.shown_count, displayCount ?? 0);
      return { ...state, table_edit: { shown_count: count, done: data.event !== 'shown' || count >= TABLE_EDIT_HINT_MAX_SHOWN } };
    }
    case 'task-drag':
      return { ...state, task_drag_done: true };
    default:
      return state.retired.includes(data.hint) ? state : { ...state, retired: [...state.retired, data.hint] };
  }
}

const api = { read: readAccountHints, write: writeAccountHint };

/** Keep pending gestures in memory and reconcile receipts by their reset generation. */
export function createAccountHintStore(account: number, transport = api) {
  const listeners = new Set<() => void>();
  const pending = new Map<string, PendingEvent>();
  let confirmed: AccountHintsState | null = null;
  let snapshot: AccountHintsState | null = null;
  let refreshing: Promise<void> | null = null;

  const notify = () => {
    snapshot = confirmed;
    for (const event of pending.values()) if (snapshot) snapshot = previewEvent(snapshot, event);
    listeners.forEach(listener => listener());
  };
  const accept = (next: AccountHintsState) => {
    if (confirmed && next.generation < confirmed.generation) return;
    if (confirmed?.generation === next.generation) {
      confirmed = mergeProgress(confirmed, next);
    } else {
      confirmed = next;
      for (const [key, record] of pending) {
        if (record.generation !== next.generation) pending.delete(key);
      }
    }
    notify();
  };
  const save = async (key: string, record: PendingEvent): Promise<void> => {
    if (record.saving || pending.get(key) !== record) return;
    record.saving = true;
    try {
      const state = await transport.write(account, record.generation, record.event);
      if (pending.get(key) === record) pending.delete(key);
      accept(state);
    } finally {
      record.saving = false;
    }
  };
  const record = (event: AccountHintEvent): Promise<void> => {
    if (!confirmed) return Promise.resolve();
    const key = event.event === 'shown' ? event.display_id : event.hint;
    let entry = pending.get(key);
    if (!entry) {
      entry = {
        event, generation: confirmed.generation, saving: false,
        displayCount: event.event === 'shown'
          ? Math.min(TABLE_EDIT_HINT_MAX_SHOWN, (snapshot?.table_edit.shown_count ?? 0) + 1) : undefined,
      };
      pending.set(key, entry);
      notify();
    }
    return save(key, entry);
  };
  const refresh = () => {
    if (!refreshing) {
      refreshing = transport.read(account).then(accept).finally(() => { refreshing = null; });
    }
    return refreshing;
  };
  const retry = () => Promise.all([...pending].map(([key, entry]) => save(key, entry))).then(() => undefined);
  const reset = async (): Promise<void> => {
    const submit = async () => {
      if (confirmed) accept(await transport.write(account, confirmed.generation, { event: 'reset' }));
    };
    const staleReset = (error: unknown) => error instanceof AuthApiError && error.code === 'hint_reset_stale';
    try {
      await submit();
    } catch (error) {
      if (!staleReset(error)) throw error;
      // This read must start after the conflict. An older focus refresh could
      // still be holding the generation the server just rejected.
      accept(await transport.read(account));
      try {
        await submit();
      } catch (failure) {
        if (!staleReset(failure)) throw failure;
        throw new Error('The hint reset conflicted again.', { cause: failure });
      }
    }
  };
  return {
    account, accept, record, refresh, retry, reset,
    getSnapshot: () => snapshot,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}

export type AccountHintStore = ReturnType<typeof createAccountHintStore>;
