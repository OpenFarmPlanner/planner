/** Temporary bridge for explicit, user-scoped browser keys. Remove with #1888. */
import { useEffect, useState } from 'react';
import { postHintUpdate } from './accountHintApi';
import type { AccountHintStore } from './accountHintStore';
import type { AccountHintsState, DismissibleAccountHint } from './types';

const PREFIX = 'ofp.contextMenuHintDismissed';
const TABLES = [
  'default', 'editableDataGrid', 'plantingPlans', 'fieldsBeds', 'fieldsBedsHierarchy',
  'suppliers', 'seedDemand', 'youngPlantDemand',
];

export function readLegacyHintDismissals(storage: Storage, account: number): Map<string, DismissibleAccountHint> {
  const saved = new Map<string, DismissibleAccountHint>();
  const read = (context: string, hint: DismissibleAccountHint, suffix = '') => {
    const key = `${PREFIX}:user:${account}:context:${context}${suffix}`;
    if (storage.getItem(key) === '1') saved.set(key, hint);
  };
  for (const table of TABLES) {
    read(table, 'table-context-menu-mouse');
    read(table, 'table-context-menu-touch', ':touch');
  }
  read('growing-areas-graphic', 'graphic-context-menu-mouse');
  read('growing-areas-graphic', 'graphic-context-menu-touch', ':touch');
  read('growing-areas-graphic-optional-planning', 'graphic-optional-planning');
  return saved;
}

export function useLegacyHintImport(
  store: AccountHintStore | null, generation: number | undefined,
  reportError: (retry: () => void) => void,
): boolean {
  const [finishedStore, setFinishedStore] = useState<AccountHintStore | null>(null);
  const done = generation !== 0 || finishedStore === store;
  useEffect(() => {
    if (!store || done) return;
    let active = true;
    let saving = false;
    const importHints = async () => {
      if (!active || saving) return;
      let entries: ReturnType<typeof readLegacyHintDismissals>;
      try {
        entries = readLegacyHintDismissals(window.localStorage, store.account);
      } catch {
        // Storage can be disabled by the browser. The account still works.
        setFinishedStore(store);
        return;
      }
      if (!entries.size) {
        setFinishedStore(store);
        return;
      }
      saving = true;
      try {
        const result = await postHintUpdate<{ state: AccountHintsState; imported: boolean }>(
          '/auth/account/legacy-hints/',
          { account: store.account, generation, hints: [...new Set(entries.values())] },
        );
        if (!active) return;
        store.accept(result.state);
        if (result.imported) {
          try {
            entries.forEach((_, key) => window.localStorage.removeItem(key));
          } catch { /* Re-import is safe if the browser denied deletion. */ }
        }
        setFinishedStore(store);
      } catch {
        if (active) reportError(() => { void importHints(); });
      } finally {
        saving = false;
      }
    };
    const retry = () => { void importHints(); };
    retry();
    window.addEventListener('focus', retry);
    window.addEventListener('online', retry);
    return () => {
      active = false;
      window.removeEventListener('focus', retry);
      window.removeEventListener('online', retry);
    };
  }, [done, generation, reportError, store]);
  return done;
}
