import type { TFunction } from 'i18next';
import type { Bed, Crop, Field, Location, PlantingPlan } from '../api/types';
import type { Task } from '../gantt-chart/src/types';
import { formatLocalizedNumber, getActiveFormattingLocale } from '../utils/numberLocalization';
import { addUtcDays, formatIsoDate, parseIsoDate } from '../utils/isoDate';
import type { Measurements } from '../utils/measurements';
import { formatCropDisplayName, getCropDisplayName } from '../crops/cropDisplay';
import { getCropDisplayColor } from '../crops/displayColor';
import { getGanttPhaseColors } from '../utils/colorContrast';
import { getPlanPropagationInfo, getPlanSowingSchedule, isDirectSowingPlan } from './planSowingDate';
import { hasEarlyRecordedOccupancy } from './plantingPlansUtils';
import {
  hasRecordedFieldStart,
  plannedStartDeviation,
  type OperationalPlantingPlan,
} from '../planting-plans/operationalDates';
import { formatCalendarDate } from '../utils/dateFormat';

export interface GanttTask extends Task {
  plantingPlanId?: number;
  originSeasonId?: number;
  /** A direct sowing's start is a sowing date, not a planting date (#3356). */
  directSowing?: boolean;
  originSeasonLabel?: string | null;
  earlyRecordedOccupancy?: boolean;
  cropName?: string;
  cropVariety?: string;
  areaUsage?: number;
  notes?: string;
  harvestStartDate?: Date;
  harvestEndDate?: Date;
  /** Original planned planting date independent of the bar's visible start. */
  plantingAnchor?: Date;
  clearingDate?: Date;
  /** The day a follow-up crop takes over the bed, before the planned harvest end. */
  actualHarvestEndDate?: Date;
  propagationStartDate?: Date;
  propagationDurationDays?: number;
  transplantDate?: Date;
  targetBedName?: string;
  targetFieldName?: string;
  targetLocationName?: string;
  targetAreaUsage?: number;
  plantsCount?: number | null;
  plantingPlanCount?: number;
  involvedLocationNames?: string[];
}

export interface GanttTaskGroup {
  id: string;
  name: string;
  description?: string;
  hierarchyPath?: string[];
  icon?: string;
  tasks: GanttTask[];
  locationId?: number;
  fieldId?: number;
  bedId?: number;
  area?: number;
  isGroup?: boolean;
  level?: number;
  /** Tree-row rendering hints, forwarded as-is to the Gantt library. */
  depth?: number;
  isExpandable?: boolean;
  isExpanded?: boolean;
  /** Structural summary rendered in the row's timeline area instead of bars. */
  emptyRowLabel?: string;
  rowHeightOverride?: number;
}

/**
 * Localized task names the builders emit. Passed in rather than read from the
 * global i18n instance so a language switch recomputes the memoized groups.
 */
export interface GanttTaskLabels {
  harvestTaskName: (cropLabel: string) => string;
  unknownCropName: (cropId: number | null | undefined) => string;
  individualPlants?: string;
  /** Accessible name of the planned-start marker beside a recorded start (#2371). */
  plannedStart?: (date: Date) => string;
}

export function createGanttTaskLabels(t: TFunction): GanttTaskLabels {
  return {
    harvestTaskName: (cropLabel) => t('ganttChart:taskNames.harvest', { crop: cropLabel }),
    unknownCropName: (cropId) => t('ganttChart:taskNames.unknownCrop', { id: cropId ?? '' }),
    individualPlants: t('fields:individualPlants.title'),
    plannedStart: (date) => t('ganttChart:plannedStartMarker', { date: formatGanttDate(date, 'UTC') }),
  };
}

/**
 * A bar anchored by a recorded field start cannot be shifted by editing the plan,
 * and shows the original planned start only where it differs (#2371).
 */
function operationalTaskExtras(
  plan: OperationalPlantingPlan | PlantingPlan, labels: GanttTaskLabels, parseDate: (value: string) => Date | null,
): Pick<GanttTask, 'positionLocked' | 'marker'> {
  const planned = plannedStartDeviation(plan);
  const plannedDate = planned ? parseDate(planned) : null;
  return {
    ...(hasRecordedFieldStart(plan) ? { positionLocked: true } : {}),
    ...(plannedDate && labels.plannedStart
      ? { marker: { date: plannedDate, label: labels.plannedStart(plannedDate) } } : {}),
  };
}

interface BuildTaskGroupsArgs {
  locations: Location[];
  fields: Field[];
  beds: Bed[];
  plantingPlans: PlantingPlan[];
  crops: Crop[];
  labels: GanttTaskLabels;
}

/** Inclusive start/end of the calendar's visible time axis. */
export interface CalendarDateRange {
  start: Date;
  end: Date;
}

type ScheduledPlantingPlan = PlantingPlan & {
  id: number;
  planting_date: string;
};

function hasScheduledDates(plan: PlantingPlan): plan is ScheduledPlantingPlan {
  return (
    typeof plan.id === 'number'
    && Boolean(plan.planting_date)
    && Boolean(plan.seasonal_harvest || plan.clearing_date || plan.harvest_date || (
      plan.carried_over && (plan.occupancy_end_date || plan.harvest_end_date)
    ))
  );
}

function isScheduledPlantingPlan(plan: PlantingPlan): plan is ScheduledPlantingPlan & { bed: number } {
  return typeof plan.bed === 'number' && hasScheduledDates(plan);
}

