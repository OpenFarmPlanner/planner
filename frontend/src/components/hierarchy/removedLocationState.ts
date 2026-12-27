import { EXPANDED_STORAGE_PREFIX } from './hooks/useExpandedState';
import {
  getStoredViewStateKeys,
  readStoredViewState,
  removeStoredViewState,
  updateStoredViewState,
} from '../../utils/viewStateStorage';

export const graphicalLocationStorageKey = (projectId: number | null): string => `graphicalLocation.${projectId}`;
export const graphicalRotationStorageKey = (projectId: number | null): string => `graphicalRotation.${projectId}`;
export const graphicalCameraStorageKey = (projectId: number | null): string => `graphicalCamera.${projectId}`;
const GROWING_AREA_SEARCH_PREFIX = 'growingAreaSearch.';
const GROWING_AREA_DETAIL_ORIGIN_PREFIX = 'growingAreaDetailOrigin.';

function sessionKeys(prefix: string): string[] {
  const keys: string[] = [];
  for (let index = 0; index < sessionStorage.length; index += 1) {
    const key = sessionStorage.key(index);
    if (key?.startsWith(prefix)) keys.push(key);
  }
  return keys;
}

function rewriteSessionJson(key: string, update: (value: unknown) => unknown): void {
  const raw = sessionStorage.getItem(key);
  if (raw === null) return;
  sessionStorage.setItem(key, JSON.stringify(update(JSON.parse(raw))));
}

const withoutKeys = (record: unknown, id: number): unknown => {
  if (!record || typeof record !== 'object') return record;
  return Object.fromEntries(Object.entries(record).filter(([key]) => Number(key) !== id));
};

function forgetInGraphic(projectId: number | null, locationId: number): void {
  const selectedKey = graphicalLocationStorageKey(projectId);
  const storedLocation = readStoredViewState(selectedKey, value => (
    typeof value === 'number' || typeof value === 'string' ? Number(value) : undefined
  ));
  if (storedLocation === locationId) removeStoredViewState(selectedKey);
  if (Number(sessionStorage.getItem(selectedKey)) === locationId) sessionStorage.removeItem(selectedKey);

  updateStoredViewState(graphicalRotationStorageKey(projectId), value => (
    value && typeof value === 'object' ? withoutKeys(value, locationId) : value
  ));

  rewriteSessionJson(graphicalCameraStorageKey(projectId), value => {
    const camera = value as { viewports?: unknown; rotations?: unknown };
    return { ...camera, viewports: withoutKeys(camera.viewports, locationId), rotations: withoutKeys(camera.rotations, locationId) };
  });
}

function forgetInExpandedRows(locationId: number): void {
  const rowIds = new Set([`location-${locationId}`, `individual-location-${locationId}`]);
  const stripLocation = (value: unknown): unknown => (
    Array.isArray(value) ? value.filter(row => !rowIds.has(String(row))) : value
  );
  getStoredViewStateKeys(EXPANDED_STORAGE_PREFIX).forEach(key => updateStoredViewState(key, stripLocation));
  sessionKeys(EXPANDED_STORAGE_PREFIX).forEach(key => rewriteSessionJson(key, stripLocation));
}

function forgetInSearchFilters(projectId: number | null, locationId: number): void {
  rewriteSessionJson(`${GROWING_AREA_SEARCH_PREFIX}${projectId}`, value => {
    const state = value as { filters?: { locationIds?: unknown } };
    const ids = state.filters?.locationIds;
    if (!state.filters || !Array.isArray(ids)) return value;
    return { ...state, filters: { ...state.filters, locationIds: ids.filter(id => Number(id) !== locationId) } };
  });
}

function forgetInDetailOrigins(projectId: number | null, locationId: number): void {
  sessionKeys(`${GROWING_AREA_DETAIL_ORIGIN_PREFIX}${projectId}.`).forEach(key => rewriteSessionJson(key, value => {
    const workspace = value as { locationId?: number };
    if (workspace?.locationId !== locationId) return value;
    return Object.fromEntries(Object.entries(workspace).filter(([key]) => key !== 'locationId'));
  }));
}

/** Drops every persisted reference to a location that was removed, so no view restores it. */
export function forgetRemovedLocation(projectId: number | null, locationId: number): void {
  for (const forget of [forgetInGraphic, forgetInSearchFilters, forgetInDetailOrigins]) {
    try { forget(projectId, locationId); } catch { /* Storage may be disabled or hold foreign data. */ }
  }
  try { forgetInExpandedRows(locationId); } catch { /* Storage may be disabled or hold foreign data. */ }
}
