import type { ReactNode } from 'react';
import { AuthContext, type AuthContextValue } from '../../auth/authContextShared';
import type { AuthUser } from '../../auth/types';

/** Renders children as a user of a server with contributor trust (#2419) active. */
export function ContributorTrustActive({ children }: { children: ReactNode }) {
  const value = {
    user: { crop_library_contributor_trust_enabled: true } as AuthUser,
  } as AuthContextValue;
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}
