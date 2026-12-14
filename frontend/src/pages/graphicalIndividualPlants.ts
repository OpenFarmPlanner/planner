import type { PlantingPlan, Season } from '../api/types';
import { cultivationPlan, projectBedCultivation, type BedCultivationEntry, type CropReference } from './graphicalCultivation';
import { planPlacementParent, stemToCanvas, type PlacementDimensions, type PlacementParent } from './individualPlantGeometry';
import type { GraphicalRotation, Rect, RectSize } from './graphicalLayoutUtils';
import {
  PLANT_LABEL_FONT, PLANT_LABEL_PADDING_X, plantLabelHeight, plantLabelMaxWidth, type GraphicalLabelFont,
} from './graphicalLabelFonts';
import { graphicalObjectKey } from './useGraphicalObjectInteraction';
import { projectViewportRect, type ViewportState } from './graphicalViewport';

type SavedPlan = PlantingPlan & { id: number };

export interface IndividualPlanProjection {
  plan: SavedPlan;
  parent: PlacementParent;
  crop: BedCultivationEntry;
  cropProjected: boolean;
}

export function projectIndividualPlants(
  plans: readonly PlantingPlan[], reference: CropReference | undefined,
  season: Pick<Season, 'start_date' | 'end_date'> | undefined, focusedPlan: number | null,
  taskPlans?: ReadonlyMap<number, unknown>,
) {
  const byParent = new Map<string, IndividualPlanProjection[]>();
  for (const source of plans) {
    const parent = planPlacementParent(source);
    if (source.id === undefined || !parent) continue;
    const plan = { ...source, id: source.id };
    const cultivation = cultivationPlan(plan);
    const crop = reference && season ? projectBedCultivation([cultivation], reference, season)[0] : undefined;
    // Task targets and an active editing draft keep their marker even when the
    // crop window excludes the plan. They receive no crop phase or date label.
    if (reference && season && !crop && plan.id !== focusedPlan && !taskPlans?.has(plan.id)) continue;
    const item = { plan, parent, cropProjected: Boolean(crop),
      crop: crop ?? { plan: cultivation, phase: null, recordedHarvest: false } };
    const key = graphicalObjectKey(parent.kind, parent.id);
    const existing = byParent.get(key);
    if (existing) existing.push(item);
    else byParent.set(key, [item]);
  }
  return byParent;
}

export const individualPlantObjectKey = (stemId: string) => `plant:${stemId}`;

export interface GraphicalIndividualPlant extends IndividualPlanProjection {
  type: 'plant';
  key: string;
  stemId: string;
  index: number;
  count: number;
  id: number;
  name: string;
  /** The crop without its variety, the label's fallback when the full name has no room (#2347). */
  shortName: string;
  phase: string | null;
  rect: Rect;
}

export function placeIndividualPlantObjects(
  projection: IndividualPlanProjection, dimensions: PlacementDimensions, surface: Rect, rotation: GraphicalRotation,
  name: string, phase: string | null, shortName = name,
): GraphicalIndividualPlant[] {
  const positions = projection.plan.individual_positions ?? [];
  return positions.flatMap((stem, index) => {
    const point = stemToCanvas(stem, dimensions, surface, rotation);
    if (!point) return [];
    return [{ ...projection, id: projection.plan.id, key: individualPlantObjectKey(stem.id), stemId: stem.id,
      type: 'plant', name, shortName, phase, index: index + 1, count: positions.length, rect: { ...point, width: 0, height: 0 } }];
  });
}

interface PlantLabel {
  x: number;
  y: number;
  width: number;
  height: number;
  /** The complete name the label shows. */
  text: string;
}

export interface IndividualPlantLabelOptions {
  /** Effective font matching both `measure` and the rendered `<Text>` (#2562). */
  font?: GraphicalLabelFont;
  /** Selected stems get earlier placement priority without allowing overlap (#2562). */
  selectedStemIds?: ReadonlySet<string>;
  /** Screen-pixel dimensions of task markers centered on specific stems (#2562). */
  markerBounds?: ReadonlyMap<string, RectSize>;
}

const overlaps = (a: Rect, b: Rect) => a.x < b.x + b.width && b.x < a.x + a.width
  && a.y < b.y + b.height && b.y < a.y + a.height;

