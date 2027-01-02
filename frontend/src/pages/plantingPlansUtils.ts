import type {
  Bed, Crop, CultivationType, Field, PlanCultivationType, PlantingPlan, PlantingPlanActualDates,
} from '../api/types';
import type { EditableRow } from '../components/data-grid/types';
import type { PlanningType } from '../crops/siteHealth';
import { findSpeciesCrop } from '../crops/cropHierarchy';
import { getEffectiveCropValue } from '../crops/varietyValueSource';
import { ACTUAL_DATE_FIELDS } from '../planting-plans/plantingPlanActualDates';
import type { Measurements } from '../utils/measurements';
import { parseLocalizedNumber } from '../utils/numberLocalization';

export const AREA_LABEL_SEPARATOR = ' | ';

export const CROP_COLUMN_MAX_WIDTH = 240;
const UNIT_NON_BREAKING_SPACE = '\u00a0';

export const toNumericValue = (value: unknown): number | null => {
  if (typeof value === 'number') return Number.isNaN(value) ? null : value;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    return Number.isNaN(parsed) ? null : parsed;
  }
  return null;
};

const METRIC_TWO_DECIMALS = { minimumFractionDigits: 2, maximumFractionDigits: 2 } as const;

/** An area in m² with its unit, in the units of the project. */
export const formatPlanArea = (areaSqm: number, { number, unit }: Measurements): string =>
  `${number(areaSqm, 'area', METRIC_TWO_DECIMALS)}${UNIT_NON_BREAKING_SPACE}${unit('area')}`;

/** Bed metres (or bed feet) with their unit; `assumed` marks a project-default width with ≈. */
export const formatBedMetres = (metres: number, { number, unit }: Measurements, assumed: boolean): string =>
  `${assumed ? '≈ ' : ''}${number(metres, 'length', METRIC_TWO_DECIMALS)}${UNIT_NON_BREAKING_SPACE}${unit('length')}`;

export const buildBedDisplayLabel = (
  locationName: string | null | undefined,
  fieldName: string | null | undefined,
  bedName: string | null | undefined,
  areaSqm: number | null,
  includeLocation: boolean,
  measurements: Measurements,
): string => {
  const normalizedLocationName = (locationName ?? '').trim();
  const normalizedBedName = (bedName ?? '').trim();
  const normalizedFieldName = (fieldName ?? '').trim();
  const combinedName = [
    includeLocation ? normalizedLocationName : '',
    normalizedFieldName,
    normalizedBedName,
  ]
    .filter((part) => part.length > 0)
    .join(AREA_LABEL_SEPARATOR);

  if (!combinedName) return '—';
  if (areaSqm === null) return combinedName;
  return `${combinedName} (${formatPlanArea(areaSqm, measurements)})`;
};

/**
 * Cultivation types a plan of `crop` may use. The crop restricts direct
 * sowing and transplanting; bought-in plants are a way of transplanting, so
 * they are allowed exactly when transplanting is.
 */
export function getAllowedCultivationTypesForCrop(
  crop?: Crop | null,
): PlanCultivationType[] {
  const cultivationTypes = getEffectiveCropValue(crop, 'cultivation_types');
  const cultivationType = getEffectiveCropValue(crop, 'cultivation_type');
  const cropTypes = (
    cultivationTypes?.length
      ? cultivationTypes
      : cultivationType
        ? [cultivationType]
        : []
  ).filter(
    (value): value is CultivationType =>
      value === 'pre_cultivation' || value === 'direct_sowing',
  );
  const allowedValues: CultivationType[] = cropTypes.length > 0
    ? cropTypes
    : ['direct_sowing', 'pre_cultivation'];

  return allowedValues.includes('pre_cultivation')
    ? [...allowedValues, 'purchased_transplant']
    : allowedValues;
}

/** Defaults shared by Graphic's crop picker and its individual position editor. */
export function individualCropDefaults(cropId: number, crops: readonly Crop[]) {
  const crop = crops.find(item => item.id === cropId);
  const general = findSpeciesCrop(crop, crops) ?? undefined;
  const allowed = getAllowedCultivationTypesForCrop(crop);
  return {
    crop: cropId,
    canopy: crop?.estimated_canopy_diameter_m ?? general?.estimated_canopy_diameter_m,
    cultivation: allowed.includes('purchased_transplant') ? 'purchased_transplant' as const : allowed[0],
  };
}

