import type { PlantingPlan, Season } from '../api/types';
import { formatCropDisplayName } from '../crops/cropDisplay';
import { AREA_LABEL_SEPARATOR, getPlanOccupancyEndIso, toPlanIsoDate } from '../pages/plantingPlansUtils';
import { formatSeasonDate, initialSeasonRecordDate } from '../seasons/formatSeasonDate';

export type PlanRecordSource = Pick<
  PlantingPlan,
  | 'id'
  | 'crop'
  | 'crop_name'
  | 'crop_display_name'
  | 'crop_variety'
  | 'bed'
  | 'bed_name'
  | 'parcel'
  | 'parcel_name'
  | 'site'
  | 'site_name'
  | 'season'
  | 'carried_over'
  | 'origin_season_label'
  | 'planting_date'
  | 'harvest_date'
  | 'harvest_end_date'
  | 'clearing_date'
  | 'occupancy_end_date'
  | 'operational_start_date'
  | 'seasonal_harvest'
> & {
  isNew?: boolean;
  field_name?: string | null;
  location_name?: string | null;
};

export interface CropLossPlanContext {
  cropLabel: string;
  details: string;
}

export type PlanHarvestUnavailableReason = 'saveFirst' | 'missingCrop' | 'unavailableInSeason';

export function hasPersistedPlanId<T extends Pick<PlanRecordSource, 'id' | 'isNew'>>(
  plan: T,
): plan is T & { id: number } {
  return typeof plan.id === 'number' && plan.id > 0 && !plan.isNew;
}

export function hasAssignedGrowingArea(plan: Pick<PlanRecordSource, 'bed' | 'parcel' | 'site'>): boolean {
  return Boolean(plan.bed || plan.parcel || plan.site);
}

function getPlanOccupancyBounds(plan: PlanRecordSource): { start: string | null; end: string | null } {
  const start = plan.seasonal_harvest?.occupancy_start_date
    ?? toPlanIsoDate(plan.operational_start_date)
    ?? toPlanIsoDate(plan.planting_date);
  const end = toPlanIsoDate(plan.occupancy_end_date) ?? getPlanOccupancyEndIso(plan);
  return { start, end };
}

export function hasPlanOccupancyInSeason(
  plan: PlanRecordSource,
  season: Season | null | undefined,
): boolean {
  if (!season) return false;
  const { start, end } = getPlanOccupancyBounds(plan);
  return Boolean(start && end && start <= season.end_date && end >= season.start_date);
}

export function isPlanCarriedOverInSeason(plan: Pick<PlanRecordSource, 'carried_over'>): boolean {
  return Boolean(plan.carried_over);
}

export function getPlanHarvestUnavailableReason(
  plan: PlanRecordSource,
  season: Season | null | undefined,
  cropAvailable: boolean,
  options: { requireGrowingArea?: boolean } = {},
): PlanHarvestUnavailableReason | null {
  const requireGrowingArea = options.requireGrowingArea ?? true;
  if (!hasPersistedPlanId(plan)) return 'saveFirst';
  if (plan.crop === null || !cropAvailable) return 'missingCrop';
  if (isPlanCarriedOverInSeason(plan)
    && (!hasPlanOccupancyInSeason(plan, season) || (requireGrowingArea && !hasAssignedGrowingArea(plan)))) {
    return 'unavailableInSeason';
  }
  return null;
}

/**
 * Shared season-aware initial date for contextual harvest recording.
 * Mirrors PlantingPlanDetails so list menus and details never diverge.
 */
export function resolvePlanHarvestInitialDate(
  plan: PlanRecordSource,
  season: Season | null | undefined,
): string {
  const plannedHarvestStart = plan.seasonal_harvest
    ? plan.seasonal_harvest.periods[0]?.start_date
    : toPlanIsoDate(plan.harvest_date);
  let recordDate = initialSeasonRecordDate(season, plannedHarvestStart);
  if (isPlanCarriedOverInSeason(plan) && hasPlanOccupancyInSeason(plan, season)) {
    const { start, end } = getPlanOccupancyBounds(plan);
    if (start && recordDate < start) recordDate = start;
    if (end && recordDate > end) recordDate = end;
  }
  return recordDate;
}

/** Shared season-aware initial date for contextual crop-loss recording. */
export function resolvePlanLossInitialDate(
  plan: Pick<PlanRecordSource, 'planting_date'>,
  season: Season | null | undefined,
): string {
  return initialSeasonRecordDate(season, toPlanIsoDate(plan.planting_date));
}

export function buildPlanAreaHierarchyLabel(
  plan: Pick<PlanRecordSource, 'location_name' | 'field_name' | 'bed_name' | 'parcel_name' | 'site_name'>,
  options?: { includeLocation?: boolean; locationName?: string | null; fieldName?: string | null; bedName?: string | null },
): string {
  const locationName = (options?.locationName ?? plan.location_name ?? plan.site_name ?? '').trim();
  const fieldName = (options?.fieldName ?? plan.field_name ?? plan.parcel_name ?? '').trim();
  const bedName = (options?.bedName ?? plan.bed_name ?? '').trim();
  const parts = [
    options?.includeLocation || (!fieldName && !bedName) ? locationName : '',
    fieldName,
    bedName,
  ].filter(Boolean);
  return parts.join(AREA_LABEL_SEPARATOR);
}

export function buildPlanRecordDetailsLabel(options: {
  areaLabel?: string | null;
  seasonLabel?: string | null;
  plantingDate?: unknown;
  locale: string;
}): string {
  const isoDate = toPlanIsoDate(options.plantingDate);
  return [
    options.areaLabel?.trim() || '',
    options.seasonLabel?.trim() || '',
    isoDate ? formatSeasonDate(isoDate, options.locale) : '',
  ].filter(Boolean).join(' · ');
}

export function buildCropLossPlanContext(
  plan: PlanRecordSource,
  options: {
    cropLabel?: string | null;
    fallbackCropLabel: string;
    areaLabel?: string | null;
    seasonLabel?: string | null;
    locale: string;
  },
): CropLossPlanContext {
  const cropLabel = options.cropLabel?.trim()
    || formatCropDisplayName(plan)
    || options.fallbackCropLabel;
  const seasonLabel = options.seasonLabel ?? plan.origin_season_label ?? undefined;
  const details = buildPlanRecordDetailsLabel({
    areaLabel: options.areaLabel ?? buildPlanAreaHierarchyLabel(plan),
    seasonLabel,
    plantingDate: plan.planting_date,
    locale: options.locale,
  });
  return { cropLabel, details };
}
