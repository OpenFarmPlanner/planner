import type { StemCoordinates } from '../api/types';
import { rowFootprint, type LayoutRect, type RowDirection } from '../planting-plans/plantLayouts';
import { METRIC_GRID, type MetreGrid } from '../utils/metreGrid';

/** Graphic uses the target's local metres. Map bearings do not use this policy. */
export function snapSchematicRow(start: StemCoordinates, end: StemCoordinates, preferred: RowDirection) {
  const across = Math.abs(end.x_m - start.x_m);
  const along = Math.abs(end.y_m - start.y_m);
  const direction = Math.abs(across - along) < 1e-8 ? preferred
    : across > along ? 'across_width' : 'along_length';
  return {
    direction,
    end: direction === 'across_width' ? { x_m: end.x_m, y_m: start.y_m }
      : { x_m: start.x_m, y_m: end.y_m },
  };
}

export const schematicRowAngle = (direction: RowDirection): number => direction === 'across_width' ? 90 : 0;

export function schematicDirectionOfAngle(angle: number): RowDirection | null {
  const localAngle = Math.abs(angle % 180);
  if (localAngle === 0) return 'along_length';
  return localAngle === 90 ? 'across_width' : null;
}

/** Rotate around the current centre, staying within the target if the strip fits. */
export function turnSchematicRow(rect: LayoutRect, fromAngle: number, toAngle: number,
  target: { widthM: number; lengthM: number }, grid: MetreGrid = METRIC_GRID) {
  const before = rowFootprint(rect, fromAngle).bounds;
  const after = rowFootprint(rect, toAngle).bounds;
  const position = (start: number, previousSpan: number, nextSpan: number, targetSpan: number) => {
    const centered = grid.trimPoint(start + (previousSpan - nextSpan) / 2);
    const limit = grid.floor(targetSpan - nextSpan);
    return Math.max(0, Math.min(limit, centered));
  };
  return {
    xM: position(rect.x, before.width, after.width, target.widthM),
    yM: position(rect.y, before.height, after.height, target.lengthM),
  };
}
