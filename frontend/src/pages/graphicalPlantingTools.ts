import type { Crop, GraphicPlacementScene, PlantLayout, PlantingPlan, StemCoordinates } from '../api/types';
import {
  layoutExceedsBed, layoutIntersectsRect, layoutRect, layoutRowPattern, limitingRowClearance, preferredRowDirection,
  rowFootprint, rowLayoutMargins, type RowDirection,
} from '../planting-plans/plantLayouts';
import { METRIC_GRID, trimMetres, type MetreGrid } from '../utils/metreGrid';
import type { CropLayoutCreation } from './useCropLayoutEdit';
import type { GraphicPlacementContext, GraphicPlacementError } from './graphicalPlantPlacement';
import type { Position, Rect } from './graphicalLayoutUtils';
import {
  collectOccupiedPlantPositions, defaultEdgeMargins, individualCropSpacings, individualPositionLimit, type PlantingPeriod, type RegularPlantPreview,
} from './individualPlantGeneration';
import { matchesPlacementParent, type PlacementParent } from './individualPlantGeometry';
import {
  areaFromCorners, areaPlants, clampToBounds, createTargetFrame, insetRect, rowPoints, type PlantingTool, type TargetFrame,
} from './individualPlantTools';
import type { DraftArea, DraftStem, PlantingToolSettings, PointToAdd } from './useIndividualPlants';
import { schematicRowAngle, snapSchematicRow } from './schematicRowDirection';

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
  layoutScene?: GraphicPlacementScene;
  crops: readonly Crop[];
  plans: readonly PlantingPlan[];
  period: PlantingPeriod | null;
  settings: PlantingToolSettings;
  activeTool: PlantingTool | null;
  /** The drawing and storage steps of the project's units; centimetres by default. */
  grid?: MetreGrid;
}

/** How far from an edge a drawn point still counts as on it: half a centimetre. */
const EDGE_TOLERANCE = 0.005;

export type LayoutPlacementProblem = 'layoutOutside' | 'layoutChildArea';

export interface ToolSegment {
  tool: Exclude<PlantingTool, 'add'>;
  start: StemCoordinates;
  end: StemCoordinates;
  rect: Rect | null;
  points: StemCoordinates[];
  /** Only for area fills: why nothing or less than expected fits. */
  fill: RegularPlantPreview | null;
  layout?: PlantLayout;
  count?: number;
  /** Live placement problem while drawing a regular row or area (#2500). */
  problem?: LayoutPlacementProblem;
  /** Name of the excluded child area crossed by this preview, when known. */
  intersectedAreaName?: string;
}

export interface ToolArea extends DraftArea { keys: string[] }

/**
 * The area a new row or area drawn from `start` (world coordinates) joins (#2351). A new plan opened
 * on a location, without a narrower explicit target, takes the deepest measured bed or parcel at the
 * start, as Single does for each plant. It never falls back to a larger area: an unmeasured or
 * ambiguous start is an error. An explicit parcel or bed, a saved plan and a draft that already holds
 * plants keep their target, with its exclusions.
 */
export function resolveDrawingTarget(draft: Pick<ToolDraft, 'parent' | 'planId' | 'stems'>,
  context: Pick<GraphicPlacementContext, 'resolveWorld'>, start: Position,
): { parent: PlacementParent } | { error: GraphicPlacementError } {
  if (draft.parent.kind !== 'location' || draft.planId || draft.stems.length) return { parent: draft.parent };
  const resolution = context.resolveWorld(start);
  if ('frame' in resolution) return { parent: resolution.frame.parent };
  // A start outside the location is clamped into it, as before.
  return resolution.error === 'outsideLocation' ? { parent: draft.parent } : { error: resolution.error };
}

/**
 * The row and area tools of the Graphic planting editor (#2117), in the draft target's metres:
 * New regular plantings use crop layouts. Existing individual drafts retain their stem editing tools.
 */
