import { useContext } from 'react';
import { AuthContext } from '../auth/authContextShared';
import type { UnitSystem } from '../utils/measurementConversion';

/** The unit system of the active project; metric without a project (docs/units.md). */
export function useUnitSystem(): UnitSystem {
  const auth = useContext(AuthContext);
  const membership = auth?.user?.memberships?.find((item) => item.project_id === auth.activeProjectId);
  return membership?.project_unit_system ?? 'metric';
}
