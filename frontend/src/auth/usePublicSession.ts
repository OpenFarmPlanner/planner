import { useCallback, useContext, useEffect, useState } from 'react';

import { getMe } from './authApi';
import { AuthContext } from './authContextShared';
import type { AuthUser } from './types';

/** Last answer, so moving between public pages does not flash the signed-out look. */
let lastKnownUser: AuthUser | null = null;

/** A guest demo counts as signed out on the public pages. */
const asSignedIn = (user: AuthUser | null | undefined): AuthUser | null => (
  user && !user.is_guest_demo ? user : null
);

async function fetchSignedInUser(): Promise<AuthUser | null> {
  try {
    const me = await getMe();
    return me.authenticated ? asSignedIn(me) : null;
  } catch {
    return null;
  }
}

export function resetPublicSessionCache(): void {
  lastKnownUser = null;
}

export interface PublicSession {
  /** The signed-in real account, or `null` (signed out, guest demo, unknown). */
  user: AuthUser | null;
  /** To call when the visitor follows a link into the app. */
  enterApp: () => void;
  signOut: () => Promise<void>;
}

/**
 * Who the visitor of a public page is, for display only.
 *
 * Kept apart from `AuthContext` on purpose: filling its user would write the
 * shared `activeProjectId`, promote or cache a language preference and start
 * the account hint and What's New stores (docs/architecture-overview.md). This
 * only reads `/auth/me/`.
 */
export function usePublicSession(): PublicSession {
  // Optional: public pages must render without an AuthProvider.
  const auth = useContext(AuthContext);
  const [user, setUser] = useState<AuthUser | null>(() => (
    asSignedIn(auth?.user) ?? (auth?.isSessionUnchecked ? lastKnownUser : null)
  ));

  useEffect(() => {
    let active = true;
    void fetchSignedInUser().then((next) => {
      if (!active) return;
      lastKnownUser = next;
      setUser(next);
    });
    return () => { active = false; };
  }, []);

  const enterApp = useCallback((): void => {
    // The login page only checks a session nobody has checked yet. If this app
    // run already found none, but there is one by now, check again.
    if (auth && !auth.isSessionUnchecked && !auth.user) void auth.retryAuthCheck();
  }, [auth]);

  const signOut = useCallback(async (): Promise<void> => {
    await auth?.logout();
    lastKnownUser = null;
    setUser(null);
  }, [auth]);

  return { user, enterApp, signOut };
}
