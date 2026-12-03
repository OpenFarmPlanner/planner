import { useEffect } from 'react';

const active = new Set<symbol>();

/** True while any mounted editor reports unsaved changes (see useNavigationBlocker). */
export function hasUnsavedWork(): boolean {
  return active.size > 0;
}

/** Register unsaved work for as long as `dirty` is true, so app-level prompts can wait. */
export function useUnsavedWorkRegistration(dirty: boolean): void {
  useEffect(() => {
    if (!dirty) return;
    const token = Symbol('unsaved-work');
    active.add(token);
    return () => { active.delete(token); };
  }, [dirty]);
}
