import type { PlantingPlan } from '../api/types';
import type { LayoutRect, RowDirection } from '../planting-plans/plantLayouts';
import type { MoveSelection, MoveSelectionItem } from './useGraphicalMoveSelection';

export interface CropLayoutDraft {
  planId: number;
  rect: LayoutRect | null;
  layout?: PlantingPlan['layout'];
  direction?: RowDirection;
  angleDeg?: number;
  spacing?: PlantingPlan['layout_spacing'];
  marginM?: number | null;
}

/** The same draft coordinates feed the footprint and the topmost selection marker. */
export function displayedCropLayout(layout: NonNullable<PlantingPlan['layout']>, draft?: CropLayoutDraft,
  moving?: MoveSelectionItem, delta?: Pick<MoveSelection<'layout'>, 'dx' | 'dy'> | null,
): NonNullable<PlantingPlan['layout']> {
  const edited = draft?.layout ?? (draft?.rect ? {
    ...layout, direction: draft.direction, angle_deg: draft.angleDeg ?? layout.angle_deg,
    margin_m: draft.marginM ?? null,
    x_m: draft.rect.x, y_m: draft.rect.y, width_m: draft.rect.width, length_m: draft.rect.height,
  } : layout);
  return moving && delta && (delta.dx || delta.dy) ? {
    ...edited, x_m: moving.x + delta.dx, y_m: moving.y + delta.dy,
  } : edited;
}