interface OccupancyBedGroupCandidate {
  id: string;
  locationId: number;
  locationName: string;
  fieldId: number;
  fieldName: string;
  bedId: number;
  bedName: string;
  tasks: GanttTask[];
  area?: number;
}

interface SeedlingTooltipDetail {
  labelKey: 'propagationStart' | 'transplantDate' | 'propagationDuration' | 'totalPlantsCount' | 'plantingPlanCount' | 'involvedLocations';
  value: string;
}

export interface OccupancyTooltipDetail {
  labelKey: 'plantingDate' | 'sowingDate' | 'plannedStart' | 'clearingDate' | 'harvestDate' | 'firstHarvest' | 'lastHarvest' | 'actualHarvestEnd' | 'seasonalHarvest' | 'areaUsage' | 'notes';
  value: string;
  /** Days the actual start lies after the planned one (negative: before), for `plannedStart`. */
  deviationDays?: number;
}

/**
 * When a follow-up crop takes over the bed during the harvest phase
 * (`actual_harvest_end_date`, docs/bed-occupancy.md), the rest of the harvest
 * bar is drawn faded and the tooltip names the actual end.
 */
export function getHarvestCutShort(
  plan: Pick<PlantingPlan, 'actual_harvest_end_date'>,
  harvestStartDate: Date,
  harvestEndDate: Date,
): Pick<GanttTask, 'actualHarvestEndDate' | 'fadedTailFraction'> {
  const actualEnd = parseIsoDate(plan.actual_harvest_end_date ?? null);
  const span = harvestEndDate.getTime() - harvestStartDate.getTime();
  if (!actualEnd || span <= 0 || actualEnd >= harvestEndDate || actualEnd < harvestStartDate) {
    return {};
  }
  return {
    actualHarvestEndDate: actualEnd,
    fadedTailFraction: (harvestEndDate.getTime() - actualEnd.getTime()) / span,
  };
}

export function parseDateString(dateStr: string): Date {
  return parseIsoDate(dateStr) ?? new Date(Number.NaN);
}

export function getDefaultCropColor(cropName: string): string {
  const colors = [
    '#3b82f6',
    '#10b981',
    '#f59e0b',
    '#ef4444',
    '#8b5cf6',
    '#ec4899',
    '#14b8a6',
    '#f97316',
  ];

  let hash = 0;
  for (let i = 0; i < cropName.length; i++) {
    hash = cropName.charCodeAt(i) + ((hash << 5) - hash);
  }
  return colors[Math.abs(hash) % colors.length];
}

function getCropColor(
  crops: Crop[],
  cropId: number | null | undefined,
  cropName: string,
  fallbackColor?: string | null,
): string {
  const crop = typeof cropId === 'number'
    ? crops.find((entry) => entry.id === cropId)
    : undefined;
  return getCropDisplayColor(crop) || fallbackColor || getDefaultCropColor(cropName);
}

/**
 * Pre-cultivation (Anzucht) window for a single plan: the propagation start
 * (planting date minus the effective propagation duration) and the transplant
 * date (the planting date itself). Returns null for direct sowings, plans
 * without a usable propagation duration, or plans that are not scheduled yet.
 */
function getPlanPreCultivationDates(
  plan: PlantingPlan,
  cropById: Map<number, Crop>,
): { propagationStartDate: Date; transplantDate: Date; propagationDurationDays: number } | null {
  if (!plan.id || !plan.crop || !plan.planting_date) {
    return null;
  }

  const crop = cropById.get(plan.crop);
  const schedule = getPlanSowingSchedule(plan, crop);
  if (!schedule?.isPreCultivation || !schedule.sowingDate || !schedule.propagationDurationDays) {
    return null;
  }

  return {
    propagationStartDate: parseDateString(schedule.sowingDate),
    transplantDate: parseDateString(plan.planting_date),
    propagationDurationDays: schedule.propagationDurationDays,
  };
}

function buildCropById(crops: Crop[]): Map<number, Crop> {
  const cropById = new Map<number, Crop>();
  crops.forEach((crop) => {
    if (crop.id) {
      cropById.set(crop.id, crop);
    }
  });
  return cropById;
}

function extendRange(
  range: { start: Date; end: Date } | null,
  candidateStart: Date,
  candidateEnd: Date,
): { start: Date; end: Date } {
  if (!range) {
    return { start: candidateStart, end: candidateEnd };
  }
  return {
    start: candidateStart < range.start ? candidateStart : range.start,
    end: candidateEnd > range.end ? candidateEnd : range.end,
  };
}

/**
 * Visible time axis for the occupancy (Belegungs) calendar: the earliest
 * planting date (or the planned one, where an outline starts there) and the latest relevant date (harvest end, falling back to the
 * harvest date) across every scheduled plan of the active season. Computed
 * globally so all rows share the same columns. The planting date itself stays
 * clamped to the season boundary elsewhere; only the end of the axis may reach
 * past the season end. Returns null when the season has no scheduled plans —
 * the caller then falls back and the existing empty state renders.
 */
