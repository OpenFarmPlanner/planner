import type { ReactNode } from 'react';

import { AuthContext, type AuthContextValue } from '../../auth/authContextShared';
import type { AuthUser } from '../../auth/types';

/** Renders children in a project with US customary units (#3231). */
export function UsCustomaryProject({ children }: { children: ReactNode }) {
  const value = {
    activeProjectId: 1,
    user: { memberships: [{ project_id: 1, project_unit_system: 'us_customary' }] } as AuthUser,
  } as AuthContextValue;
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}