export function normalizeCultivationType(
  value: unknown,
): PlanCultivationType | undefined {
  if (value === 'pre_cultivation' || value === 'direct_sowing' || value === 'purchased_transplant') {
    return value;
  }
  return undefined;
}

/**
 * The type a new plan has with `crop` (#3311): the picked one if the crop allows
 * it, else the crop's default, else none without a crop.
 */
export function cultivationForNewPlan(
  crop: Crop | null | undefined, picked?: PlanCultivationType,
): Pick<MobileCreateFormState, 'cultivation_type' | 'picked_cultivation_type'> {
  const allowed = getAllowedCultivationTypesForCrop(crop);
  if (picked && (!crop || allowed.includes(picked))) {
    return { cultivation_type: picked, picked_cultivation_type: picked };
  }
  const stored = normalizeCultivationType(getEffectiveCropValue(crop, 'cultivation_type'));
  const fallback = allowed.includes('pre_cultivation') ? 'pre_cultivation' : allowed[0];
  const cropDefault = stored && allowed.includes(stored) ? stored : fallback;
  return { cultivation_type: crop ? cropDefault : '', picked_cultivation_type: undefined };
}

export function resolveCultivationTypeForAllowedOptions(
  allowedTypes: PlanCultivationType[],
  currentValue?: unknown,
): PlanCultivationType | '' {
  const normalizedCurrent = normalizeCultivationType(currentValue);
  if (normalizedCurrent && allowedTypes.includes(normalizedCurrent)) {
    return normalizedCurrent;
  }
  if (allowedTypes.length === 1) {
    return allowedTypes[0];
  }
  return '';
}


// ---------------------------------------------------------------------------
// Row/selection helpers extracted verbatim from pages/PlantingPlans.tsx
// ---------------------------------------------------------------------------

export interface PlantingPlanRow extends PlantingPlan, EditableRow {
  id: number;
  isNew?: boolean;
  location_id?: number;
  field_id?: number;
  area_m2?: number;
  plants_count?: number | null; // UI-only derived field
  /** The crop and planning type as last saved; an open edit keeps them while the crop changes (#3227). */
  saved_crop?: PlantingPlan['crop'];
  saved_planning_type?: PlantingPlan['planning_type'];
  /** The bed and planting date `bed_width_m` answers for; after a change the bed's history does (#2362). */
  bed_width_bed_id?: number | null;
  bed_width_date?: string | null;
  note_attachment_count?: number;
  generatedPositions?: import('../api/types').StemCoordinates[];
  /**
   * An actual field start a row carries until it is saved as its own activity date: entered in
   * Actual or Combined mode on a new row (#2371), or taken over from a rejected planned date (#2772).
   */
  actual_field_start_draft?: string | null;
  /** A stored future actual date that "Use as planned date" empties with the next save (#3205). */
  actual_date_clear_draft?: keyof PlantingPlanActualDates;
  /** The row's propagation start was moved by that button, so the next save sends it. */
  propagation_start_moved_draft?: boolean;
}

type SupplementalPlannedDates = Pick<
  PlantingPlan, 'planned_propagation_start_date' | 'planned_sowing_date'
>;

export const clearSupplementalPlannedDates: SupplementalPlannedDates = {
  planned_propagation_start_date: undefined,
  planned_sowing_date: undefined,
};

export function getSupplementalPlannedDates(plan: SupplementalPlannedDates): SupplementalPlannedDates {
  return {
    planned_propagation_start_date: plan.planned_propagation_start_date,
    planned_sowing_date: plan.planned_sowing_date,
  };
}

