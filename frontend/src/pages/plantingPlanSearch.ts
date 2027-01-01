/**
 * Search, filter and sort rules for the planting-plan page. The desktop grid
 * and the mobile card list both go through these functions (via
 * `usePlantingPlanSearch`), so the same input always yields the same hits.
 * The rules are specified in `docs/search.md`.
 */
import { buildSearchText, normalizeSearchText } from '../search/searchText';
import type { PlantingPattern } from '../planting-plans/plantingPattern';
import { formatCalendarDate } from '../utils/dateFormat';

export const PLANTING_PLAN_SORT_KEYS = [
  'plantingDateAsc',
  'plantingDateDesc',
  'cropAsc',
  'harvestStartAsc',
] as const;

export type PlantingPlanSortKey = (typeof PLANTING_PLAN_SORT_KEYS)[number];

/** Matches the desktop grid's default sort (planting date, ascending). */
export const DEFAULT_PLANTING_PLAN_SORT: PlantingPlanSortKey = 'plantingDateAsc';

/** The plan dates that can be filtered by month. */
export const DATE_FILTER_FIELDS = ['plantingDate', 'harvestStartDate', 'harvestEndDate'] as const;

export type DateFilterField = (typeof DATE_FILTER_FIELDS)[number];

/** Months 1–12; `null` leaves that end of the range open. */
export interface MonthRange {
  from: number | null;
  to: number | null;
}

const OPEN_MONTH_RANGE: MonthRange = { from: null, to: null };

/** Crop rotation statuses the "Fruchtfolge" filter offers (see docs/crop-rotation.md). */
export const ROTATION_FILTER_STATUSES = ['conflict', 'accepted', 'info'] as const;

export type RotationFilterStatus = (typeof ROTATION_FILTER_STATUSES)[number];

/** Bed-occupancy cases the "Belegung" filter offers (see docs/bed-occupancy.md). */
export const OCCUPANCY_FILTER_OPTIONS = ['harvestOverlap', 'continued'] as const;

export type OccupancyFilterOption = (typeof OCCUPANCY_FILTER_OPTIONS)[number];

/** Timing-window hints the "Zeiträume" filter offers (see docs/timing-windows.md). */
export const TIMING_FILTER_OPTIONS = ['outsideWindow'] as const;

export type TimingFilterOption = (typeof TIMING_FILTER_OPTIONS)[number];

export interface PlantingPlanFilters {
  locationIds: number[];
  fieldIds: number[];
  cultivationTypes: string[];
  /** Normalized Kultur names, so every Sorte of a Kultur is covered. */
  cropKeys: string[];
  /** Kept in memory only. */
  plantingPatterns: PlantingPattern[];
  /** Kept in memory only, never carried across a season switch. */
  rotationStatuses: RotationFilterStatus[];
  /** Kept in memory only, like the rotation filter. */
  occupancy: OccupancyFilterOption[];
  /** Kept in memory only, like the rotation filter. */
  timing: TimingFilterOption[];
  monthRanges: Record<DateFilterField, MonthRange>;
}

export const EMPTY_PLANTING_PLAN_FILTERS: PlantingPlanFilters = {
  locationIds: [],
  fieldIds: [],
  cultivationTypes: [],
  cropKeys: [],
  plantingPatterns: [],
  rotationStatuses: [],
  occupancy: [],
  timing: [],
  monthRanges: {
    plantingDate: OPEN_MONTH_RANGE,
    harvestStartDate: OPEN_MONTH_RANGE,
    harvestEndDate: OPEN_MONTH_RANGE,
  },
};

export type PlantingPlanFilterGroup =
  | 'location'
  | 'field'
  | 'cultivationType'
  | 'crop'
  | 'plantingPattern'
  | 'rotation'
  | 'occupancy'
  | 'timing'
  | DateFilterField;

export const isMonthRangeActive = (range: MonthRange): boolean => range.from !== null || range.to !== null;

export function withMonthRange(
  filters: PlantingPlanFilters,
  field: DateFilterField,
  range: MonthRange,
): PlantingPlanFilters {
  return { ...filters, monthRanges: { ...filters.monthRanges, [field]: range } };
}

