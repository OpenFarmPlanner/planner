import type { GraphicalParcel } from './graphicalAreaGeometry';
import { moveDeltaToView, type MoveSelection } from './useGraphicalMoveSelection';
import type { Point, RectViewModel } from './graphicalFieldsGeometry';

function overlapArea(first: RectViewModel, second: RectViewModel) {
  const width = Math.min(first.x + first.width, second.x + second.width) - Math.max(first.x, second.x);
  const height = Math.min(first.y + first.height, second.y + second.height) - Math.max(first.y, second.y);
  return width > 1e-5 && height > 1e-5 ? width * height : 0;
}

/** Only measured siblings count. Moving selections preserve their internal relationships. */
export function worsensAreaOverlap(siblings: readonly RectViewModel[], ids: readonly number[], delta: Point) {
  const moving = new Set(ids);
  const measured = siblings.filter(item => item.supportsMetricSpacing);
  const stationary = measured.filter(item => !moving.has(item.id));
  return measured.some(item => moving.has(item.id) && stationary.some(landmark => {
    const target = { ...item, x: item.x + delta.x, y: item.y + delta.y };
    return overlapArea(target, landmark) > overlapArea(item, landmark) + 1e-4;
  }));
}

/** The visual positions of a move, including the parent frame used by its descendants. */
export function previewMovedParcels(parcels: readonly GraphicalParcel[], selection: MoveSelection) {
  const { kind, parentId, items, dx, dy } = selection;
  const selected = new Set(items.map(item => item.id));
  const offset = moveDeltaToView(selection, dx, dy);
  const shift = <T extends RectViewModel>(rect: T): T => selected.has(rect.id)
    ? { ...rect, x: rect.x + offset.dx, y: rect.y + offset.dy } : rect;
  return parcels.map(parcel => {
    if (kind === 'field') return { ...parcel, rect: shift(parcel.rect) };
    if (parcel.rect.id !== parentId) return parcel;
    return { ...parcel, layout: { ...parcel.layout, bedRects: parcel.layout.bedRects.map(shift) } };
  });
}