export interface MobileCreateFormState extends SupplementalPlannedDates {
  crop: string;
  bed: string;
  cultivation_type: PlanCultivationType | "";
  /** The type a new plan's user chose; absent while it follows the crop (#3311). */
  picked_cultivation_type?: PlanCultivationType;
  /** Id of one of the crop's growing methods, or blank for none (#2912). */
  growing_method?: string;
  /** Blank follows the crop's default planning type (#2395). */
  planning_type?: PlanningType | "";
  /** German-formatted date, using explicit propagation timing when available. */
  sowing_date: string;
  planting_date: string;
  /** The entered start of harvest (#3212); absent while it follows from the planting date. */
  harvest_date?: string;
  /** The plan's fixed harvest start is to be calculated again on save (#3371). */
  releases_harvest_date?: boolean;
  area_m2: string;
  plants_count: string;
  notes: string;
  /**
   * The planting date field holds the actual date of the field start instead of a
   * planned one: a planned date the season rejected was taken over as recorded (#2772).
   */
  records_actual_start?: boolean;
}


export const toDateKey = (value: unknown): number | null => {
  const buildDateKey = (year: number, month: number, day: number): number | null => {
    const date = new Date(Date.UTC(year, month - 1, day));
    if (
      date.getUTCFullYear() !== year ||
      date.getUTCMonth() !== month - 1 ||
      date.getUTCDate() !== day
    ) {
      return null;
    }
    return date.getTime();
  };
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return Date.UTC(value.getFullYear(), value.getMonth(), value.getDate());
  }
  if (typeof value !== "string") {
    return null;
  }
  const trimmed = value.trim();
  const isoMatch = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(trimmed);
  if (isoMatch) {
    const [, year, month, day] = isoMatch;
    return buildDateKey(Number(year), Number(month), Number(day));
  }
  const germanMatch = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/.exec(trimmed);
  if (germanMatch) {
    const [, day, month, year] = germanMatch;
    return buildDateKey(Number(year), Number(month), Number(day));
  }
  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) {
    return null;
  }
  return Date.UTC(parsed.getFullYear(), parsed.getMonth(), parsed.getDate());
};

export const toAreaNumericValue = (value: unknown, locale: string): number | null => {
  const directNumeric = toNumericValue(value);
  if (directNumeric !== null) {
    return directNumeric;
  }
  if (typeof value !== "string") {
    return null;
  }
  const normalized = value
    .replace("m²", "")
    .replace(/\s+/g, " ")
    .trim();
  if (normalized.length === 0) {
    return null;
  }
  const localized = parseLocalizedNumber(normalized, locale);
  return localized === null ? null : localized;
};

export const isAutoAreaRequest = (value: unknown, maxKeyword: string): boolean => {
  if (value === null || value === undefined) {
    return true;
  }
  if (typeof value !== "string") {
    return false;
  }
  const normalized = value.trim().toLowerCase();
  return normalized === "" || normalized === maxKeyword.trim().toLowerCase() || normalized === "maximum";
};

export const toOptionalString = (value: unknown): string | undefined =>
  typeof value === "string" ? value : undefined;

export const toOptionalNumber = (value: unknown): number | undefined => {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === "string" && /^\d+$/.test(value.trim())) {
    return Number(value.trim());
  }
  return undefined;
};

export interface HierarchySelectionRow {
  location_id?: number;
  field_id?: number;
  bed?: number | string | null;
}

export const normalizeSelectionAfterLocationChange = (
  row: HierarchySelectionRow,
  nextLocationId: number,
  fields: Field[],
  beds: Bed[],
): HierarchySelectionRow => {
  const selectedField =
    typeof row.field_id === "number"
      ? fields.find((field) => field.id === row.field_id)
      : undefined;
  const nextFieldId =
    selectedField && selectedField.location === nextLocationId
      ? selectedField.id
      : undefined;

  const selectedBed =
    typeof row.bed === "number"
      ? beds.find((bed) => bed.id === row.bed)
      : undefined;
  const selectedBedField =
    selectedBed && typeof selectedBed.field === "number"
      ? fields.find((field) => field.id === selectedBed.field)
      : undefined;
  const nextBedId =
    selectedBed &&
    selectedBedField &&
    selectedBedField.location === nextLocationId &&
    (!nextFieldId || selectedBed.field === nextFieldId)
      ? selectedBed.id
      : 0;

  return {
    ...row,
    location_id: nextLocationId,
    field_id: nextFieldId,
    bed: nextBedId,
  };
};