/** The display texts and filter keys of one plan, resolved by the page. */
export interface PlantingPlanSearchRecordInput {
  id: number;
  /** Visible crop label, "Kultur (Sorte)". */
  cropLabel: string;
  /** Kultur name without the Sorte; the crop filter groups by it. */
  cropName: string;
  /** Names of the linked crop species (translations, synonyms, regional names). */
  cropSynonyms: readonly string[];
  cultivationType: string;
  /** Full label; filter options and the searched text use it. */
  cultivationTypeLabel: string;
  /** Compact label the table cell shows; searched too. Omitted when equal. */
  cultivationTypeShortLabel?: string;
  locationId: number | null;
  locationName: string;
  fieldId: number | null;
  fieldName: string;
  bedName: string;
  plantingPattern?: PlantingPattern | null;
  /** Plain notes text (markdown stripped). */
  notesText: string;
  /** ISO `YYYY-MM-DD` or null. */
  plantingDate: string | null;
  /** Derived (planting date minus the crop's propagation duration); null if not computable. */
  sowingDate: string | null;
  harvestDate: string | null;
  harvestEndDate: string | null;
  /** The plan's crop rotation status; null for drafts. */
  rotationStatus?: string | null;
  /** Whether the plan is a previous or follow-up crop in an allowed harvest overlap. */
  hasHarvestOverlap?: boolean;
  carriedOver?: boolean;
  /** Whether a plan date lies outside the crop's timing windows. */
  hasTimingWindowFinding?: boolean;
  /** Date language the dates are shown in (`useDateLanguage`); the active one by default. */
  dateLanguage?: string;
}

export interface PlantingPlanSearchRecord extends PlantingPlanSearchRecordInput {
  cropKey: string;
  normalizedVisibleTexts: string[];
  normalizedNotes: string;
  normalizedSynonyms: Array<{ name: string; normalized: string }>;
}

export interface PlantingPlanMatch {
  matches: boolean;
  /** The species name a query term only matched through, if any. */
  synonym: string | null;
  notesMatched: boolean;
}

/**
 * The forms a date can be searched in: as the table and the date editor show it
 * in the UI language, plus `d.M.yyyy`, `dd.MM.yyyy` and ISO `yyyy-MM-dd` in
 * every language, so "18.2.", "18.02." and "2026-02" find 18 February 2026.
 */
export function buildDateSearchTexts(isoDate: string | null, language?: string): string[] {
  const match = isoDate ? /^(\d{4})-(\d{2})-(\d{2})/.exec(isoDate) : null;
  if (!match) {
    return [];
  }
  const [date, year, month, day] = match;
  return [...new Set([
    formatCalendarDate(date, { language }),
    formatCalendarDate(date, { language, padded: true }),
    `${Number(day)}.${Number(month)}.${year}`,
    `${day}.${month}.${year}`,
    date,
  ])];
}

const NO_MATCH: PlantingPlanMatch = { matches: false, synonym: null, notesMatched: false };
const PLAIN_MATCH: PlantingPlanMatch = { matches: true, synonym: null, notesMatched: false };

export function createPlantingPlanSearchRecord(input: PlantingPlanSearchRecordInput): PlantingPlanSearchRecord {
  const cropKey = normalizeSearchText(input.cropName.trim());
  const normalizedCropLabel = normalizeSearchText(input.cropLabel);
  const seenSynonyms = new Set<string>();
  const normalizedSynonyms: Array<{ name: string; normalized: string }> = [];
  for (const name of input.cropSynonyms) {
    const normalized = normalizeSearchText(name);
    // A species name the crop is already shown under is not a synonym hit.
    if (!normalized || normalized === cropKey || normalized === normalizedCropLabel || seenSynonyms.has(normalized)) {
      continue;
    }
    seenSynonyms.add(normalized);
    normalizedSynonyms.push({ name, normalized: buildSearchText(name) });
  }
  return {
    ...input,
    cropKey,
    normalizedVisibleTexts: [
      input.cropLabel,
      input.cultivationTypeLabel,
      input.cultivationTypeShortLabel ?? '',
      input.locationName,
      input.fieldName,
      input.bedName,
      ...buildDateSearchTexts(input.plantingDate, input.dateLanguage),
      ...buildDateSearchTexts(input.sowingDate, input.dateLanguage),
      ...buildDateSearchTexts(input.harvestDate, input.dateLanguage),
      ...buildDateSearchTexts(input.harvestEndDate, input.dateLanguage),
    ]
      .filter((text) => text.length > 0)
      .map(buildSearchText),
    normalizedNotes: buildSearchText(input.notesText),
    normalizedSynonyms,
  };
}

const getMonth = (isoDate: string | null): number | null => {
  const month = isoDate ? Number(isoDate.slice(5, 7)) : NaN;
  return Number.isInteger(month) && month >= 1 && month <= 12 ? month : null;
};

/** Whether `month` lies in the period; a period with from > to wraps the year end. */
export function isMonthInPeriod(month: number, from: number | null, to: number | null): boolean {
  if (from !== null && to !== null) {
    return from <= to ? month >= from && month <= to : month >= from || month <= to;
  }
  if (from !== null) {
    return month >= from;
  }
  if (to !== null) {
    return month <= to;
  }
  return true;
}

const DATE_FIELD_TO_RECORD_KEY = {
  plantingDate: 'plantingDate',
  harvestStartDate: 'harvestDate',
  harvestEndDate: 'harvestEndDate',
} as const satisfies Record<DateFilterField, keyof PlantingPlanSearchRecordInput>;

