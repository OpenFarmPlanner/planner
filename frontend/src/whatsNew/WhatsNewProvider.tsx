import { useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from 'react';
import type { AuthUser } from '../auth/types';
import { WhatsNewContext, type WhatsNewContextValue } from './whatsNewContext';
import { createWhatsNewStore, type WhatsNewSnapshot } from './whatsNewStore';

const emptySnapshot: WhatsNewSnapshot = { status: null, openingStatus: null };
const noSnapshot = () => emptySnapshot;
const noSubscription = () => () => undefined;

/**
 * Account-synced What's New state. Every sign-in, by password or by a restored
 * session, starts a new app opening with its own store.
 */
export function WhatsNewProvider({ user, children }: { user: AuthUser | null; children: ReactNode }) {
  const account = user?.id ?? null;
  const store = useMemo(() => (account === null ? null : createWhatsNewStore(account)), [account]);
  const snapshot = useSyncExternalStore(store?.subscribe ?? noSubscription, store?.getSnapshot ?? noSnapshot);
  const [history, setHistory] = useState<{ account: number | null; open: boolean }>({ account: null, open: false });
  const historyOpen = history.open && history.account === account;

  useEffect(() => store?.start(), [store]);

  const value = useMemo<WhatsNewContextValue | null>(() => (store ? {
    account: store.account,
    status: snapshot.status,
    openingStatus: snapshot.openingStatus,
    historyOpen,
    openHistory: () => setHistory({ account: store.account, open: true }),
    closeHistory: () => setHistory({ account: store.account, open: false }),
    refresh: store.refresh,
    markSeen: store.markSeen,
    setAutoShow: store.setAutoShow,
    claimSummary: store.claimSummary,
    takeOpeningCheck: store.takeOpeningCheck,
  } : null), [historyOpen, snapshot, store]);

  return <WhatsNewContext.Provider value={value}>{children}</WhatsNewContext.Provider>;
}
