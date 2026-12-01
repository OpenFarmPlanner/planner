import axios from 'axios';
import type { AreaInUse, GeometryPreviewRequired } from '../../../api/types';

/**
 * Lets the HTTP client hand a `geometry_preview_required` conflict to the
 * mounted dialog and wait for the user's decision (#1634). Every structure
 * write (List, detail pages, Graphic) reaches the same preview/confirm
 * workflow without its own handling.
 */
export type GeometryChangeResult = boolean | 'later_season';
export type GeometryChangeHandler = (request: GeometryPreviewRequired) => Promise<GeometryChangeResult>;

let activeHandler: GeometryChangeHandler | null = null;

export function registerGeometryChangeHandler(handler: GeometryChangeHandler): () => void {
  activeHandler = handler;
  return () => {
    if (activeHandler === handler) activeHandler = null;
  };
}

export function geometryPreviewRequest(error: unknown): GeometryPreviewRequired | null {
  if (!axios.isAxiosError(error) || error.response?.status !== 409) return null;
  const data: unknown = error.response.data;
  if (!data || typeof data !== 'object' || (data as { code?: unknown }).code !== 'geometry_preview_required') {
    return null;
  }
  return data as GeometryPreviewRequired;
}

/** Returns the outcome of the preview, including a change confirmed for a later season. */
export async function requestGeometryChange(request: GeometryPreviewRequired): Promise<GeometryChangeResult> {
  return activeHandler ? activeHandler(request) : false;
}

/** Offers retirement for a used area whose deletion was refused (#1634). */
export type AreaRetirementHandler = (request: AreaInUse) => Promise<boolean>;

let retirementHandler: AreaRetirementHandler | null = null;

export function registerAreaRetirementHandler(handler: AreaRetirementHandler): () => void {
  retirementHandler = handler;
  return () => {
    if (retirementHandler === handler) retirementHandler = null;
  };
}

export function areaInUseRequest(error: unknown): AreaInUse | null {
  if (!axios.isAxiosError(error) || error.response?.status !== 409) return null;
  const data: unknown = error.response.data;
  if (!data || typeof data !== 'object' || (data as { code?: unknown }).code !== 'area_in_use') {
    return null;
  }
  return data as AreaInUse;
}

/**
 * For a refused deletion of a used area, offers retirement instead.
 * Returns null for any other error, otherwise whether the area was retired.
 */
export async function retireInsteadOfDelete(error: unknown): Promise<boolean | null> {
  const request = areaInUseRequest(error);
  if (!request) return null;
  return retirementHandler ? retirementHandler(request) : false;
}

/**
 * Fired on `window` after a geometry change or retirement was confirmed, with the batch to
 * undo it by (#1780). Graphic offers that batch to Ctrl/⌘+Z; other screens ignore it.
 */
export const GEOMETRY_CHANGE_COMMITTED_EVENT = 'ofp:geometry-change-committed';

export function announceGeometryChange(data: unknown): void {
  const batchId = (data as { batch_id?: unknown } | null)?.batch_id;
  if (typeof batchId !== 'number') return;
  window.dispatchEvent(new CustomEvent<{ batchId: number }>(GEOMETRY_CHANGE_COMMITTED_EVENT, { detail: { batchId } }));
}