const matchesMonthRange = (isoDate: string | null, range: MonthRange): boolean => {
  if (!isMonthRangeActive(range)) {
    return true;
  }
  const month = getMonth(isoDate);
  return month !== null && isMonthInPeriod(month, range.from, range.to);
};

const includesIfSelected = <T,>(selected: readonly T[], value: T | null): boolean =>
  selected.length === 0 || (value !== null && selected.includes(value));

/** Filters combine with AND; the values selected within one filter with OR. */
export function matchesPlantingPlanFilters(record: PlantingPlanSearchRecord, filters: PlantingPlanFilters): boolean {
  if (!includesIfSelected(filters.locationIds, record.locationId)) return false;
  if (!includesIfSelected(filters.fieldIds, record.fieldId)) return false;
  if (!includesIfSelected(filters.cultivationTypes, record.cultivationType || null)) return false;
  if (!includesIfSelected(filters.cropKeys, record.cropKey || null)) return false;
  if (!includesIfSelected(filters.plantingPatterns, record.plantingPattern ?? null)) return false;
  if (!includesIfSelected<string>(filters.rotationStatuses, record.rotationStatus ?? null)) return false;
  if (filters.occupancy.length && !filters.occupancy.some(option => (
    option === 'continued' ? record.carriedOver : record.hasHarvestOverlap
  ))) return false;
  if (filters.timing.includes('outsideWindow') && !record.hasTimingWindowFinding) return false;
  return DATE_FILTER_FIELDS.every((field) => (
    matchesMonthRange(record[DATE_FIELD_TO_RECORD_KEY[field]], filters.monthRanges[field])
  ));
}

/**
 * Every term has to occur somewhere in the record (AND): in a visible text,
 * in the notes, or in a species name of the crop.
 */
export function matchPlantingPlanSearch(record: PlantingPlanSearchRecord, terms: readonly string[]): PlantingPlanMatch {
  if (terms.length === 0) {
    return PLAIN_MATCH;
  }
  let synonym: string | null = null;
  let notesMatched = false;
  for (const term of terms) {
    const visibleHit = record.normalizedVisibleTexts.some((text) => text.includes(term));
    const notesHit = record.normalizedNotes.includes(term);
    notesMatched ||= notesHit;
    if (visibleHit || notesHit) {
      continue;
    }
    const synonymHit = record.normalizedSynonyms.find((entry) => entry.normalized.includes(term));
    if (!synonymHit) {
      return NO_MATCH;
    }
    synonym ??= synonymHit.name;
  }
  return { matches: true, synonym, notesMatched };
}

export function matchPlantingPlan(
  record: PlantingPlanSearchRecord,
  terms: readonly string[],
  filters: PlantingPlanFilters,
): PlantingPlanMatch {
  return matchesPlantingPlanFilters(record, filters) ? matchPlantingPlanSearch(record, terms) : NO_MATCH;
}

export function getActivePlantingPlanFilterGroups(filters: PlantingPlanFilters): PlantingPlanFilterGroup[] {
  const groups: PlantingPlanFilterGroup[] = [];
  if (filters.locationIds.length > 0) groups.push('location');
  if (filters.fieldIds.length > 0) groups.push('field');
  if (filters.cultivationTypes.length > 0) groups.push('cultivationType');
  if (filters.cropKeys.length > 0) groups.push('crop');
  if (filters.plantingPatterns.length > 0) groups.push('plantingPattern');
  if (filters.rotationStatuses.length > 0) groups.push('rotation');
  if (filters.occupancy.length > 0) groups.push('occupancy');
  if (filters.timing.length > 0) groups.push('timing');
  for (const field of DATE_FILTER_FIELDS) {
    if (isMonthRangeActive(filters.monthRanges[field])) groups.push(field);
  }
  return groups;
}

export function clearPlantingPlanFilterGroup(
  filters: PlantingPlanFilters,
  group: PlantingPlanFilterGroup,
): PlantingPlanFilters {
  switch (group) {
    case 'location':
      return { ...filters, locationIds: [] };
    case 'field':
      return { ...filters, fieldIds: [] };
    case 'cultivationType':
      return { ...filters, cultivationTypes: [] };
    case 'crop':
      return { ...filters, cropKeys: [] };
    case 'plantingPattern':
      return { ...filters, plantingPatterns: [] };
    case 'rotation':
      return { ...filters, rotationStatuses: [] };
    case 'occupancy':
      return { ...filters, occupancy: [] };
    case 'timing':
      return { ...filters, timing: [] };
    default:
      return withMonthRange(filters, group, OPEN_MONTH_RANGE);
  }
}

export interface FilterOption<T extends string | number> {
  value: T;
  label: string;
}

