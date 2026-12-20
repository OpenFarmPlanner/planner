import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useSyncExternalStore, type ReactNode } from 'react';
import { useTranslation } from '../i18n';
import { showGlobalSnackbar } from '../utils/globalSnackbar';
import { AccountHintsContext } from './accountHintsContext';
import { createAccountHintStore } from './accountHintStore';
import { useLegacyHintImport } from './legacyHintImport';
import type { AccountHintEvent, AuthUser } from './types';

const noSnapshot = () => null;
const noSubscription = () => () => undefined;

export function AccountHintsProvider({ user, children }: { user: AuthUser | null; children: ReactNode }) {
  const { t } = useTranslation(['account', 'common']);
  const account = user?.id ?? null;
  const store = useMemo(() => account === null ? null : createAccountHintStore(account), [account]);
  const activeStore = useRef(store);
  useLayoutEffect(() => {
    activeStore.current = store;
    return () => { activeStore.current = null; };
  }, [store]);
  const state = useSyncExternalStore(store?.subscribe ?? noSubscription, store?.getSnapshot ?? noSnapshot);
  const bootstrap = user?.account_hints;
  useEffect(() => {
    if (store && bootstrap) store.accept(bootstrap);
  }, [bootstrap, store]);

  const reportError = useCallback((retry: () => void) => {
    showGlobalSnackbar({
      severity: 'error', message: t('account:hints.saveFailed'),
      actionLabel: t('common:runtime.retryAction'), onAction: retry,
    });
  }, [t]);
  const legacyReady = useLegacyHintImport(store, state?.generation, reportError);

  useEffect(() => {
    if (!store) return;
    let active = true;
    const retryPending = () => {
      if (!active) return;
      void store.retry().catch(() => { if (active) reportError(retryPending); });
    };
    const reconcile = () => {
      void store.refresh().catch(() => undefined).then(retryPending);
    };
    window.addEventListener('focus', reconcile);
    window.addEventListener('online', reconcile);
    return () => {
      active = false;
      window.removeEventListener('focus', reconcile);
      window.removeEventListener('online', reconcile);
    };
  }, [reportError, store]);

  const record = useCallback((event: AccountHintEvent) => {
    if (!store || activeStore.current !== store) return;
    const showError = () => { if (activeStore.current === store) reportError(retry); };
    const retry = () => {
      if (activeStore.current === store) void store.retry().catch(showError);
    };
    void store.record(event).catch(showError);
  }, [reportError, store]);
  const value = store && state ? { account: store.account, state, legacyReady, record, reset: store.reset } : null;

  return <AccountHintsContext.Provider value={value}>{children}</AccountHintsContext.Provider>;
}
