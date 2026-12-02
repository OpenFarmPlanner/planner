import { useCallback, useRef, useState } from 'react';
import { useAccountHints } from '../../auth/accountHintsContext';
import { TABLE_EDIT_HINT_MAX_SHOWN } from '../../auth/accountHintStore';
import type { TableEditHintState } from '../../auth/types';

export function isTableEditHintRetired(state: TableEditHintState): boolean {
  return state.done || state.shown_count >= TABLE_EDIT_HINT_MAX_SHOWN;
}

export interface EditHintControls {
  open: boolean;
  anchorEl: HTMLElement | null;
  requestHint: (anchorEl: HTMLElement) => void;
  markEdited: () => void;
  close: () => void;
  dismiss: () => void;
}

export function useEditHint(): EditHintControls {
  const account = useAccountHints();
  const record = account?.record;
  const state = account?.state.table_edit;
  const scope = account ? `${account.account}:${account.state.generation}` : null;
  const [shown, setShown] = useState<{ scope: string; anchor: HTMLElement } | null>(null);
  const shownSinceMount = useRef<string | null>(null);
  const anchorEl = shown && shown.scope === scope ? shown.anchor : null;

  const requestHint = useCallback((anchor: HTMLElement) => {
    if (!scope || !state || !record || shownSinceMount.current === scope || isTableEditHintRetired(state)) return;
    shownSinceMount.current = scope;
    setShown({ scope, anchor });
    record({ event: 'shown', hint: 'table-edit', display_id: crypto.randomUUID() });
  }, [record, scope, state]);
  const retire = useCallback((event: 'used' | 'dismissed') => {
    setShown(null);
    if (state && !isTableEditHintRetired(state)) record?.({ event, hint: 'table-edit' });
  }, [record, state]);
  const markEdited = useCallback(() => retire('used'), [retire]);
  const dismiss = useCallback(() => retire('dismissed'), [retire]);
  const close = useCallback(() => setShown(null), []);

  return { open: anchorEl !== null, anchorEl, requestHint, markEdited, close, dismiss };
}