export const normalizeSelectionAfterFieldChange = (
  row: HierarchySelectionRow,
  nextFieldId: number,
  fields: Field[],
  beds: Bed[],
): HierarchySelectionRow => {
  const selectedField = fields.find((field) => field.id === nextFieldId);
  const selectedBed =
    typeof row.bed === "number"
      ? beds.find((bed) => bed.id === row.bed)
      : undefined;
  const nextBedId =
    selectedBed && selectedBed.field === nextFieldId ? selectedBed.id : 0;

  return {
    ...row,
    location_id: selectedField?.location ?? row.location_id,
    field_id: nextFieldId,
    bed: nextBedId,
  };
};

export const normalizeSelectionAfterBedChange = (
  row: HierarchySelectionRow,
  nextBedId: number,
  fields: Field[],
  beds: Bed[],
): HierarchySelectionRow => {
  const selectedBed = beds.find((bed) => bed.id === nextBedId);
  const selectedField = selectedBed
    ? fields.find((field) => field.id === selectedBed.field)
    : undefined;
  return {
    ...row,
    location_id: selectedField?.location ?? row.location_id,
    field_id: selectedBed?.field ?? row.field_id,
    bed: nextBedId,
  };
};


export const resolveBedCellValue = (
  value: unknown,
  row: HierarchySelectionRow,
): number => {
  const cellBedId = toNumericValue(value);
  if (cellBedId !== null) {
    return cellBedId;
  }

  const rowBedId = toNumericValue(row.bed);
  return rowBedId ?? 0;
};

/** The explicit planning type of a mobile plan form; blank lets the backend apply the crop's default. */
export const mobilePlanningTypeChange = (
  form: Pick<MobileCreateFormState, "planning_type">,
): { planning_type?: PlanningType } => (form.planning_type ? { planning_type: form.planning_type } : {});

export const createEmptyMobileCreateForm = (): MobileCreateFormState => ({
  crop: "",
  bed: "",
  cultivation_type: "",
  sowing_date: "",
  planting_date: "",
  area_m2: "",
  plants_count: "",
  notes: "",
});

export const getVisibleMobileRows = (
  rows: PlantingPlanRow[],
): PlantingPlanRow[] => rows.filter((row) => !row.isNew);

const hasPositiveId = (value: unknown): boolean =>
  typeof value === "number" && value > 0;

const hasEnteredValue = (value: unknown): boolean => {
  if (value === null || value === undefined) {
    return false;
  }
  if (typeof value === "string") {
    return value.trim().length > 0;
  }
  if (typeof value === "number") {
    return Number.isFinite(value);
  }
  return true;
};

export const isEmptyNewPlantingPlanRow = (row: PlantingPlanRow): boolean =>
  !hasPositiveId(row.crop) &&
  !hasPositiveId(row.bed) &&
  !hasPositiveId(row.location_id) &&
  !hasPositiveId(row.field_id) &&
  !hasEnteredValue(row.cultivation_type) &&
  !hasEnteredValue(row.planting_date) &&
  !hasEnteredValue(row.harvest_date) &&
  !hasEnteredValue(row.actual_field_start_draft) &&
  !hasEnteredValue(row.quantity) &&
  !hasEnteredValue(row.area_m2) &&
  !hasEnteredValue(row.plants_count) &&
  !hasEnteredValue(row.notes);