export function getOccupancyCalendarRange(
  plantingPlans: PlantingPlan[],
  seasonStart?: string,
  seasonEnd?: string,
): CalendarDateRange | null {
  let range: { start: Date; end: Date } | null = null;
  const startOfSeason = seasonStart ? parseDateString(seasonStart) : undefined;
  const endOfSeason = parseIsoDate(seasonEnd);
  plantingPlans.forEach((plan) => {
    if (!hasScheduledDates(plan) || (plan.bed == null && plan.parcel == null && plan.site == null)) {
      return;
    }
    const plantingDate = parseDateString(plan.planting_date);
    if (Number.isNaN(plantingDate.getTime())) {
      return;
    }
    const occupancyStart = parseIsoDate(plan.seasonal_harvest?.occupancy_start_date) ?? plantingDate;
    // A later actual start draws an outline from the planned one (#2597).
    const plannedStart = parseIsoDate(plannedStartDeviation(plan));
    const end = plan.clearing_date || (plan.carried_over || plan.seasonal_harvest ? plan.occupancy_end_date : undefined);
    const harvestEndDate = parseDateString(end || plan.harvest_end_date || plan.harvest_date || '');
    const rangeEnd = !Number.isNaN(harvestEndDate.getTime()) && harvestEndDate > plantingDate
      ? harvestEndDate
      : plantingDate;
    const clipsToSeason = plan.carried_over || plan.seasonal_harvest || isRecordedOnly(plan);
    const clipToSeason = (date: Date) => (clipsToSeason && startOfSeason && date < startOfSeason ? startOfSeason : date);
    const barStart = clipToSeason(occupancyStart);
    const visibleEnd = (plan.clearing_date || plan.seasonal_harvest) && endOfSeason && endOfSeason < rangeEnd
      ? endOfSeason : rangeEnd;
    if (visibleEnd < barStart) return;
    const hasOutline = plannedStart !== null && plannedStart < occupancyStart;
    range = extendRange(range, hasOutline ? clipToSeason(plannedStart) : barStart, visibleEnd);
  });
  return range;
}

/**
 * A plan recorded only by its actual establishment (#2700) keeps its true start;
 * like a carried-over plan, it shows only from the selected season on.
 */
function isRecordedOnly(plan: PlantingPlan): boolean {
  return (plan as Partial<OperationalPlantingPlan>).planned_planting_date === null;
}

/**
 * Starts a bar that began before the axis (a carried-over plan, or one recorded
 * before the season) at the axis start; a bar ending before it is hidden.
 */
export function clipCarriedOverOccupancyTask(task: GanttTask, axisStart: Date): GanttTask | null {
  if (task.startDate >= axisStart) return task;
  if (task.endDate < axisStart) return null;
  const actualEnd = task.actualHarvestEndDate;
  const duration = task.endDate.getTime() - axisStart.getTime();
  const fadedTailFraction = actualEnd && duration > 0
    ? Math.min(1, (task.endDate.getTime() - actualEnd.getTime()) / duration)
    : task.fadedTailFraction;
  return { ...task, startDate: axisStart, fadedTailFraction };
}

export function clipPerennialOccupancyTask(task: GanttTask, axis: CalendarDateRange): GanttTask | null {
  const startDate = task.startDate > axis.start ? task.startDate : axis.start;
  const endDate = task.endDate < axis.end ? task.endDate : axis.end;
  if (startDate > endDate) return null;

  const phaseBands = task.phaseBands?.flatMap(band => {
    const start = band.startDate > startDate ? band.startDate : startDate;
    const end = band.endDate < endDate ? band.endDate : endDate;
    return start <= end ? [{ ...band, startDate: start, endDate: end }] : [];
  });
  const harvestEnd = task.harvestEndDate ?? task.harvestStartDate;
  const legacyHarvestOutsideAxis = !phaseBands && (
    (harvestEnd && harvestEnd < startDate) || (task.harvestStartDate && task.harvestStartDate > endDate)
  );
  return {
    ...task,
    startDate,
    endDate,
    phaseBands,
    ...(legacyHarvestOutsideAxis ? { harvestStartDate: undefined, harvestEndDate: undefined } : {}),
  };
}

function getSeedlingCropLabel(
  plan: PlantingPlan,
  crop: Crop | undefined,
  unknownCropName: GanttTaskLabels['unknownCropName'],
): string {
  const cropDisplayName = getPlanCropDisplayName(plan);
  return crop
    ? formatCropLabel(crop, cropDisplayName || null, plan.crop_variety)
    : formatCropDisplayLabel(cropDisplayName || unknownCropName(plan.crop), plan.crop_variety);
}

export type PropagationOmissionReason = 'plantingDate' | 'duration';

export interface OmittedPropagationPlan {
  plan: PlantingPlan & { id: number };
  reason: PropagationOmissionReason;
  cropLabel: string;
  /** Undefined when the plan's crop cannot be resolved, so it cannot be edited. */
  cropId: number | undefined;
}

/**
 * Home-raised transplants the propagation calendar cannot draw. A plan missing
 * both values is listed once, under the planting date. Direct sowings and
 * bought-in plants have no propagation and are not listed.
 */
export function getOmittedPropagationPlans(
  plantingPlans: PlantingPlan[],
  crops: Crop[],
  unknownCropName: GanttTaskLabels['unknownCropName'],
): OmittedPropagationPlan[] {
  const cropById = buildCropById(crops);
  return plantingPlans.flatMap((plan) => {
    const { id } = plan;
    if (!id || !plan.crop) {
      return [];
    }
    const crop = cropById.get(plan.crop);
    if (!getPlanPropagationInfo(plan, crop).isPreCultivation || getPlanPreCultivationDates(plan, cropById)) {
      return [];
    }
    return [{
      plan: { ...plan, id },
      reason: plan.planting_date ? 'duration' as const : 'plantingDate' as const,
      cropLabel: getSeedlingCropLabel(plan, crop, unknownCropName),
      cropId: crop?.id,
    }];
  });
}

