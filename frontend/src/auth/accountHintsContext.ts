import { createContext, useContext } from 'react';
import type { AccountHintEvent, AccountHintsState } from './types';

interface AccountHintsContextValue {
  account: number;
  state: AccountHintsState;
  legacyReady: boolean;
  record: (event: AccountHintEvent) => void;
  reset: () => Promise<void>;
}

export const AccountHintsContext = createContext<AccountHintsContextValue | null>(null);
export const useAccountHints = () => useContext(AccountHintsContext);
