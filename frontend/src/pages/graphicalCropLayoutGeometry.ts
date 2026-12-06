import type { PlantingPlan } from '../api/types';
import { plantLayoutPieces, translatePlantLayout, type LayoutRect, type RowDirection } from '../planting-plans/plantLayouts';
import type { MoveSelection, MoveSelectionItem } from './useGraphicalMoveSelection';

export interface CropLayoutDraft {
  planId: number;
  rect: LayoutRect | null;
  layout?: PlantingPlan['layout'];
  direction?: RowDirection;
  angleDeg?: number;
  spacing?: PlantingPlan['layout_spacing'];
  marginM?: number | null;
  /** The selected layout of a plan drawn as several (#2299); `rect` is its rectangle. */
  activePart?: number;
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
  return moving && delta && (delta.dx || delta.dy)
    ? translatePlantLayout(edited, moving.x + delta.dx, moving.y + delta.dy) : edited;
}

/** The layout a selection marker outlines: the selected piece of an edited plan drawn as several. */
export function markedCropLayout(layout: NonNullable<PlantingPlan['layout']>, draft?: CropLayoutDraft,
  moving?: MoveSelectionItem, delta?: Pick<MoveSelection<'layout'>, 'dx' | 'dy'> | null,
): NonNullable<PlantingPlan['layout']> {
  const displayed = displayedCropLayout(layout, draft, moving, delta);
  if (!draft) return displayed;
  const pieces = plantLayoutPieces(displayed);
  return pieces[Math.min(draft?.activePart ?? 0, pieces.length - 1)];
}
