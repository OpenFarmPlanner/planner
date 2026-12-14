import { useCallback, useState } from 'react';
import { dismissPrivacyNotice } from '../../auth/authApi';
import type { PrivacyNotice } from '../../auth/types';
import { useAuth } from '../../auth/useAuth';

export interface PrivacyNoticeState {
  /** The notice still to show the signed-in account, or null. */
  notice: PrivacyNotice | null;
  /** Close the notice for good. Informs only: it never records a consent. */
  dismiss: () => void;
}

/**
 * The pending privacy information notice (#2528). Closing hides it at once;
 * persisting the closure is best effort, because a failed save only means
 * the notice returns on a later visit, never that the app is blocked.
 */
export function usePrivacyNotice(): PrivacyNoticeState {
  const { user } = useAuth();
  const [closedKey, setClosedKey] = useState<string | null>(null);
  const pending = user && !user.is_guest_demo ? user.privacy_notice ?? null : null;
  const key = pending && user ? `${user.id}:${pending.id}` : null;
  const notice = pending && key !== closedKey ? pending : null;

  const dismiss = useCallback(() => {
    if (!pending || !key) return;
    setClosedKey(key);
    void dismissPrivacyNotice(pending.id).catch(() => undefined);
  }, [key, pending]);

  return { notice, dismiss };
}