export function createPlantingTools({
  draft, context, layoutScene, crops, plans, period, settings, activeTool, grid = METRIC_GRID,
}: PlantingToolInput) {
  const target = draft.parent;
  const frame: TargetFrame | null = createTargetFrame(point => context.projectToWorld(target, point));
  const geometry = context.generationGeometry(target);
  const crop = crops.find(item => item.id === draft.crop);
  const cropSpacing = individualCropSpacings(crop);
  const plantSpacing = settings.plantSpacing !== undefined ? settings.plantSpacing : cropSpacing.plantSpacing;
  const regularSpacing = cropSpacing.rowSpacing !== null && cropSpacing.rowSpacing === cropSpacing.plantSpacing;
  const rowSpacing = settings.rowSpacing !== undefined ? settings.rowSpacing
    : settings.plantSpacing !== undefined && regularSpacing ? plantSpacing : cropSpacing.rowSpacing;
  // Plants keep half their spacing, or their canopy, inside the target unless margins are entered (#2140).
  const marginsFor = (size: Rect | null, singleRow = false) => {
    const automatic = defaultEdgeMargins({ plantSpacing, rowSpacing: singleRow ? plantSpacing : rowSpacing },
      singleRow ? 'length' : settings.along, Number(draft.canopy), size, 10 ** grid.decimals);
    return {
      marginWidth: settings.marginWidth !== undefined ? settings.marginWidth : automatic.marginWidth,
      marginLength: settings.marginLength !== undefined ? settings.marginLength : automatic.marginLength,
    };
  };
  const { marginWidth, marginLength } = marginsFor(geometry?.bounds ?? null, activeTool === 'row' && !draft.planId);
  const countLimit = individualPositionLimit(draft.count);
  const regularLayout = !draft.planId;
  // A single row has no neighbours. Its transverse footprint still needs a metric width.
  const singleRowSpacing = plantSpacing ? { in_row_m: plantSpacing, row_m: plantSpacing } : null;
  const spacing = plantSpacing && rowSpacing ? { in_row_m: plantSpacing, row_m: rowSpacing } : null;
  const layoutOptions = {
    plant_diameter_m: Number(draft.canopy ?? 0),
    plant_limit: settings.limit ?? draft.count ?? undefined,
    margin_width_m: settings.marginWidth ?? undefined,
    margin_length_m: settings.marginLength ?? undefined,
  };
  const areaLayout = (rect: Rect): PlantLayout => {
    const x = trimMetres(rect.x);
    const y = trimMetres(rect.y);
    const width = trimMetres(rect.width);
    const height = trimMetres(rect.height);
    const along = settings.along === 'width' || width > height ? 'width' : 'length';
    return {
      kind: spacing ? 'rows' : 'area', x_m: x, y_m: y, width_m: width, length_m: height,
      procedural: true,
      ...layoutOptions,
      ...(spacing && { direction: along === 'width' ? 'across_width' : 'along_length' }),
    };
  };
  const rowLayout = (start: StemCoordinates, end: StemCoordinates, direction: RowDirection): PlantLayout | undefined => {
    const dx = end.x_m - start.x_m, dy = end.y_m - start.y_m;
    const length = grid.trimPoint(Math.hypot(dx, dy));
    if (!length || !singleRowSpacing) return undefined;
    const angle = schematicRowAngle(direction);
    const clearance = settings.marginWidth ?? Math.max(singleRowSpacing.row_m / 2, Number(draft.canopy ?? 0) / 2);
    const width = grid.ceil(Math.max(singleRowSpacing.row_m, 2 * clearance));
    const box = rowFootprint({ x: 0, y: 0, width, height: length }, angle).bounds;
    return {
      kind: 'rows', procedural: true, angle_deg: angle, direction: 'along_length',
      x_m: grid.trimPoint((start.x_m + end.x_m - box.width) / 2),
      y_m: grid.trimPoint((start.y_m + end.y_m - box.height) / 2),
      width_m: width, length_m: length,
      ...layoutOptions,
    };
  };

  /** Whether a row or area may start here: inside the target, never clamped into it from outside (#2351). */
  const startsInside = (world: { x: number; y: number }) => {
    if (!frame || !geometry) return false;
    const local = frame.toLocal(world);
    const { bounds } = geometry;
    const tolerance = EDGE_TOLERANCE;
    return local.x_m >= bounds.x - tolerance && local.y_m >= bounds.y - tolerance
      && local.x_m <= bounds.x + bounds.width + tolerance && local.y_m <= bounds.y + bounds.height + tolerance;
  };
  /** Whether a start point lies inside an excluded child area (parcel or bed) of this target (#2500). */
  const startsInExcluded = (world: { x: number; y: number }) => {
    if (!frame || !geometry || !geometry.excluded.length) return false;
    const local = frame.toLocal(world);
    const tolerance = 1e-6;
    return geometry.excluded.some(child =>
      local.x_m > child.x + tolerance && local.x_m < child.x + child.width - tolerance
      && local.y_m > child.y + tolerance && local.y_m < child.y + child.height - tolerance,
    );
  };
  /** Validates a drawn regular layout against target bounds and excluded child areas (#2500). */
  const layoutProblem = (layout: PlantLayout): { problem: LayoutPlacementProblem; intersectedAreaName?: string } | null => {
    const bounds = geometry?.bounds;
    const rect = layoutRect(layout);
    const angle = layout.angle_deg === undefined ? undefined : Number(layout.angle_deg);
    const box = rowFootprint(rect, angle).bounds;
    if (!bounds || box.x < bounds.x || box.y < bounds.y
      || layoutExceedsBed({ ...box, x: box.x - bounds.x, y: box.y - bounds.y }, bounds)) {
      return { problem: 'layoutOutside' };
    }
    const crossed = geometry.excluded.find(child => layoutIntersectsRect(rect, child, angle));
    if (crossed) return { problem: 'layoutChildArea', intersectedAreaName: crossed.name };
    return null;
  };
  // Drawn points snap to the precision of typed positions.
  const toLocal = (world: { x: number; y: number }) => {
    if (!frame || !geometry) return null;
    const local = frame.toLocal(world);
    const { bounds } = geometry;
    // The edge of an area measured in metres is not on the grid of feet; a corner drawn to it ends there.
    const corner = (value: number, low: number, size: number) => (
      grid.decimals === METRIC_GRID.decimals ? undefined
        : [low, low + size].find(edge => Math.abs(value - edge) <= EDGE_TOLERANCE)
    ) ?? grid.roundCorner(value);
    return { x_m: corner(local.x_m, bounds.x, bounds.width), y_m: corner(local.y_m, bounds.y, bounds.height) };
  };
  const toTarget = (world: { x: number; y: number }) => {
    const local = toLocal(world);
    return local && geometry ? clampToBounds(local, geometry.bounds) : null;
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
    plantSpacing, rowSpacing, along: settings.along, ...marginsFor(rect), limit: settings.limit ?? null,
  }, occupied(except), draft.stems.length - (except?.size ?? 0), geometry, countLimit, grid) : null;

  const inputProblem = (tool: 'row' | 'area') => {
    if (!plantSpacing || tool === 'area' && !rowSpacing) return 'spacing';
    if (settings.limit === null || (draft.count != null && (!Number.isInteger(draft.count) || draft.count <= 0
      || draft.count > 2147483647))) return 'count';
    if (settings.marginWidth === null || settings.marginLength === null) return 'margin';
    return null;
  };

  const segment = (tool: Exclude<PlantingTool, 'add'>, startWorld: { x: number; y: number },
    endWorld: { x: number; y: number }): ToolSegment | null => {
    const start = toTarget(startWorld);
    // Regular layouts keep the unclamped pointer so crossing outside target bounds is flagged live (#2500).
    const pointer = regularLayout ? toLocal(endWorld) : toTarget(endWorld);
    if (!start || !pointer || inputProblem(tool)) return null;
    const row = tool === 'row' ? snapSchematicRow(start, pointer,
      preferredRowDirection(geometry?.bounds.height ?? null, geometry?.bounds.width ?? null)) : null;
    const end = row?.end ?? pointer;
    if (regularLayout) {
      const rect = areaFromCorners(start, end, grid.trimPoint);
      const layout = row ? rowLayout(start, end, row.direction) : rect ? areaLayout(rect) : undefined;
      const issue = layout ? layoutProblem(layout) : null;
      const patternSpacing = row ? singleRowSpacing : spacing;
      const pattern = !issue && layout && patternSpacing ? layoutRowPattern(layout, patternSpacing) : null;
      return {
        tool, start, end, rect: tool === 'area' ? rect : null, layout, points: [], fill: null,
        count: pattern?.plantCount ?? 0,
        ...(issue && { problem: issue.problem, intersectedAreaName: issue.intersectedAreaName }),
      };
    }
    if (tool === 'row') {
      // A row keeps the same clearance from the target's edges as a fill.
      const inner = geometry && insetRect(geometry.bounds, marginWidth ?? 0, marginLength ?? 0);
      const points = inner ? rowPoints(clampToBounds(start, inner), clampToBounds(end, inner), plantSpacing, grid) : [];
      return { tool, start, end, rect: null, points, fill: null };
    }
    const rect = areaFromCorners(start, end, grid.trimPoint);
    const fill = rect ? fillArea(rect) : null;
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

  const layoutCreation = (layout: PlantLayout, name: string): CropLayoutCreation | null => {
    if (!regularLayout || draft.stems.length || !geometry || !crop || draft.crop === null || !draft.cultivation) return null;
    return {
      input: {
        crop: draft.crop, planting_date: draft.date, cultivation_type: draft.cultivation, notes: '',
        bed: target.kind === 'bed' ? target.id : null, placement_mode: 'area',
        ...(target.kind === 'field' && { parcel: target.id }),
        ...(target.kind === 'location' && { site: target.id }),
        ...(target.kind !== 'bed' && { graphic_scene: layoutScene }),
      },
      layout, name, bed: { widthM: geometry.bounds.width, lengthM: geometry.bounds.height },
      spacing: layout.angle_deg !== undefined ? singleRowSpacing : spacing,
      recommendedSpacing: { in_row_m: cropSpacing.plantSpacing, row_m: cropSpacing.rowSpacing },
      suggestDirection: layout.kind === 'rows' && layout.angle_deg === undefined && settings.along === 'length',
    };
  };

  return {
    /** The area these tools draw into. */
    target, startsInside, startsInExcluded, layoutProblem,
    frame, geometry, plantSpacing, rowSpacing, marginWidth, marginLength, regularLayout, segment, resolve, areas,
    fillArea, areaLayout, layoutCreation,
    rowClearance: (rect: Rect) => singleRowSpacing ? limitingRowClearance(rect,
      rowLayoutMargins(rect, 'along_length', singleRowSpacing, {
        marginWidthM: settings.marginWidth, marginLengthM: settings.marginLength, plantDiameterM: layoutOptions.plant_diameter_m,
      })) : undefined,
    limitingClearance: (rect: Rect) => {
      const { marginWidth, marginLength } = marginsFor(rect);
      return marginWidth === null || marginLength === null ? undefined : limitingRowClearance(rect, { marginWidth, marginLength });
    },
    inputProblem,
    /** The whole usable space of the target, as an area. */
    targetRect: geometry?.bounds ?? null,
  };
}

export type PlantingTools = ReturnType<typeof createPlantingTools>;
