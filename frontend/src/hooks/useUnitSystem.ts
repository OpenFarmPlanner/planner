import { useContext } from 'react';
import { AuthContext } from '../auth/authContextShared';
import type { AuthUser } from '../auth/types';
import type { UnitSystem } from '../utils/measurementConversion';

/** The unit system of a project the user is a member of; metric without one. */
export function resolveUnitSystem(
  user: Pick<AuthUser, 'memberships'> | null | undefined,
  activeProjectId: number | null | undefined,
): UnitSystem {
  const membership = user?.memberships?.find((item) => item.project_id === activeProjectId);
  return membership?.project_unit_system ?? 'metric';
}

/** The unit system of the active project; metric without a project (docs/units.md). */
export function useUnitSystem(): UnitSystem {
  const auth = useContext(AuthContext);
  return resolveUnitSystem(auth?.user, auth?.activeProjectId);
}