/**
 * Visible time axis for the seedling (Anzucht) calendar: the earliest
 * propagation start and the latest transplant date across every pre-cultivation
 * plan of the active season. Kept separate from the occupancy range because
 * propagation starts before the planting date. Returns null when there are no
 * pre-cultivation plans.
 */
export function getSeedlingCalendarRange(
  plantingPlans: PlantingPlan[],
  crops: Crop[],
): CalendarDateRange | null {
  const cropById = buildCropById(crops);
  let range: { start: Date; end: Date } | null = null;
  plantingPlans.forEach((plan) => {
    const preCultivation = getPlanPreCultivationDates(plan, cropById);
    if (!preCultivation) {
      return;
    }
    range = extendRange(range, preCultivation.propagationStartDate, preCultivation.transplantDate);
  });
  return range;
}

export function formatCropDisplayLabel(cropName?: string | null, variety?: string | null): string {
  const normalizedCropName = cropName?.trim();
  const normalizedVariety = variety?.trim();

  if (normalizedCropName && normalizedVariety) {
    return `${normalizedCropName} (${normalizedVariety})`;
  }
  return normalizedCropName || normalizedVariety || 'Unbekannte Kultur';
}

function getPlanCropDisplayName(plan: Pick<PlantingPlan, 'crop_display_name' | 'crop_name'>): string {
  return getCropDisplayName(plan);
}

export function formatSeedlingTooltipTitle(task: Pick<GanttTask, 'cropName' | 'cropVariety' | 'name'>): string {
  return formatCropDisplayLabel(task.cropName || task.name, task.cropVariety);
}

export function formatGanttDate(value: Date, timeZone?: 'UTC'): string {
  return formatCalendarDate(value, { timeZone });
}

export function formatSeasonalHarvestBands(bands: NonNullable<GanttTask['phaseBands']>): string {
  const dateLabel = (date: Date) => formatGanttDate(date, 'UTC');
  return bands.map(({ startDate, endDate }) => startDate.getTime() === endDate.getTime()
    ? dateLabel(startDate) : `${dateLabel(startDate)} – ${dateLabel(endDate)}`).join(' · ');
}

export function formatPlantCount(value: number): string {
  return formatLocalizedNumber(value, getActiveFormattingLocale(), { maximumFractionDigits: 0 });
}

function formatCropLabel(crop?: Crop, fallbackName?: string | null, fallbackVariety?: string | null): string {
  if (!crop) {
    return fallbackName || 'Unbekannte Kultur';
  }
  return formatCropDisplayName({
    ...crop,
    crop_display_name: crop.crop_display_name || fallbackName,
    variety: fallbackVariety || crop.variety,
  });
}

export function getOccupancyTaskPhase(task: Pick<GanttTask, 'id'>): 'growth' | 'harvest' | 'occupancy' {
  if (task.id.endsWith('-occupancy')) return 'occupancy';
  return task.id.endsWith('-harvest') ? 'harvest' : 'growth';
}

const MS_PER_DAY = 24 * 60 * 60 * 1000;

/** Whole days between two dates, ignoring a time-of-day/zone offset below half a day. */
function getDayDelta(from: Date, to: Date): number {
  return Math.round((to.getTime() - from.getTime()) / MS_PER_DAY);
}

export interface MovedPlanDates {
  planting_date: string;
  harvest_date: string | null;
  harvest_end_date: string | null;
  clearing_date?: string;
}

/**
 * Dates of a planting plan after one of its phase bars was dropped at
 * `task.startDate`. Stored dates shift together. The server projects recurring
 * harvest periods again after saving. Returns null for an incomplete schedule.
 */
export function getMovedPlanDates(
  plan: Pick<PlantingPlan, 'planting_date' | 'harvest_date' | 'harvest_end_date' | 'clearing_date' | 'seasonal_harvest'>,
  task: Pick<GanttTask, 'id' | 'startDate'>,
): MovedPlanDates | null {
  if (plan.seasonal_harvest?.planting_recorded) return null;
  const plantingDate = parseIsoDate(plan.planting_date);
  const harvestDate = parseIsoDate(plan.harvest_date);
  const clearingDate = parseIsoDate(plan.clearing_date);
  const storedStart = getOccupancyTaskPhase(task) === 'harvest' ? harvestDate : plantingDate;
  if (!plantingDate || !storedStart || (!harvestDate && !clearingDate)) {
    return null;
  }
  const dayDelta = getDayDelta(storedStart, task.startDate);
  const harvestEndDate = parseIsoDate(plan.harvest_end_date);
  return {
    planting_date: formatIsoDate(addUtcDays(plantingDate, dayDelta)),
    harvest_date: harvestDate ? formatIsoDate(addUtcDays(harvestDate, dayDelta)) : null,
    harvest_end_date: harvestEndDate ? formatIsoDate(addUtcDays(harvestEndDate, dayDelta)) : null,
    ...(clearingDate ? { clearing_date: formatIsoDate(addUtcDays(clearingDate, dayDelta)) } : {}),
  };
}