export interface FieldFilterOption extends FilterOption<number> {
  locationId: number | null;
}

export interface PlantingPlanFilterOptions {
  locations: FilterOption<number>[];
  fields: FieldFilterOption[];
  cultivationTypes: FilterOption<string>[];
  crops: FilterOption<string>[];
}

const byLabel = (left: { label: string }, right: { label: string }): number =>
  left.label.localeCompare(right.label, 'de', { sensitivity: 'base' });

/**
 * Filter options come from the plans themselves (the current season), so a
 * filter never offers a value that cannot match anything. Parzellen are
 * narrowed to the selected Standorte.
 */
export function derivePlantingPlanFilterOptions(
  records: readonly PlantingPlanSearchRecord[],
  selectedLocationIds: readonly number[],
): PlantingPlanFilterOptions {
  const locations = new Map<number, FilterOption<number>>();
  const fields = new Map<number, FieldFilterOption & { locationName: string }>();
  const cultivationTypes = new Map<string, FilterOption<string>>();
  const crops = new Map<string, FilterOption<string>>();

  for (const record of records) {
    if (record.locationId !== null && record.locationName) {
      locations.set(record.locationId, { value: record.locationId, label: record.locationName });
    }
    if (record.fieldId !== null && record.fieldName) {
      fields.set(record.fieldId, {
        value: record.fieldId,
        label: record.fieldName,
        locationId: record.locationId,
        locationName: record.locationName,
      });
    }
    if (record.cultivationType && record.cultivationTypeLabel) {
      cultivationTypes.set(record.cultivationType, { value: record.cultivationType, label: record.cultivationTypeLabel });
    }
    if (record.cropKey && !crops.has(record.cropKey)) {
      crops.set(record.cropKey, { value: record.cropKey, label: record.cropName.trim() });
    }
  }

  const visibleFields = Array.from(fields.values()).filter((field) => (
    selectedLocationIds.length === 0
    || (field.locationId !== null && selectedLocationIds.includes(field.locationId))
  ));
  const fieldNameCounts = new Map<string, number>();
  for (const field of visibleFields) {
    fieldNameCounts.set(field.label, (fieldNameCounts.get(field.label) ?? 0) + 1);
  }

  return {
    locations: Array.from(locations.values()).sort(byLabel),
    fields: visibleFields
      .map(({ locationName, ...field }) => ({
        ...field,
        // Same Parzelle name at two Standorte: say which one is meant.
        label: (fieldNameCounts.get(field.label) ?? 0) > 1 && locationName
          ? `${field.label} (${locationName})`
          : field.label,
      }))
      .sort(byLabel),
    cultivationTypes: Array.from(cultivationTypes.values()).sort(byLabel),
    crops: Array.from(crops.values()).sort(byLabel),
  };
}

/**
 * Applies a new Standort selection and drops every selected Parzelle that no
 * longer belongs to one of the selected Standorte.
 */
export function withLocationSelection(
  filters: PlantingPlanFilters,
  locationIds: number[],
  fieldLocationById: ReadonlyMap<number, number | null>,
): PlantingPlanFilters {
  const fieldIds = locationIds.length === 0
    ? filters.fieldIds
    : filters.fieldIds.filter((fieldId) => {
      const locationId = fieldLocationById.get(fieldId);
      return locationId !== undefined && locationId !== null && locationIds.includes(locationId);
    });
  return { ...filters, locationIds, fieldIds };
}

const compareNullableDates = (left: string | null, right: string | null, direction: 1 | -1): number => {
  if (left === right) return 0;
  // Plans without a date sort last in both directions.
  if (!left) return 1;
  if (!right) return -1;
  return left < right ? -direction : direction;
};

const compareCrop = (left: PlantingPlanSearchRecord, right: PlantingPlanSearchRecord): number =>
  left.cropLabel.localeCompare(right.cropLabel, 'de', { sensitivity: 'base' });

export function comparePlantingPlanRecords(
  left: PlantingPlanSearchRecord,
  right: PlantingPlanSearchRecord,
  sortKey: PlantingPlanSortKey,
): number {
  let result: number;
  switch (sortKey) {
    case 'plantingDateAsc':
      result = compareNullableDates(left.plantingDate, right.plantingDate, 1) || compareCrop(left, right);
      break;
    case 'plantingDateDesc':
      result = compareNullableDates(left.plantingDate, right.plantingDate, -1) || compareCrop(left, right);
      break;
    case 'cropAsc':
      result = compareCrop(left, right) || compareNullableDates(left.plantingDate, right.plantingDate, 1);
      break;
    case 'harvestStartAsc':
      result = compareNullableDates(left.harvestDate, right.harvestDate, 1)
        || compareNullableDates(left.plantingDate, right.plantingDate, 1)
        || compareCrop(left, right);
      break;
  }
  return result || left.id - right.id;
}
