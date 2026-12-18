import type {
  ApiTokenScope,
  McpOAuthConnectedProject,
  McpOAuthProjectSelectionItem,
} from '../../api/types';

/** Selected project id → permission granted for it. Unselected projects are absent. */
export type McpProjectSelection = Record<number, ApiTokenScope>;

export interface McpSelectableProject {
  id: number;
  name: string;
}

const SCOPE_RANK: Record<ApiTokenScope, number> = { read: 0, write: 1, delete: 2 };

/** Every permission starts at read; a lone project is preselected, several are not (#2752). */
export function initialMcpProjectSelection(projects: McpSelectableProject[]): McpProjectSelection {
  return projects.length === 1 ? { [projects[0].id]: 'read' } : {};
}

export function mcpSelectionFromConnection(
  projects: McpOAuthConnectedProject[],
): McpProjectSelection {
  return Object.fromEntries(projects.map((project) => [project.id, project.scope]));
}

export function mcpSelectionToPayload(
  selection: McpProjectSelection,
): McpOAuthProjectSelectionItem[] {
  return Object.entries(selection).map(([projectId, scope]) => ({
    project_id: Number(projectId),
    scope,
  }));
}

export function isMcpSelectionEmpty(selection: McpProjectSelection): boolean {
  return Object.keys(selection).length === 0;
}

/**
 * Whether ``next`` reaches more than ``previous``: a project that was not
 * connected, a higher permission, or the automatic option switched on.
 */
export function mcpSelectionGrantsMore(
  previous: McpProjectSelection,
  next: McpProjectSelection,
  previousAutoAdd: boolean,
  nextAutoAdd: boolean,
): boolean {
  if (nextAutoAdd && !previousAutoAdd) {
    return true;
  }
  return Object.entries(next).some(([projectId, scope]) => {
    const before = previous[Number(projectId)];
    return before === undefined || SCOPE_RANK[scope] > SCOPE_RANK[before];
  });
}
