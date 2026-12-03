import { createContext, useContext } from 'react';
import type { WhatsNewStatus, WhatsNewSummary } from './types';

export interface WhatsNewContextValue {
  account: number;
  /** Latest known state; null until the first read (or when it failed). */
  status: WhatsNewStatus | null;
  /** The state read when this app opening started; later reads never trigger an overview. */
  openingStatus: WhatsNewStatus | null;
  historyOpen: boolean;
  openHistory: () => void;
  closeHistory: () => void;
  refresh: () => Promise<void>;
  markSeen: (entries: string[]) => Promise<void>;
  setAutoShow: (enabled: boolean) => Promise<void>;
  claimSummary: () => Promise<WhatsNewSummary>;
  /** True exactly once per app opening; the caller then decides whether to show the overview. */
  takeOpeningCheck: () => boolean;
}

export const WhatsNewContext = createContext<WhatsNewContextValue | null>(null);

/** Null for signed-out users or when the provider is absent (some tests). */
export function useWhatsNew(): WhatsNewContextValue | null {
  return useContext(WhatsNewContext);
}