export function buildOccupancyTooltipDetails(task: Pick<
  GanttTask,
  'id' | 'startDate' | 'endDate' | 'harvestStartDate' | 'harvestEndDate' | 'actualHarvestEndDate'
  | 'areaUsage' | 'notes' | 'readOnly' | 'plantingAnchor' | 'clearingDate' | 'phaseBands' | 'positionLocked'
  | 'useCalendarDateScale' | 'marker' | 'directSowing'
>, measurements: Measurements): OccupancyTooltipDetail[] {
  const phase = getOccupancyTaskPhase(task);
  const formatDate = (date: Date) => formatGanttDate(date, task.useCalendarDateScale || task.phaseBands ? 'UTC' : undefined);
  const isHarvestTask = phase === 'harvest';
  // While a bar is being moved its start/end already sit at the preview
  // position, but the stored harvest dates do not. A growth bar ends where
  // the harvest starts, so the bar's own offset shifts the harvest dates and
  // the tooltip describes the plan as it will be after the drop.
  const harvestAnchor = isHarvestTask ? task.startDate : task.endDate;
  const harvestShiftDays = phase === 'occupancy'
    ? (task.plantingAnchor && !task.readOnly && !task.positionLocked ? getDayDelta(task.plantingAnchor, task.startDate) : 0)
    : (task.harvestStartDate ? getDayDelta(task.harvestStartDate, harvestAnchor) : 0);
  const shownPlantingDate = phase === 'occupancy' && task.plantingAnchor
    ? addUtcDays(task.plantingAnchor, harvestShiftDays)
    : (task.readOnly && task.plantingAnchor || task.startDate);
  const harvestStartDate = task.harvestStartDate && addUtcDays(task.harvestStartDate, harvestShiftDays);
  const harvestEndDate = task.harvestEndDate && addUtcDays(task.harvestEndDate, harvestShiftDays);
  const hasHarvestRange = Boolean(
    harvestStartDate
    && harvestEndDate
    && harvestEndDate.getTime() > harvestStartDate.getTime(),
  );

  const details: Array<OccupancyTooltipDetail | null> = [
    !isHarvestTask
      ? { labelKey: task.directSowing ? 'sowingDate' : 'plantingDate', value: formatDate(shownPlantingDate) }
      : null,
    // The bar follows a recorded start; the plan's own start stays readable (#2371).
    !isHarvestTask && task.marker
      ? {
        labelKey: 'plannedStart',
        value: formatGanttDate(task.marker.date, 'UTC'),
        deviationDays: getDayDelta(task.marker.date, task.plantingAnchor ?? task.startDate),
      }
      : null,
    task.clearingDate
      ? { labelKey: 'clearingDate', value: formatDate(addUtcDays(task.clearingDate, harvestShiftDays)) }
      : null,
    harvestStartDate && !hasHarvestRange
      ? { labelKey: 'harvestDate', value: formatDate(harvestStartDate) }
      : null,
    harvestStartDate && hasHarvestRange
      ? { labelKey: 'firstHarvest', value: formatDate(harvestStartDate) }
      : null,
    harvestEndDate && hasHarvestRange
      ? { labelKey: 'lastHarvest', value: formatDate(harvestEndDate) }
      : null,
    task.actualHarvestEndDate
      ? { labelKey: 'actualHarvestEnd', value: formatDate(addUtcDays(task.actualHarvestEndDate, harvestShiftDays)) }
      : null,
    task.phaseBands?.length
      ? { labelKey: 'seasonalHarvest', value: formatSeasonalHarvestBands(task.phaseBands) }
      : null,
    typeof task.areaUsage === 'number'
      ? { labelKey: 'areaUsage', value: measurements.text(task.areaUsage, 'area', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) }
      : null,
    task.notes?.trim()
      ? { labelKey: 'notes', value: task.notes.trim() }
      : null,
  ];

  return details.filter((detail): detail is OccupancyTooltipDetail => detail !== null);
}

export function buildSeedlingTooltipDetails(task: Pick<
  GanttTask,
  | 'propagationStartDate'
  | 'transplantDate'
  | 'propagationDurationDays'
  | 'plantsCount'
  | 'plantingPlanCount'
  | 'involvedLocationNames'
>): SeedlingTooltipDetail[] {
  const details: Array<SeedlingTooltipDetail | null> = [
    task.propagationStartDate
      ? { labelKey: 'propagationStart', value: formatGanttDate(task.propagationStartDate) }
      : null,
    task.transplantDate
      ? { labelKey: 'transplantDate', value: formatGanttDate(task.transplantDate) }
      : null,
    typeof task.propagationDurationDays === 'number'
      ? { labelKey: 'propagationDuration', value: `${task.propagationDurationDays}` }
      : null,
    typeof task.plantsCount === 'number' && task.plantsCount > 0
      ? { labelKey: 'totalPlantsCount', value: formatPlantCount(task.plantsCount) }
      : null,
    typeof task.plantingPlanCount === 'number' && task.plantingPlanCount > 0
      ? { labelKey: 'plantingPlanCount', value: formatPlantCount(task.plantingPlanCount) }
      : null,
    task.involvedLocationNames && task.involvedLocationNames.length > 0
      ? { labelKey: 'involvedLocations', value: task.involvedLocationNames.join(', ') }
      : null,
  ];

  return details.filter((detail): detail is SeedlingTooltipDetail => detail !== null);
}