export function getIndividualPlantLabels(
  plants: readonly GraphicalIndividualPlant[], beds: readonly Rect[], viewport: ViewportState,
  size: { width: number; height: number }, measure: (text: string) => number,
  options?: IndividualPlantLabelOptions,
) {
  const labels = new Map<string, PlantLabel>();
  const font = options?.font ?? PLANT_LABEL_FONT;
  const maxWidth = plantLabelMaxWidth(font);
  const height = plantLabelHeight(font);
  const markerBounds = options?.markerBounds;
  const selectedStemIds = options?.selectedStemIds;
  const inset = 8;
  const right = size.width - (size.width < 650 ? 58 : 116);
  const cellSize = 24;
  const markerRadius = 8;
  const markers = new Map<string, Rect[]>();
  const points = plants.map(plant => ({ plant, point: projectViewportRect(plant.rect, viewport) }));
  let maxMarkerHalfW = markerRadius;
  let maxMarkerHalfH = markerRadius;
  for (const { plant, point } of points) {
    const marker = markerBounds?.get(plant.stemId);
    const halfW = Math.max(markerRadius, Math.ceil((marker?.width ?? 0) / 2));
    const halfH = Math.max(markerRadius, Math.ceil((marker?.height ?? 0) / 2));
    if (halfW > maxMarkerHalfW) maxMarkerHalfW = halfW;
    if (halfH > maxMarkerHalfH) maxMarkerHalfH = halfH;
    const key = `${Math.floor(point.x / cellSize)}:${Math.floor(point.y / cellSize)}`;
    const bounds = { x: point.x - halfW, y: point.y - halfH, width: 2 * halfW, height: 2 * halfH };
    const cell = markers.get(key);
    if (cell) cell.push(bounds);
    else markers.set(key, [bounds]);
  }
  const occupied = beds.map(rect => {
    const screen = projectViewportRect(rect, viewport);
    return { ...screen, height: Math.min(screen.height, screen.width < 64 ? screen.height : 45) };
  });
  const coversMarker = (rect: Rect) => {
    const { x, y, width, height: rectHeight } = rect;
    const firstX = Math.floor((x - maxMarkerHalfW) / cellSize);
    const lastX = Math.floor((x + width + maxMarkerHalfW) / cellSize);
    const firstY = Math.floor((y - maxMarkerHalfH) / cellSize);
    const lastY = Math.floor((y + rectHeight + maxMarkerHalfH) / cellSize);
    for (let column = firstX; column <= lastX; column += 1) {
      for (let row = firstY; row <= lastY; row += 1) {
        if (markers.get(`${column}:${row}`)?.some(marker => overlaps(marker, rect))) return true;
      }
    }
    return false;
  };
  // The full name, else the crop alone; a name that cannot be shown whole gets no label (#2347).
  const measuredPlans = new Map<number, { text: string; width: number }[]>();
  const textsOf = (plant: GraphicalIndividualPlant) => {
    const remembered = measuredPlans.get(plant.id);
    if (remembered) return remembered;
    const texts = [...new Set([plant.name, plant.shortName])].filter(text => text.trim())
      .map(text => ({ text, width: Math.ceil(measure(text)) + 2 * PLANT_LABEL_PADDING_X }))
      .filter(({ width }) => width <= maxWidth);
    measuredPlans.set(plant.id, texts);
    return texts;
  };
  const place = (point: Rect, width: number, ownMarker?: RectSize) => {
    const top = point.y - height / 2;
    const offset = Math.max(18, Math.ceil((ownMarker?.width ?? 0) / 2) + 6);
    for (const x of [point.x + offset, point.x - offset - width]) {
      const rect = { x, y: top, width, height };
      if (x < inset || x + width > right || top < inset || top + height > size.height - inset) continue;
      if (occupied.some(area => overlaps(area, rect)) || coversMarker(rect)) continue;
      return rect;
    }
    return null;
  };
  const ordered = selectedStemIds?.size
    ? [...points.filter(({ plant }) => selectedStemIds.has(plant.stemId)),
      ...points.filter(({ plant }) => !selectedStemIds.has(plant.stemId))]
    : points;
  for (const { plant, point } of ordered) {
    if (labels.size >= 36) break;
    if (point.x < inset || point.x >= right || point.y < inset || point.y >= size.height - inset) continue;
    const ownMarker = markerBounds?.get(plant.stemId);
    for (const { text, width } of textsOf(plant)) {
      const rect = place(point, width, ownMarker);
      if (!rect) continue;
      labels.set(plant.stemId, { ...rect, x: rect.x - point.x, y: rect.y - point.y, text });
      occupied.push({ ...rect, x: rect.x - 2, y: rect.y - 2, width: width + 4, height: height + 4 });
      break;
    }
  }
  return labels;
}

export interface IndividualPlantGroup {
  plan: GraphicalIndividualPlant['plan'];
  name: string;
  plants: GraphicalIndividualPlant[];
}

/** Groups the selected plants by their planting plan, in selection order. */
export function groupPlantsByPlan(plants: readonly GraphicalIndividualPlant[]): IndividualPlantGroup[] {
  const groups = new Map<number, IndividualPlantGroup>();
  for (const plant of plants) {
    const group = groups.get(plant.id);
    if (group) group.plants.push(plant);
    else groups.set(plant.id, { plan: plant.plan, name: plant.name, plants: [plant] });
  }
  return [...groups.values()];
}
