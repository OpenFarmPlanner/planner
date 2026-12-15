const STORAGE_KEY = 'openFarmPlanner.deployReloadVersion';

/**
 * Lets a reload that nobody asked for happen once per server version.
 *
 * If the reload does not bring the tab to that version (a stale cache, a
 * misrouted asset), a second automatic attempt would loop; the reload button
 * stays available instead. The user's own click is never guarded.
 */
export function claimAutomaticDeployReload(serverVersion: string): boolean {
  try {
    if (window.sessionStorage.getItem(STORAGE_KEY) === serverVersion) return false;
    window.sessionStorage.setItem(STORAGE_KEY, serverVersion);
    return true;
  } catch {
    return false;
  }
}