function buildPerennialOccupancyTask(
  plan: ScheduledPlantingPlan, crops: Crop[], labels: GanttTaskLabels,
): GanttTask | null {
  const clearingDate = parseIsoDate(plan.clearing_date);
  const recurring = plan.seasonal_harvest;
  if (!clearingDate && !recurring) return null;
  const plantingDate = parseDateString(plan.planting_date);
  const occupancyEnd = clearingDate ?? parseIsoDate(plan.occupancy_end_date) ?? plantingDate;
  const name = getPlanCropDisplayName(plan);
  const color = getCropColor(crops, plan.crop, name, plan.crop_display_color);
  const phaseColors = getGanttPhaseColors(color);
  const phaseBands = recurring?.periods.flatMap(period => {
    const startDate = parseIsoDate(period.start_date);
    const endDate = parseIsoDate(period.end_date);
    return startDate && endDate ? [{ startDate, endDate, color: phaseColors.harvest }] : [];
  });
  return {
    id: `plan-${plan.id}-occupancy`,
    name: formatCropDisplayLabel(name || labels.unknownCropName(plan.crop), plan.crop_variety),
    startDate: parseIsoDate(recurring?.occupancy_start_date) ?? plantingDate,
    endDate: occupancyEnd,
    plantingAnchor: plantingDate,
    clearingDate: clearingDate ?? undefined,
    color: phaseColors.growth,
    phaseBands,
    useCalendarDateScale: true,
    percent: 100,
    plantingPlanId: plan.id,
    directSowing: isDirectSowingPlan(plan),
    readOnly: plan.carried_over,
    ...operationalTaskExtras(plan, labels, parseIsoDate),
    positionLocked: Boolean(recurring?.planting_recorded) || hasRecordedFieldStart(plan),
    originSeasonId: plan.season ?? undefined,
    originSeasonLabel: plan.origin_season_label,
    earlyRecordedOccupancy: hasEarlyRecordedOccupancy(plan),
    cropName: name || undefined,
    cropVariety: plan.crop_variety ?? undefined,
    areaUsage: plan.area_usage_sqm ? Number(plan.area_usage_sqm) : undefined,
    notes: plan.notes,
    harvestStartDate: !recurring ? parseIsoDate(plan.harvest_date) ?? undefined : undefined,
    harvestEndDate: !recurring ? parseIsoDate(plan.harvest_end_date) ?? undefined : undefined,
  };
}

function buildOccupancyTasks(
  plans: ScheduledPlantingPlan[],
  crops: Crop[],
  labels: GanttTaskLabels,
  layout: 'flat' | 'tree',
): GanttTask[] {
  const tasks: GanttTask[] = [];
  for (const plan of plans) {
    const perennial = buildPerennialOccupancyTask(plan, crops, labels);
    if (perennial) {
      tasks.push(perennial);
      continue;
    }

    const plantingDate = parseDateString(plan.planting_date);
    const recordedEnd = plan.carried_over ? plan.occupancy_end_date : undefined;
    const harvestEnd = plan.harvest_end_date || recordedEnd || plan.harvest_date || '';
    const harvestStartDate = parseDateString(plan.harvest_date || harvestEnd);
    const harvestEndDate = parseDateString(harvestEnd);
    const hasHarvestPeriod = harvestEndDate > harvestStartDate;
    const cropDisplayName = getPlanCropDisplayName(plan);
    const baseColor = getCropColor(crops, plan.crop, cropDisplayName, plan.crop_display_color);
    const phaseColors = getGanttPhaseColors(baseColor);
    const cropLabel = formatCropDisplayLabel(
      cropDisplayName || labels.unknownCropName(plan.crop),
      plan.crop_variety,
    );
    const shared = {
      percent: 100,
      plantingPlanId: plan.id,
      directSowing: isDirectSowingPlan(plan),
      linkGroupId: `plan-${plan.id}`,
      cropName: cropDisplayName || undefined,
      cropVariety: plan.crop_variety ?? undefined,
      areaUsage: plan.area_usage_sqm ? Number(plan.area_usage_sqm) : undefined,
      notes: plan.notes,
    };
    // The legacy flat format omits annual carryover metadata and growth-end exclusivity.
    const carryover = layout === 'tree' && plan.carried_over ? {
      readOnly: true,
      originSeasonId: plan.season ?? undefined,
      originSeasonLabel: plan.origin_season_label,
    } : {};

    tasks.push({
      id: `${shared.linkGroupId}-growth`,
      name: cropLabel,
      startDate: plantingDate,
      endDate: harvestStartDate,
      ...(layout === 'tree' ? { endDateIsExclusive: hasHarvestPeriod } : {}),
      color: phaseColors.growth,
      ...shared,
      harvestStartDate: plan.harvest_date ? harvestStartDate : undefined,
      harvestEndDate,
      ...operationalTaskExtras(plan, labels, parseDateString),
      ...carryover,
    });

    if (hasHarvestPeriod) {
      tasks.push({
        id: `${shared.linkGroupId}-harvest`,
        name: labels.harvestTaskName(cropLabel),
        startDate: harvestStartDate,
        endDate: harvestEndDate,
        color: phaseColors.harvest,
        ...shared,
        harvestStartDate,
        harvestEndDate,
        ...carryover,
        ...getHarvestCutShort(plan, harvestStartDate, harvestEndDate),
      });
    }
  }
  return tasks;
}

