import { useContext } from 'react';
import { AuthContext } from '../auth/authContextShared';
import type { AuthUser } from '../auth/types';

/**
 * Whether risk-based contributions and contributor trust (#2419) are active on
 * this server. Off, contributions are queued as before and the moderation
 * views keep their earlier scope.
 */
export function isContributorTrustEnabled(user: AuthUser | null | undefined): boolean {
  return Boolean(user?.crop_library_contributor_trust_enabled);
}

/** {@link isContributorTrustEnabled} for the signed-in user; false outside the auth provider. */
export function useContributorTrustEnabled(): boolean {
  return isContributorTrustEnabled(useContext(AuthContext)?.user);
}
