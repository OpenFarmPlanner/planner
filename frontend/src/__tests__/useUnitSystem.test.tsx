import { renderHook } from '@testing-library/react';
import type { ContextType, ReactNode } from 'react';
import { describe, expect, it } from 'vitest';

import { AuthContext } from '../auth/authContextShared';
import type { ProjectMembershipInfo } from '../auth/types';
import { useUnitSystem } from '../hooks/useUnitSystem';

function unitSystemFor(memberships: ProjectMembershipInfo[], activeProjectId: number | null) {
  const value = { user: { memberships }, activeProjectId } as unknown as ContextType<typeof AuthContext>;
  const wrapper = ({ children }: { children: ReactNode }) => (
    <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
  );
  return renderHook(() => useUnitSystem(), { wrapper }).result.current;
}

describe('useUnitSystem', () => {
  const memberships: ProjectMembershipInfo[] = [
    { project_id: 1, project_name: 'Metric', role: 'admin', project_unit_system: 'metric' },
    { project_id: 2, project_name: 'US', role: 'member', project_unit_system: 'us_customary' },
    { project_id: 3, project_name: 'Older answer', role: 'member' },
  ];

  it('follows the active project', () => {
    expect(unitSystemFor(memberships, 1)).toBe('metric');
    expect(unitSystemFor(memberships, 2)).toBe('us_customary');
  });

  it('is metric without a project or a known setting', () => {
    expect(unitSystemFor(memberships, 3)).toBe('metric');
    expect(unitSystemFor(memberships, null)).toBe('metric');
    expect(renderHook(() => useUnitSystem()).result.current).toBe('metric');
  });
});
