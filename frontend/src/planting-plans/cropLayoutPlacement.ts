import { GRAPHIC_PLANNING_PATH } from '../components/hierarchy/details/hierarchyDetailRoutes';
import type { PlantLayout, PlantingPlan } from '../api/types';
import type { PlacementParent } from '../pages/individualPlantGeometry';
import { METRIC_GRID, type MetreGrid } from '../utils/metreGrid';
import { fitRowCount, generateRows, preferredRowDirection, rectanglesArea, type RowDirection } from './plantLayouts';

export type EditableCropLayoutPlan = PlantingPlan & { id: number; updated_at: string; layout_location_id: number };

export function isDirectAreaPlacement(plan: Pick<PlantingPlan, 'placement_mode' | 'parcel' | 'site'>): boolean {
  return plan.placement_mode === 'area' && (plan.parcel != null || plan.site != null);
}

export function cropLayoutParent(plan: PlantingPlan): PlacementParent | null {
  if (typeof plan.bed === 'number') return { kind: 'bed', id: plan.bed };
  if (!isDirectAreaPlacement(plan)) return null;
  if (typeof plan.parcel === 'number') return { kind: 'field', id: plan.parcel };
  return typeof plan.site === 'number' ? { kind: 'location', id: plan.site } : null;
}

export function canModifyCropLayout(plan: PlantingPlan, seasonId: number | undefined): plan is EditableCropLayoutPlan {
  return typeof plan.id === 'number' && Boolean(plan.layout_location_id && plan.updated_at)
    && Boolean(seasonId) && plan.season === seasonId && !plan.carried_over;
}

export function canPlaceCropLayout(plan: PlantingPlan, seasonId: number | undefined): plan is EditableCropLayoutPlan {
  return canModifyCropLayout(plan, seasonId) && !plan.layout
    && (!plan.row_count || Boolean(plan.layout_spacing));
}

export function cropLayoutGraphicPath(planId: number, locationId: number) {
  const query = new URLSearchParams({ cropLayoutPlan: String(planId), locationId: String(locationId) });
  return `${GRAPHIC_PLANNING_PATH}?${query}`;
}

/** Propose a footprint in the bed's frame without implying that the plan had positions before. */
export function proposeCropLayout(
  plan: PlantingPlan, bed: { widthM: number; lengthM: number }, grid: MetreGrid = METRIC_GRID,
): PlantLayout {
  const width = grid.floor(bed.widthM);
  const length = grid.floor(bed.lengthM);
  const fit = (value: number, max: number) => Math.min(max, Math.max(0.01, grid.round(value)));
  const origin = { x_m: 0, y_m: 0 };
  const spacing = plan.layout_spacing;
  if (plan.row_count && spacing) {
    const rowLength = Number(plan.row_length_m) || length;
    const totalWidth = plan.row_count * spacing.row_m;
    const plantLimit = typeof plan.row_plant_count === 'number' && plan.row_plant_count > 0
      ? plan.row_plant_count : undefined;
    const candidate = (direction: RowDirection, targetWidth: number, targetLength: number) => {
      const widthM = fit(grid.ceil(targetWidth), width);
      const lengthM = fit(grid.ceil(targetLength), length);
      const across = direction === 'along_length' ? widthM : lengthM;
      const tightAcrossMargin = plan.row_count! > 1
        && fitRowCount(across, spacing.row_m) < plan.row_count!
        && fitRowCount(across, spacing.row_m, 0) >= plan.row_count!
        ? Math.max(0, Math.floor(((across - (plan.row_count! - 1) * spacing.row_m) / 2) * 1000 + 1e-8) / 1000)
        : undefined;
      const marginWidthM = direction === 'along_length' ? tightAcrossMargin : undefined;
      const marginLengthM = direction === 'across_width' ? tightAcrossMargin : undefined;
      const rows = generateRows({
        widthM, lengthM, direction, rowSpacingM: spacing.row_m, inRowSpacingM: spacing.in_row_m,
        marginWidthM, marginLengthM, plantLimit,
      });
      const layout: PlantLayout = {
        ...origin, kind: 'rows', width_m: widthM, length_m: lengthM, direction,
        ...(marginWidthM !== undefined ? { margin_width_m: marginWidthM } : {}),
        ...(marginLengthM !== undefined ? { margin_length_m: marginLengthM } : {}),
        ...(plantLimit !== undefined ? { plant_limit: plantLimit } : {}),
      };
      return { layout, plants: rows.plantCount, rowMetres: rows.rowCount * rows.rowLengthM };
    };
    const along = candidate('along_length', totalWidth, rowLength);
    const across = candidate('across_width', rowLength, totalWidth);
    const plannedPlants = plantLimit ?? plan.plants_count ?? plan.row_count * Math.floor(rowLength / spacing.in_row_m + 1e-9);
    const plannedMetres = plan.row_count * rowLength;
    const plantDifference = Math.abs(across.plants - plannedPlants) - Math.abs(along.plants - plannedPlants);
    const metreDifference = Math.abs(across.rowMetres - plannedMetres) - Math.abs(along.rowMetres - plannedMetres);
    const difference = plantDifference || metreDifference;
    return difference < 0 || (difference === 0 && preferredRowDirection(length, width) === 'across_width')
      ? across.layout : along.layout;
  }
  const area = Math.min(Number(plan.area_usage_sqm) || width * length, width * length);
  const fullWidth = { width_m: width, length_m: fit(area / width, length) };
  const fullLength = { width_m: fit(area / length, width), length_m: length };
  const error = (rect: typeof fullWidth) => Math.abs(
    (grid === METRIC_GRID ? grid.trim(rect.width_m * rect.length_m) : rectanglesArea([[rect.width_m, rect.length_m]])) - area);
  return { ...origin, kind: 'area', ...(error(fullWidth) <= error(fullLength) ? fullWidth : fullLength) };
}
