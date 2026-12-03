import 'axios';

declare module 'axios' {
  interface AxiosRequestConfig {
    /** Pin a multi-request read to the project displayed when it started. */
    expectedProjectId?: number;
  }
}

export function assertActiveProject(projectId: number | null | undefined, active = window.localStorage.getItem('activeProjectId')): asserts projectId is number {
  if (!projectId || !Number.isSafeInteger(projectId) || projectId < 1 || String(projectId) !== active) {
    throw new Error('The active project changed.');
  }
}
