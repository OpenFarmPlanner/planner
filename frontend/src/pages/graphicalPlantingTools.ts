import type { Bed, Crop, PlantingPlan, StemCoordinates } from '../api/types';
import type { CropLayoutCreation } from './useCropLayoutEdit';
import type { GraphicPlacementContext, GraphicPlacementError } from './graphicalPlantPlacement';
import type { Rect } from './graphicalLayoutUtils';
import {
  collectOccupiedPlantPositions, defaultEdgeMargins, individualCropSpacings, individualPositionLimit, type PlantingPeriod, type RegularPlantPreview,
} from './individualPlantGeneration';
import { matchesPlacementParent, roundMeters, type PlacementParent } from './individualPlantGeometry';
import {
  areaFromCorners, areaPlants, clampToBounds, createTargetFrame, insetRect, rowPoints, type PlantingTool, type TargetFrame,
} from './individualPlantTools';
import { individualCropDefaults } from './plantingPlansUtils';
import type { DraftArea, DraftStem, PlantingToolSettings, PointToAdd } from './useIndividualPlants';

interface ToolDraft {
  parent: PlacementParent;
  planId?: number;
  crop: number | null;
  date: string;
  cultivation: PlantingPlan['cultivation_type'] | '';
  count?: number | null;
  /** Plant diameter in metres, as entered in the editor. */
  canopy?: number | string | null;
  stems: DraftStem[];
}

export interface PlantingToolInput {
  draft: ToolDraft;
  context: GraphicPlacementContext;
  crops: readonly Crop[];
  plans: readonly PlantingPlan[];
  period: PlantingPeriod | null;
  settings: PlantingToolSettings;
  beds: ReadonlyMap<number | undefined, Bed>;
}

export interface ToolSegment {
  tool: Exclude<PlantingTool, 'add'>;
  start: StemCoordinates;
  end: StemCoordinates;
  rect: Rect | null;
  points: StemCoordinates[];
  /** Only for area fills: why nothing or less than expected fits. */
  fill: RegularPlantPreview | null;
}

export interface ToolArea extends DraftArea { keys: string[] }

/**
 * The row and area tools of the Graphic planting editor (#2117), in the draft target's metres:
 * previews, resolved stems for the draft, the drawn areas and the hand-off of a vegetable area in
 * a measured bed to its bed-bound crop layout.
 */
