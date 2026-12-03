import {
  claimWhatsNewSummary, readWhatsNewStatus, recordWhatsNewSeen, saveWhatsNewAutoShow,
} from './whatsNewApi';
import type { WhatsNewStatus, WhatsNewSummary } from './types';

export const WHATS_NEW_CHANNEL = 'ofp-whats-new';

export interface WhatsNewSnapshot {
  status: WhatsNewStatus | null;
  /** The state read when this app opening started; later reads never trigger an overview. */
  openingStatus: WhatsNewStatus | null;
}

const api = {
  readStatus: readWhatsNewStatus,
  recordSeen: recordWhatsNewSeen,
  saveAutoShow: saveWhatsNewAutoShow,
  claimSummary: claimWhatsNewSummary,
};

/**
 * One app opening of one account. Responses are applied in request order, so
 * a slow read can never overwrite the state a later write returned; writes
 * are announced to other tabs, which then reconcile from the server.
 */
export function createWhatsNewStore(account: number, transport = api) {
  const listeners = new Set<() => void>();
  let snapshot: WhatsNewSnapshot = { status: null, openingStatus: null };
  let requested = 0;
  let accepted = 0;
  let openingChecked = false;
  let channel: BroadcastChannel | null = null;

  const publish = (next: WhatsNewSnapshot) => {
    snapshot = next;
    listeners.forEach(listener => listener());
  };
  const track = async <T,>(load: () => Promise<T>, pick: (value: T) => WhatsNewStatus): Promise<T> => {
    const seq = ++requested;
    const value = await load();
    const status = pick(value);
    if (seq > accepted && status.account === account) {
      accepted = seq;
      publish({ ...snapshot, status });
    }
    return value;
  };
  const write = async <T,>(load: () => Promise<T>, pick: (value: T) => WhatsNewStatus): Promise<T> => {
    const value = await track(load, pick);
    channel?.postMessage({ account });
    return value;
  };
  const refresh = () => track(() => transport.readStatus(account), status => status).then(() => undefined);

  /** Read the opening state and keep it reconciled; returns the cleanup. */
  const start = (): (() => void) => {
    // The feed is optional: a failed read leaves the app usable and quiet.
    void track(() => transport.readStatus(account), status => status).then(
      status => publish({ ...snapshot, openingStatus: status }),
      () => { openingChecked = true; },
    );
    const reconcile = () => {
      if (document.visibilityState === 'visible') void refresh().catch(() => undefined);
    };
    const onMessage = (event: MessageEvent<{ account?: number }>) => {
      if (event.data?.account === account) reconcile();
    };
    channel = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel(WHATS_NEW_CHANNEL);
    channel?.addEventListener('message', onMessage);
    window.addEventListener('focus', reconcile);
    window.addEventListener('online', reconcile);
    document.addEventListener('visibilitychange', reconcile);
    return () => {
      channel?.close();
      channel = null;
      window.removeEventListener('focus', reconcile);
      window.removeEventListener('online', reconcile);
      document.removeEventListener('visibilitychange', reconcile);
    };
  };

  return {
    account,
    start,
    refresh,
    markSeen: async (entries: string[]): Promise<void> => {
      if (entries.length > 0) await write(() => transport.recordSeen(account, entries), status => status);
    },
    setAutoShow: async (enabled: boolean): Promise<void> => {
      await write(() => transport.saveAutoShow(account, enabled), status => status);
    },
    claimSummary: (): Promise<WhatsNewSummary> =>
      write(() => transport.claimSummary(account), summary => summary.status),
    takeOpeningCheck: (): boolean => {
      if (openingChecked) return false;
      openingChecked = true;
      return true;
    },
    getSnapshot: () => snapshot,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}

export type WhatsNewStore = ReturnType<typeof createWhatsNewStore>;