export function buildFieldOccupancyTaskGroups({
  locations,
  fields,
  beds,
  plantingPlans,
  crops,
  labels,
}: BuildTaskGroupsArgs): GanttTaskGroup[] {
  if (!locations.length || !fields.length || !beds.length || !plantingPlans.length) {
    return [];
  }

  const candidates: OccupancyBedGroupCandidate[] = [];
  const plansByBed = new Map<number, ScheduledPlantingPlan[]>();

  plantingPlans.forEach((plan) => {
    if (!isScheduledPlantingPlan(plan)) {
      return;
    }
    const bedPlans = plansByBed.get(plan.bed) ?? [];
    bedPlans.push(plan);
    plansByBed.set(plan.bed, bedPlans);
  });

  const bedsByField = beds.reduce<Record<number, Bed[]>>((accumulator, bed) => {
    const fieldId = bed.field;
    accumulator[fieldId] = accumulator[fieldId] ?? [];
    accumulator[fieldId].push(bed);
    return accumulator;
  }, {});

  const fieldsByLocation = fields.reduce<Record<number, Field[]>>((accumulator, field) => {
    const locationId = field.location;
    accumulator[locationId] = accumulator[locationId] ?? [];
    accumulator[locationId].push(field);
    return accumulator;
  }, {});

  locations.forEach((location) => {
    const locationId = location.id;
    if (!locationId) {
      return;
    }

    const locationFields = fieldsByLocation[locationId] ?? [];
    locationFields.forEach((field) => {
      const fieldId = field.id;
      if (!fieldId) {
        return;
      }

      const fieldBeds = bedsByField[fieldId] ?? [];
      fieldBeds.forEach((bed) => {
        const bedId = bed.id;
        if (!bedId) {
          return;
        }

        const bedPlans = plansByBed.get(bedId) ?? [];

        if (bedPlans.length === 0) {
          return;
        }

        candidates.push({
          id: `bed-${bedId}`,
          tasks: buildOccupancyTasks(bedPlans, crops, labels, 'flat'),
          locationId,
          fieldId,
          bedId,
          locationName: location.name,
          fieldName: field.name,
          bedName: bed.name,
          area: bed.area_sqm ? Number(bed.area_sqm) : undefined,
        });
      });
    });
  });

  const usedLocationCount = new Set(candidates.map((candidate) => candidate.locationId))
    .size;
  const includeLocationInHierarchy = usedLocationCount > 1;

  return candidates.map((candidate) => {
    const hierarchyPath = includeLocationInHierarchy
      ? [candidate.locationName, candidate.fieldName, candidate.bedName]
      : [candidate.fieldName, candidate.bedName];
    const hierarchyLabel = hierarchyPath.join(' / ');

    return {
      id: candidate.id,
      name: hierarchyLabel,
      description: hierarchyLabel,
      hierarchyPath,
      tasks: candidate.tasks,
      locationId: candidate.locationId,
      fieldId: candidate.fieldId,
      bedId: candidate.bedId,
      area: candidate.area,
    };
  });
}

export type OccupancyHierarchyNodeType = 'location' | 'field' | 'bed' | 'individual';

/**
 * A single row of the Standort -> Parzelle -> Beet tree, built as a flat
 * list with parent references (see frontend/src/components/hierarchy/utils/treeRows.ts
 * for the generic flatten/expand logic this feeds into) rather than the
 * older hierarchyPath breadcrumb-per-leaf convention.
 */
export interface OccupancyHierarchyNode {
  id: string;
  parentId: string | null;
  type: OccupancyHierarchyNodeType;
  name: string;
  locationId: number;
  fieldId?: number;
  bedId?: number;
  tasks: GanttTask[];
  area?: number;
  /** Total descendant bed count (1 for bed nodes themselves). */
  bedCount: number;
  /** Descendant beds that have at least one planting plan. */
  occupiedBedCount: number;
  /** Descendant planting plan count (growth tasks only, harvest duplicates excluded). */
  planCount: number;
}

/**
 * Builds the full Standort -> Parzelle -> Beet tree for the occupancy
 * calendar, including beds without any planting plan (unlike
 * buildFieldOccupancyTaskGroups, which only emits occupied beds as flat
 * rows). Location and Field are always their own nodes, regardless of
 * count, so the tree structure is consistent rather than collapsing a
 * single location the way the old hierarchyPath label did.
 */