export function createPlantingTools({ draft, context, crops, plans, period, settings, beds }: PlantingToolInput) {
  const target = draft.parent;
  const frame: TargetFrame | null = createTargetFrame(point => context.projectToWorld(target, point));
  const geometry = context.generationGeometry(target);
  const crop = crops.find(item => item.id === draft.crop);
  const cropSpacing = individualCropSpacings(crop);
  const plantSpacing = settings.plantSpacing !== undefined ? settings.plantSpacing : cropSpacing.plantSpacing;
  const rowSpacing = settings.rowSpacing !== undefined ? settings.rowSpacing : cropSpacing.rowSpacing;
  // Plants keep half their spacing, or their canopy, inside the target unless margins are entered (#2140).
  const marginsFor = (size: Rect | null) => {
    const automatic = defaultEdgeMargins({ plantSpacing, rowSpacing }, settings.along, Number(draft.canopy), size);
    return {
      marginWidth: settings.marginWidth !== undefined ? settings.marginWidth : automatic.marginWidth,
      marginLength: settings.marginLength !== undefined ? settings.marginLength : automatic.marginLength,
    };
  };
  const { marginWidth, marginLength } = marginsFor(geometry?.bounds ?? null);
  const countLimit = individualPositionLimit(draft.count);
  const bed = target.kind === 'bed' ? beds.get(target.id) : undefined;
  const bedSize = bed && !bed.geometry?.reference && Number(bed.width_m) > 0 && Number(bed.length_m) > 0
    ? { widthM: Number(bed.width_m), lengthM: Number(bed.length_m) } : null;
  // An area of vegetables in a measured bed stays one editable crop layout instead of a record
  // per plant. Crops with a diameter (trees, shrubs) are true individuals; Single and Row always are.
  const trueIndividual = Number(crop && draft.crop !== null && individualCropDefaults(draft.crop, crops).canopy) > 0;
  const bedLayout = Boolean(bedSize && crop && !draft.planId && !trueIndividual);

  // Drawn points snap to centimetres, the precision of typed positions, and stay inside the target.
  const toTarget = (world: { x: number; y: number }) => {
    if (!frame || !geometry) return null;
    const local = frame.toLocal(world);
    return clampToBounds({ x_m: roundMeters(local.x_m), y_m: roundMeters(local.y_m) }, geometry.bounds);
  };
  const occupied = (except: ReadonlySet<string> = new Set()) => [
    ...draft.stems.flatMap(stem => {
      if (except.has(stem.key)) return [];
      const parent = stem.graphic?.parent ?? target;
      const projected = matchesPlacementParent(parent, target) ? stem
        : context.projectBetweenParents(parent, target, stem);
      return projected ? [projected] : [];
    }),
    ...collectOccupiedPlantPositions({
      parent: target, plans, planId: draft.planId, projectBetweenParents: context.projectBetweenParents, period,
    }),
  ];
  const fillArea = (rect: Rect, except?: ReadonlySet<string>) => geometry ? areaPlants(rect, {
    plantSpacing, rowSpacing, along: settings.along, ...marginsFor(rect), limit: settings.limit,
  }, occupied(except), draft.stems.length - (except?.size ?? 0), geometry, countLimit) : null;

  const segment = (tool: Exclude<PlantingTool, 'add'>, startWorld: { x: number; y: number },
    endWorld: { x: number; y: number }): ToolSegment | null => {
    const start = toTarget(startWorld);
    const end = toTarget(endWorld);
    if (!start || !end) return null;
    if (tool === 'row') {
      // A row keeps the same clearance from the target's edges as a fill.
      const inner = geometry && insetRect(geometry.bounds, marginWidth ?? 0, marginLength ?? 0);
      const points = inner ? rowPoints(clampToBounds(start, inner), clampToBounds(end, inner), plantSpacing) : [];
      return { tool, start, end, rect: null, points, fill: null };
    }
    const rect = areaFromCorners(start, end);
    const fill = rect && !bedLayout ? fillArea(rect) : null;
    return { tool, start, end, rect, points: fill?.positions ?? [], fill };
  };

  /** The draft stems for target points: each joins its deepest measured parent (#1669). */
  const resolve = (points: readonly StemCoordinates[], area?: DraftArea): PointToAdd[] | { error: GraphicPlacementError } => {
    const stems: PointToAdd[] = [];
    for (const point of points) {
      const resolution = context.resolveLocal(target, point);
      if (!('local' in resolution)) return { error: resolution.error };
      stems.push({ ...resolution.local, graphic: resolution.point, ...(area && { area }) });
    }
    return stems;
  };

  const areas: ToolArea[] = [];
  for (const stem of draft.stems) {
    if (!stem.area) continue;
    const known = areas.find(item => item.id === stem.area!.id);
    if (known) known.keys.push(stem.key);
    else areas.push({ ...stem.area, keys: [stem.key] });
  }

  /** The bed-bound crop layout a vegetable area becomes; the crop layout editor takes over. */
  const bedLayoutCreation = (rect: Rect, name: string): CropLayoutCreation | null => {
    if (!bedLayout || !bedSize || !crop || draft.crop === null || !draft.cultivation || target.kind !== 'bed') return null;
    const spacing = plantSpacing && rowSpacing ? { in_row_m: plantSpacing, row_m: rowSpacing } : null;
    const recommended = cropSpacing.plantSpacing && cropSpacing.rowSpacing
      ? { in_row_m: cropSpacing.plantSpacing, row_m: cropSpacing.rowSpacing } : null;
    return {
      input: {
        crop: draft.crop, bed: target.id, planting_date: draft.date, cultivation_type: draft.cultivation, notes: '',
      },
      layout: {
        kind: spacing ? 'rows' : 'area', x_m: rect.x, y_m: rect.y, width_m: rect.width, length_m: rect.height,
        ...(spacing && { direction: settings.along === 'width' ? 'across_width' : 'along_length' }),
      },
      name, bed: bedSize, spacing, recommendedSpacing: recommended,
      // Until a direction is chosen, rows follow the longer side of the layout, as before (#1582).
      suggestDirection: Boolean(spacing) && settings.along === 'length',
    };
  };

  return {
    frame, geometry, plantSpacing, rowSpacing, marginWidth, marginLength, bedLayout, segment, resolve, areas, fillArea, bedLayoutCreation,
    /** The whole usable space of the target, as an area. */
    targetRect: geometry?.bounds ?? null,
  };
}

export type PlantingTools = ReturnType<typeof createPlantingTools>;
