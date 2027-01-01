import axios from 'axios';
import type { BedLengthChange, AreaInUse, AreaRemovalGraphicLayout, AreaRemovalReceipt, GeometryPreviewRequired, GrowingAreaKind } from '../../../api/types';

/**
 * Lets the HTTP client hand a `geometry_preview_required` conflict to the
 * mounted dialog and wait for the user's decision (#1634). Every structure
 * write (List, detail pages, Graphic) reaches the same preview/confirm
 * workflow without its own handling.
 */
export type GeometryChangeResult = boolean | 'later_season' | { failure: unknown };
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

/**
 * Whether a save failed only because the measurement dialog was cancelled: the
 * write then rejects with the preview conflict, possibly wrapped as `cause`.
 * That is a choice, not a failed save.
 */
export function isGeometryChangeCancelled(error: unknown): boolean {
  return geometryPreviewRequest(error) !== null
    || (error instanceof Error && geometryPreviewRequest(error.cause) !== null);
}

let openChanges = 0;
const openChangeListeners = new Set<() => void>();
const notifyOpenChanges = () => openChangeListeners.forEach(listener => listener());

/** Lets a save status tell a write that waits for the user's decision from one in flight (#1993). */
export function subscribeGeometryChangeOpen(listener: () => void): () => void {
  openChangeListeners.add(listener);
  return () => { openChangeListeners.delete(listener); };
}

export function isGeometryChangeOpen(): boolean {
  return openChanges > 0;
}

/** Returns the outcome of the preview, including a change confirmed for a later season. */
export async function requestGeometryChange(request: GeometryPreviewRequired): Promise<GeometryChangeResult> {
  if (!activeHandler) return false;
  openChanges += 1;
  notifyOpenChanges();
  try {
    return await activeHandler(request);
  } finally {
    openChanges -= 1;
    notifyOpenChanges();
  }
}

export interface AreaRemovalRequest {
  kind: GrowingAreaKind;
  targets: ReadonlyArray<{ id: number; name: string }>;
  season?: number | null;
  graphicHistory?: boolean;
  onUndone?: () => void | Promise<void>;
  /** Refreshes the caller's data; a returned promise resolves once the new data is shown. */
  onReconcile?: () => void | Promise<void>;
  /** The current Graphic scene and shown positions, read for each check (#2128). */
  graphicLayout?: (signal: AbortSignal) => AreaRemovalGraphicLayout | undefined
    | Promise<AreaRemovalGraphicLayout | undefined>;
}

export type AreaRemovalHandler = (request: AreaRemovalRequest) => Promise<AreaRemovalReceipt | null>;

let removalHandler: AreaRemovalHandler | null = null;

export function registerAreaRemovalHandler(handler: AreaRemovalHandler): () => void {
  removalHandler = handler;
  return () => {
    if (removalHandler === handler) removalHandler = null;
  };
}

export async function requestAreaRemoval(request: AreaRemovalRequest): Promise<AreaRemovalReceipt | null> {
  return removalHandler ? removalHandler(request) : null;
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
 * Routes deletions of areas with protected records to the checked removal dialog.
 * Returns null when the error is unrelated, or whether the area was removed.
 */
export async function retireInsteadOfDelete(
  error: unknown, onUndone?: AreaRemovalRequest['onUndone'],
): Promise<boolean | null> {
  const request = areaInUseRequest(error);
  if (!request) return null;
  const receipt = await requestAreaRemoval({
    kind: request.kind, targets: [{ id: request.id, name: request.name }], season: request.season, onUndone,
  });
  return Boolean(receipt);
}

type BedLengthHandler = (beds: BedLengthChange, batchId: number) => void;

let bedLengthHandler: BedLengthHandler | null = null;

export function registerBedLengthHandler(handler: BedLengthHandler): () => void {
  bedLengthHandler = handler;
  return () => {
    if (bedLengthHandler === handler) bedLengthHandler = null;
  };
}

/** Reports the beds that the server changed in the same save as their parcel (#3358). */
export function reportBedLengths(beds: BedLengthChange, batchId: number): void {
  bedLengthHandler?.(beds, batchId);
}

/**
 * Fired on `window` after a geometry change or retirement was confirmed, with the batch to
 * undo it by (#1780). Graphic offers that batch to Ctrl/⌘+Z; other screens ignore it.
 */
export const GEOMETRY_CHANGE_COMMITTED_EVENT = 'ofp:geometry-change-committed';

export interface GeometryChangeCommitted {
  batchId: number;
  graphicScope?: { locationId: number; season: number | null };
  /** What to tell the user about the beds that changed with a parcel. */
  bedMessage?: string;
}

/** Returns whether Graphic shows `bedMessage` itself, with the Undo of its own history (#3364). */
export function announceGeometryChange(
  data: Record<string, unknown>, graphicSeason?: number | null, bedMessage?: string,
): boolean {
  const { batch_id: batchId, location_id: locationId } = data;
  if (typeof batchId !== 'number') return false;
  const graphicScope = typeof locationId === 'number' && graphicSeason !== undefined
    ? { locationId, season: graphicSeason } : undefined;
  return !window.dispatchEvent(new CustomEvent<GeometryChangeCommitted>(GEOMETRY_CHANGE_COMMITTED_EVENT, {
    detail: { batchId, graphicScope, bedMessage }, cancelable: Boolean(bedMessage),
  }));
}
