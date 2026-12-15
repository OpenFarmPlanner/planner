import { bedAPI, fieldAPI, layoutAPI, locationAPI } from '../api/api';
import type { AreaRemovalGraphicLayout } from '../api/types';
import { removalShownPositions } from './graphicalAreaDraft';
import { getGraphicalBedLayout, getSchematicLocationLayout, readParcelPackingSize } from './graphicalAreaGeometry';

interface ShownParcels {
  season: number | null;
  revision: string;
  layout?: AreaRemovalGraphicLayout;
}
const lastShownParcels = new Map<number, ShownParcels>();
const snapshotKey = (locationId: number) => `graphicRemovalParcels.${locationId}`;

function readShownParcels(locationId: number): ShownParcels | undefined {
  const inMemory = lastShownParcels.get(locationId);
  if (inMemory) return inMemory;
  try {
    const scene = JSON.parse(sessionStorage.getItem(snapshotKey(locationId)) ?? 'null') as ShownParcels | null;
    if (typeof scene?.revision !== 'string') return;
    if (scene.layout && (scene.layout.scene_revision !== scene.revision || !Array.isArray(scene.layout.inferred_positions))) return;
    return scene;
  } catch {
    return undefined;
  }
}

/** Keep the exact automatic parcel positions shown before switching to List in this tab. */
export function rememberGraphicParcels(locationId: number, scene: ShownParcels) {
  lastShownParcels.set(locationId, scene);
  try {
    sessionStorage.setItem(snapshotKey(locationId), JSON.stringify(scene));
  } catch { /* The in-memory snapshot still works when storage is disabled. */ }
}

/** Load a checked removal's Graphic positions even when its canvas is unmounted. */
export async function loadListRemovalGraphicLayout(
  { kind, targetId, locationId, fieldId, displayedSeason }: {
    kind: 'field' | 'bed';
    targetId: number;
    locationId?: number;
    fieldId?: number;
    displayedSeason?: number | null;
  },
  signal: AbortSignal,
): Promise<AreaRemovalGraphicLayout | undefined> {
  if (!locationId || (kind === 'bed' && !fieldId)) throw new Error('The removal has no visible parent.');

  const first = (await layoutAPI.listByLocation(locationId, signal)).data;
  if (!first.move_revision) throw new Error('The Graphic layout has no checked revision.');
  const shownParcels = readShownParcels(locationId);
  if (kind === 'field' && shownParcels?.revision === first.move_revision
    && shownParcels.season === (displayedSeason ?? null)) return shownParcels.layout;
  const [locations, fields, beds] = await Promise.all([
    locationAPI.listAll(displayedSeason, signal),
    fieldAPI.listAll(displayedSeason, signal),
    kind === 'bed' ? bedAPI.listAll(displayedSeason, signal) : undefined,
  ]);
  const location = locations.results.find(area => area.id === locationId);
  const localFields = fields.results.filter(area => area.location === locationId);
  const siblings = beds?.results.filter(area => area.field === fieldId) ?? [];
  if (!location || !(kind === 'bed' ? siblings : localFields).some(area => area.id === targetId)) {
    throw new Error('The removal target is no longer visible.');
  }
  const { data: current } = await layoutAPI.listByLocation(locationId, signal);
  if (current.move_revision !== first.move_revision) throw new Error('The Graphic layout changed while checking.');

  const saved = {
    fields: Object.fromEntries(current.field_layouts.map(layout => [layout.field, layout])),
    beds: Object.fromEntries(current.bed_layouts.map(layout => [layout.bed, layout])),
  };
  const packing = readParcelPackingSize();
  const scene = getSchematicLocationLayout(location, localFields, saved.fields, current.location_boundary ?? null,
    0, packing.width, packing.height, siblings, saved.beds);
  const parcels = kind === 'bed' ? localFields.filter(area => area.id === fieldId)
    .map(area => ({ layout: getGraphicalBedLayout(area, siblings, saved.beds, scene.rotation) })) : [];
  const shown = removalShownPositions(kind, [targetId], scene, parcels, saved);
  return shown ? { ...shown, scene_revision: current.move_revision } : undefined;
}