export const areRowsSemanticallyEqual = (
  previousRows: PlantingPlanRow[],
  nextRows: PlantingPlanRow[],
): boolean => {
  if (previousRows.length !== nextRows.length) {
    return false;
  }

  return previousRows.every((previousRow, index) => {
    const nextRow = nextRows[index];
    return (
      previousRow.id === nextRow.id &&
      previousRow.bed === nextRow.bed &&
      previousRow.area_m2 === nextRow.area_m2 &&
      previousRow.plants_count === nextRow.plants_count &&
      (previousRow.row_count ?? null) === (nextRow.row_count ?? null) &&
      previousRow.notes === nextRow.notes &&
      previousRow.note_attachment_count === nextRow.note_attachment_count &&
      previousRow.crop === nextRow.crop &&
      previousRow.season === nextRow.season &&
      previousRow.carried_over === nextRow.carried_over &&
      previousRow.can_edit_documentation === nextRow.can_edit_documentation &&
      previousRow.origin_season_label === nextRow.origin_season_label &&
      previousRow.cultivation_type === nextRow.cultivation_type &&
      (previousRow.growing_method ?? null) === (nextRow.growing_method ?? null) &&
      previousRow.planting_date === nextRow.planting_date &&
      previousRow.planned_propagation_start_date === nextRow.planned_propagation_start_date &&
      previousRow.planned_sowing_date === nextRow.planned_sowing_date &&
      previousRow.harvest_date === nextRow.harvest_date &&
      previousRow.harvest_end_date === nextRow.harvest_end_date &&
      Object.values(ACTUAL_DATE_FIELDS).every(field => previousRow[field] === nextRow[field]) &&
      // The rotation check is recomputed server-side on every save (also of
      // other plans on the bed), so a reload can change only these.
      previousRow.rotation_status === nextRow.rotation_status &&
      previousRow.rotation_conflict_accepted_at === nextRow.rotation_conflict_accepted_at &&
      JSON.stringify(previousRow.rotation_findings) === JSON.stringify(nextRow.rotation_findings) &&
      previousRow.crop_loss_count === nextRow.crop_loss_count &&
      JSON.stringify(previousRow.expected_harvest) === JSON.stringify(nextRow.expected_harvest) &&
      JSON.stringify(previousRow.actual_harvest) === JSON.stringify(nextRow.actual_harvest)
    );
  });
};

export const buildMobileCreateForm = (
  prefill?: { cropId?: number | null; bedId?: number | null },
  crop?: Crop,
): MobileCreateFormState => {
  const baseForm = createEmptyMobileCreateForm();

  return {
    ...baseForm,
    crop:
      typeof prefill?.cropId === "number" ? String(prefill.cropId) : "",
    bed: typeof prefill?.bedId === "number" ? String(prefill.bedId) : "",
    ...cultivationForNewPlan(crop),
  };
};

/** A row's date value (Date, ISO or German text) as an ISO date, or null. */
export const toPlanIsoDate = (value: unknown): string | null => {
  const key = toDateKey(value);
  return key === null ? null : new Date(key).toISOString().slice(0, 10);
};

/**
 * ISO date a plan stops occupying its bed: its harvest end, else its harvest
 * start. Null when neither is known or when it lies before the planting date
 * (stale after a date edit); the backend then derives the end from the
 * crop's timing. The bed options and the save check both use this, so they
 * ask the shared capacity rule about the same period.
 */
export const getPlanOccupancyEndIso = (
  row: { planting_date?: unknown; clearing_date?: unknown; harvest_end_date?: unknown; harvest_date?: unknown },
): string | null => {
  const end = toPlanIsoDate(row.clearing_date) ?? toPlanIsoDate(row.harvest_end_date) ?? toPlanIsoDate(row.harvest_date);
  const start = toPlanIsoDate(row.planting_date);
  return end && start && end < start ? null : end;
};

export type SeasonOccupancyStatus = 'only' | 'starts' | 'continues' | 'ends';

/** A plan of a later season shown here because its recorded field start lies earlier (#2371). */
export function hasEarlyRecordedOccupancy(plan: Pick<
  PlantingPlan, 'carried_over' | 'planting_date' | 'seasonal_harvest' | 'operational_start_date'
> & { planned_planting_date?: string | null }): boolean {
  const planned = plan.planned_planting_date !== undefined ? plan.planned_planting_date : plan.planting_date;
  const actualStart = plan.operational_start_date ?? plan.seasonal_harvest?.occupancy_start_date;
  return Boolean(plan.carried_over && planned && actualStart && actualStart < planned);
}

export function getSeasonOccupancyStatus(
  plantingDate: string, endDate: string, season: { minDate: string; maxDate: string },
): SeasonOccupancyStatus | null {
  if (plantingDate > season.maxDate || endDate < season.minDate) return null;
  const startsHere = plantingDate >= season.minDate;
  const endsHere = endDate <= season.maxDate;
  if (startsHere) return endsHere ? 'only' : 'starts';
  return endsHere ? 'ends' : 'continues';
}