export function buildFieldOccupancyHierarchy({
  locations,
  fields,
  beds,
  plantingPlans,
  crops,
  labels,
}: BuildTaskGroupsArgs): OccupancyHierarchyNode[] {
  if (!locations.length) {
    return [];
  }

  const plansByBed = new Map<number, ScheduledPlantingPlan[]>();
  const individualPlansByParent = new Map<string, ScheduledPlantingPlan[]>();
  for (const plan of plantingPlans) {
    if (isScheduledPlantingPlan(plan)) {
      const bedPlans = plansByBed.get(plan.bed) ?? [];
      bedPlans.push(plan);
      plansByBed.set(plan.bed, bedPlans);
    } else if (hasScheduledDates(plan)) {
      const parent = plan.site != null ? `location-${plan.site}` : plan.parcel != null ? `field-${plan.parcel}` : null;
      if (!parent) continue;
      const plans = individualPlansByParent.get(parent) ?? [];
      plans.push(plan);
      individualPlansByParent.set(parent, plans);
    }
  }

  const bedsByField = beds.reduce<Record<number, Bed[]>>((accumulator, bed) => {
    const fieldId = bed.field;
    accumulator[fieldId] = accumulator[fieldId] ?? [];
    accumulator[fieldId].push(bed);
    return accumulator;
  }, {});

  const fieldsByLocation = fields.reduce<Record<number, Field[]>>((accumulator, field) => {
    const locationId = field.location;
    accumulator[locationId] = accumulator[locationId] ?? [];
    accumulator[locationId].push(field);
    return accumulator;
  }, {});

  const nodes: OccupancyHierarchyNode[] = [];
  const addIndividualRow = (parent: OccupancyHierarchyNode) => {
    const plans = individualPlansByParent.get(parent.id) ?? [];
    if (!plans.length) return 0;
    nodes.push({
      id: parent.fieldId === undefined ? `individual-location-${parent.locationId}` : `individual-${parent.fieldId}`,
      parentId: parent.id, type: 'individual', name: labels.individualPlants ?? parent.name,
      locationId: parent.locationId, fieldId: parent.fieldId,
      tasks: buildOccupancyTasks(plans, crops, labels, 'tree'),
      bedCount: 0, occupiedBedCount: 0, planCount: plans.length,
    });
    parent.planCount += plans.length;
    return plans.length;
  };

  locations.forEach((location) => {
    const locationId = location.id;
    if (!locationId) {
      return;
    }

    const locationNodeId = `location-${locationId}`;
    const locationNode: OccupancyHierarchyNode = {
      id: locationNodeId,
      parentId: null,
      type: 'location',
      name: location.name,
      locationId,
      tasks: [],
      bedCount: 0,
      occupiedBedCount: 0,
      planCount: 0,
    };
    nodes.push(locationNode);
    addIndividualRow(locationNode);

    const locationFields = fieldsByLocation[locationId] ?? [];
    locationFields.forEach((field) => {
      const fieldId = field.id;
      if (!fieldId) {
        return;
      }

      const fieldNodeId = `field-${fieldId}`;
      const fieldNode: OccupancyHierarchyNode = {
        id: fieldNodeId,
        parentId: locationNodeId,
        type: 'field',
        name: field.name,
        locationId,
        fieldId,
        tasks: [],
        bedCount: 0,
        occupiedBedCount: 0,
        planCount: 0,
      };
      nodes.push(fieldNode);

      locationNode.planCount += addIndividualRow(fieldNode);

      const fieldBeds = bedsByField[fieldId] ?? [];
      fieldBeds.forEach((bed) => {
        const bedId = bed.id;
        if (!bedId) {
          return;
        }

        const bedPlans = plansByBed.get(bedId) ?? [];
        const tasks = buildOccupancyTasks(bedPlans, crops, labels, 'tree');
        const isOccupied = bedPlans.length > 0;

        nodes.push({
          id: `bed-${bedId}`,
          parentId: fieldNodeId,
          type: 'bed',
          name: bed.name,
          locationId,
          fieldId,
          bedId,
          tasks,
          area: bed.area_sqm ? Number(bed.area_sqm) : undefined,
          bedCount: 1,
          occupiedBedCount: isOccupied ? 1 : 0,
          planCount: bedPlans.length,
        });

        fieldNode.bedCount += 1;
        fieldNode.occupiedBedCount += isOccupied ? 1 : 0;
        fieldNode.planCount += bedPlans.length;
        locationNode.bedCount += 1;
        locationNode.occupiedBedCount += isOccupied ? 1 : 0;
        locationNode.planCount += bedPlans.length;
      });
    });
  });

  return nodes;
}

export function buildSeedlingTaskGroups({
  plantingPlans,
  crops,
  labels,
}: BuildTaskGroupsArgs): GanttTaskGroup[] {
  if (!plantingPlans.length) {
    return [];
  }

  const cropById = buildCropById(crops);

  const groupsByCrop = new Map<string, GanttTaskGroup>();
  const aggregatedTasksByKey = new Map<string, GanttTask>();

  plantingPlans.forEach((plan) => {
    const preCultivation = getPlanPreCultivationDates(plan, cropById);
    if (!preCultivation) {
      return;
    }
    const { propagationStartDate, transplantDate, propagationDurationDays } = preCultivation;
    const crop = plan.crop ? cropById.get(plan.crop) : undefined;

    const cropDisplayName = getPlanCropDisplayName(plan);
    const cropLabel = getSeedlingCropLabel(plan, crop, labels.unknownCropName);
    const groupId = `crop-${plan.crop}`;
    const group = groupsByCrop.get(groupId) ?? {
      id: groupId,
      name: cropLabel,
      tasks: [],
    };
    const aggregateKey = [
      plan.crop,
      formatIsoDate(propagationStartDate),
      formatIsoDate(transplantDate),
    ].join('|');
    const plantsCount = typeof plan.plants_count === 'number' ? plan.plants_count : null;
    const existingTask = aggregatedTasksByKey.get(aggregateKey);

    if (existingTask) {
      existingTask.plantingPlanCount = (existingTask.plantingPlanCount ?? 0) + 1;
      if (typeof plantsCount === 'number') {
        existingTask.plantsCount = (existingTask.plantsCount ?? 0) + plantsCount;
      }
      return;
    }

    const task: GanttTask = {
      id: `seedling-${plan.crop}-${formatIsoDate(propagationStartDate)}-${formatIsoDate(transplantDate)}`,
      name: cropLabel,
      startDate: propagationStartDate,
      endDate: transplantDate,
      color: getCropColor(crops, plan.crop, cropLabel, plan.crop_display_color),
      percent: 100,
      plantingPlanId: plan.id,
      cropName: cropDisplayName || crop?.name || cropLabel,
      cropVariety: crop?.variety || plan.crop_variety || undefined,
      propagationStartDate,
      propagationDurationDays,
      transplantDate,
      plantsCount,
      plantingPlanCount: 1,
    };

    group.tasks.push(task);
    aggregatedTasksByKey.set(aggregateKey, task);
    groupsByCrop.set(groupId, group);
  });

  return [...groupsByCrop.values()]
    .map((group) => ({
      ...group,
      tasks: [...group.tasks].sort((left, right) => left.startDate.getTime() - right.startDate.getTime()),
    }))
    .sort((left, right) => left.name.localeCompare(right.name, 'de'));
}
