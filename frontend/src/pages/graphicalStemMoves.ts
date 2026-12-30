import type { GraphicPlantingOperation, GraphicStemPoint, IndividualMoveReassignment } from '../api/types';
import type { DraftStem, PointToAdd } from './useIndividualPlants';
import { METRIC_GRID, type MetreGrid } from '../utils/metreGrid';
import type { GraphicPlacementContext, GraphicPlacementError } from './graphicalPlantPlacement';
import { matchesPlacementParent, roundStemInside, type PlacementParent } from './individualPlantGeometry';
import { FIELD_WORLD_PX_PER_METER, type Point } from './graphicalFieldsGeometry';
import type { GraphicalRotation } from './graphicalLayoutUtils';
import { storedDelta } from './useGraphicalMoveSelection';
import { groupPlantsByPlan, type GraphicalIndividualPlant } from './graphicalIndividualPlants';

export type StemMoveProposal = { error: GraphicPlacementError | 'geometryChanged' }
  | { changes: Map<string, PointToAdd>; dx_m: number; dy_m: number; operations?: GraphicPlantingOperation[] };

/** Resolve every point from the same world delta before any selected stem moves. */
export function proposeStemMove(stems: readonly DraftStem[], keys: readonly string[], parent: PlacementParent,
  context: GraphicPlacementContext, delta: Point, rotation: GraphicalRotation,
  grid: MetreGrid = METRIC_GRID): StemMoveProposal {
  const selected = new Set(keys);
  const changes = new Map<string, PointToAdd>();
  const moving = stems.filter(stem => selected.has(stem.key));
  if (!moving.length || moving.length !== selected.size) return { error: 'geometryUnknown' };
  for (const stem of moving) {
    const start = context.projectToWorld(stem.graphic?.parent ?? parent, stem);
    if (!start) return { error: 'geometryUnknown' };
    const resolution = context.resolveWorld({ x: start.x + delta.x, y: start.y + delta.y });
    if ('error' in resolution) return resolution;
    if (stem.id && matchesPlacementParent(parent, resolution.frame.parent)) {
      const { across, width, height } = resolution.frame;
      const dimensions = across ? { width: height, height: width } : { width, height };
      changes.set(stem.key, { ...roundStemInside(resolution.local, dimensions, grid), graphic: undefined });
    } else {
      const graphic: GraphicStemPoint | undefined = 'point' in resolution ? resolution.point : undefined;
      changes.set(stem.key, { ...resolution.local, graphic });
    }
  }
  if (moving.some(stem => !stem.id || stem.graphic || changes.get(stem.key)?.graphic)) {
    return { changes, dx_m: 0, dy_m: 0 };
  }
  const anchor = moving[0];
  const target = changes.get(anchor.key)!;
  // Quantize the displacement once so the preview and request retain every relative offset.
  const dx = grid.roundPoint(target.x_m - anchor.x_m);
  const dy = grid.roundPoint(target.y_m - anchor.y_m);
  for (const stem of moving) {
    const position = { x_m: grid.trim(stem.x_m + dx), y_m: grid.trim(stem.y_m + dy) };
    const resolved = context.resolveLocal(parent, position);
    if ('error' in resolved) return resolved;
    if (!matchesPlacementParent(parent, resolved.frame.parent)) return { error: 'geometryChanged' };
    changes.set(stem.key, { ...position, graphic: undefined });
  }
  if (!context.scene) return { changes, dx_m: dx, dy_m: dy };
  const from = context.projectToWorld(parent, anchor)!;
  const to = context.projectToWorld(parent, target)!;
  const stored = storedDelta((to.x - from.x) / FIELD_WORLD_PX_PER_METER,
    (to.y - from.y) / FIELD_WORLD_PX_PER_METER, rotation);
  return { changes, dx_m: grid.trim(stored.dx), dy_m: grid.trim(stored.dy) };
}

/** Include the source-parent points of a selection that straddles a boundary. */
export function reparentPoints(changes: ReadonlyMap<string, PointToAdd>, parent: PlacementParent,
  context: GraphicPlacementContext) {
  if (![...changes.values()].some(point => point.graphic)) return undefined;
  return [...changes].flatMap(([id, value]) => {
    const resolved = value.graphic ? { point: value.graphic } : context.resolveLocal(parent, value);
    return 'point' in resolved && resolved.point ? [{ ...resolved.point, id }] : [];
  });
}

export function proposeStemGroupMove(plants: readonly GraphicalIndividualPlant[],
  contextFor: (parent: PlacementParent) => GraphicPlacementContext | null,
  delta: Point, rotation: GraphicalRotation, grid: MetreGrid = METRIC_GRID): { error: GraphicPlacementError | 'geometryChanged' }
  | { changes: Map<string, PointToAdd>; operations: GraphicPlantingOperation[] } {
  const changes = new Map<string, PointToAdd>();
  const operations: GraphicPlantingOperation[] = [];
  for (const { plan, plants: members } of groupPlantsByPlan(plants)) {
    if (plan.id === undefined || !plan.updated_at) return { error: 'geometryChanged' };
    const parent = members[0].parent;
    const context = contextFor(parent);
    if (!context) return { error: 'geometryUnknown' };
    const stems = members.map(plant => plant.stemId);
    const positions = (plan.individual_positions ?? []).map(stem => ({ ...stem, key: stem.id }));
    const proposal = proposeStemMove(positions, stems, parent, context, delta, rotation, grid);
    if ('error' in proposal) return proposal;
    const placement_updated_at = plan.updated_at;
    const points = reparentPoints(proposal.changes, parent, context);
    if (points) {
      if (!context.scene || points.length !== stems.length) return { error: 'geometryChanged' };
      operations.push({ type: 'stem_move', plan: plan.id,
        data: { placement_updated_at, points, scene: context.scene, consolidate: true, ...grid.request },
      });
    } else if (proposal.dx_m || proposal.dy_m) {
      operations.push({ type: 'stem_translation', plan: plan.id, data: {
        placement_updated_at, stems, dx_m: proposal.dx_m, dy_m: proposal.dy_m, scene: context.scene, ...grid.request,
      } });
    }
    for (const [id, point] of proposal.changes) changes.set(id, point);
  }
  return { changes, operations };
}

/** Sentences of the notice after a saved-plant move split or merged plans or divided harvests (#2126). */
export function reassignmentNoticeKeys({ split, merged, harvest_shares }: IndividualMoveReassignment): string[] {
  return [
    ...(split ? ['split'] : []), ...(merged ? ['merged'] : []), ...(harvest_shares ? ['harvestShares'] : []),
  ].map(key => `fields:individualPlants.moveNotice.${key}`);
}
