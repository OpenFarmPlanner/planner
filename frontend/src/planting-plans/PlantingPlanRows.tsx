import { isAxiosError } from 'axios';
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { Alert, Box, Button, Checkbox, FormControlLabel, IconButton, Stack, TextField, Typography } from '@mui/material';
import Rotate90DegreesCcwIcon from '@mui/icons-material/Rotate90DegreesCcw';
import { plantingPlanAPI } from '../api/api';
import { extractApiErrorMessage } from '../api/errors';
import type { BedCapacityConflict, PlantingPlan, PlantingPlanDetail } from '../api/types';
import { AppTooltip } from '../components/AppTooltip';
import { ConfirmationDialog } from '../components/feedback/ConfirmationDialog';
import { MeasurementField } from '../components/inputs/MeasurementField';
import { DetailGrid, DetailRow, DetailSection } from '../components/layout/DetailPrimitives';
import { useSubmitFieldErrors } from '../hooks/useSubmitFieldErrors';
import { useMeasurements } from '../hooks/useMeasurements';
import { useRemainingAreaQuery } from '../components/planting-plans/rotation/useRotationQueries';
import { useTranslation } from '../i18n';
import { areaCapacityFromResponse, matchingFreeArea } from '../pages/useAreaValidationDialog';
import { formatPlanArea } from '../pages/plantingPlansUtils';
import { useCalculatedMarker } from '../pages/useCalculatedMarker';
import { exceedsArea, isSameMeasurement, type MeasurementKind, type UnitSystem } from '../utils/measurementConversion';
import { formatLocalizedNumber, parseLocalizedWholeNumber } from '../utils/numberLocalization';
import {
  hasExplicitRows, inferRowDirection, inRowSpacingForPlantCount, METRIC_IN_ROW_SPACING_STEP_M, plantsInRows,
  roundAreaSqm, rowLengthForPlantCount, rowsAreaSqm, suggestNumericRows, suggestRowsForPlantCount,
  toPositiveNumber, US_IN_ROW_SPACING_STEP_M,
} from './explicitRows';
import { ReuseRowSettings } from './ReuseRowSettings';
import { fitRowCount, preferredRowDirection, type RowDirection } from './plantLayouts';

interface PlantingPlanRowsProps {
  plan: PlantingPlanDetail;
  projectId?: number | null;
  editable: boolean;
  demandField?: string | null;
  onCloseDemandField?: () => void;
  sourceSeasonId?: number;
  locale: string;
  onSaved: () => void;
  onDirtyChange: (dirty: boolean) => void;
}

type AutoField = 'plantCount' | 'rowLength' | 'inRowSpacing';

interface RowDraft {
  rowCount: string;
  rowLength: number | null;
  inRowSpacingCm: number | null;
  rowSpacingCm: number | null;
  plantCount: string;
  areaSqm: number | null;
}

type SpacingField = 'inRowSpacingCm' | 'rowSpacingCm';
type AreaSource = 'unchanged' | 'calculated' | 'manual';

/**
 * What the grower last entered, or the editor started with, for the values the app
 * adapts to a plant count; clearing the count returns to these (#3467).
 */
interface EnteredValues {
  rowLength: number | null;
  /** The row length without an entry, for a grower who deletes theirs. */
  startingRowLength: number | null;
  inRowSpacingCm: number | null;
  inRowInherited: boolean;
  /** Null once rows, row length or row spacing were changed: the area then follows them. */
  area: { sqm: number; source: AreaSource } | null;
}

interface RowEditor {
  values: RowDraft;
  direction: RowDirection;
  autoField: AutoField;
  areaSource: AreaSource;
  inherited: Record<SpacingField, boolean>;
  entered: EnteredValues;
}

const enteredArea = (sqm: number | null, source: AreaSource): EnteredValues['area'] => (
  sqm === null ? null : { sqm, source }
);

/** An editor state whose values count as the grower's starting point. */
const startingEditor = (
  values: RowDraft, direction: RowDirection, autoField: AutoField, areaSource: AreaSource,
): RowEditor => ({
  values,
  direction,
  autoField,
  areaSource,
  inherited: { inRowSpacingCm: values.inRowSpacingCm === null, rowSpacingCm: values.rowSpacingCm === null },
  entered: {
    rowLength: values.rowLength,
    startingRowLength: values.rowLength,
    inRowSpacingCm: values.inRowSpacingCm,
    inRowInherited: values.inRowSpacingCm === null,
    area: enteredArea(values.areaSqm, areaSource),
  },
});

const MAX_ROW_COUNT = 32767;
const MAX_PLANT_COUNT = 2147483647;
const toCentimetres = (metres: number | null): number | null => (
  metres === null ? null : Number((metres * 100).toFixed(6))
);
const toMetres = (centimetres: number | null): number | null => (
  centimetres === null ? null : Number((centimetres / 100).toFixed(6))
);

/** The area as the editor compares and saves it: to 0.01 m² in a metric project. */
const planArea = (value: number | string | null | undefined, system: UnitSystem): number | null => (
  system === 'metric' ? roundAreaSqm(toPositiveNumber(value)) : toPositiveNumber(value)
);

const draftOf = (plan: PlantingPlan, system: UnitSystem): RowDraft => ({
  rowCount: plan.row_count ? String(plan.row_count) : '',
  rowLength: toPositiveNumber(plan.row_length_m),
  inRowSpacingCm: toCentimetres(toPositiveNumber(plan.in_row_spacing_m)),
  rowSpacingCm: toCentimetres(toPositiveNumber(plan.row_spacing_m)),
  plantCount: plan.row_plant_count ? String(plan.row_plant_count) : '',
  areaSqm: planArea(plan.area_usage_sqm, system),
});

const parsePositiveInt = (value: string, max: number, locale: string): number | null => {
  const count = parseLocalizedWholeNumber(value, locale);
  return count !== null && count >= 1 && count <= max ? count : null;
};

const combineDescribedBy = (helperId: string | undefined, markerId: string | undefined): string | undefined => (
  [helperId, markerId].filter(Boolean).join(' ') || undefined
);

/** Saved rows have no stored direction; it is inferred as the area notice and the server do (#3546). */
const openingDirection = (plan: PlantingPlanDetail): RowDirection => {
  const bedLength = toPositiveNumber(plan.bed_dimensions?.length_m);
  const bedWidth = toPositiveNumber(plan.bed_dimensions?.width_m);
  const length = toPositiveNumber(plan.row_length_m);
  const spacing = toPositiveNumber(plan.row_spacing_m) ?? toPositiveNumber(plan.crop_row_spacing_m);
  return hasExplicitRows(plan) && plan.row_count && length && spacing && bedLength && bedWidth
    ? inferRowDirection(plan.row_count, length, spacing, bedLength, bedWidth)
    : preferredRowDirection(bedLength, bedWidth);
};

/**
 * The plan's plant count and its optional explicit rows (#961, #3407): concise facts,
 * an opt-in editor with a live result, and an explicit, previewed way back to
 * the area estimate. Individual plants have their own section.
 */
export function PlantingPlanRows({ plan, projectId, editable, sourceSeasonId, locale, onSaved, onDirtyChange, demandField, onCloseDemandField }: PlantingPlanRowsProps) {
  const { t } = useTranslation(['plantingPlans', 'common', 'fields']);
  const measurements = useMeasurements();
  const { system } = measurements;
  const spacingStepM = system === 'us_customary' ? US_IN_ROW_SPACING_STEP_M : METRIC_IN_ROW_SPACING_STEP_M;
  const rowLengthId = useId();
  const inRowSpacingId = useId();
  const plantCountId = useId();
  const areaId = useId();
  const parseRowCount = (value: string) => parsePositiveInt(value, MAX_ROW_COUNT, locale);
  const parsePlantCount = (value: string) => parsePositiveInt(value, MAX_PLANT_COUNT, locale);
  const initialAutoField = (values: RowDraft): AutoField => {
    const fixedPlants = parsePlantCount(values.plantCount);
    if (fixedPlants === null) return 'plantCount';
    const count = parseRowCount(values.rowCount);
    const inRowM = toPositiveNumber(toMetres(values.inRowSpacingCm) ?? toPositiveNumber(plan.crop_in_row_spacing_m));
    if (count !== null && values.rowLength !== null && inRowM !== null) {
      const expectedLength = rowLengthForPlantCount(fixedPlants, count, inRowM);
      if (expectedLength !== null && !isSameMeasurement(values.rowLength, expectedLength, 'length', system)) {
        const expectedSpacing = inRowSpacingForPlantCount(fixedPlants, count, values.rowLength, spacingStepM);
        if (expectedSpacing !== null && Math.abs(expectedSpacing - inRowM) <= 1e-6) {
          return 'inRowSpacing';
        }
      }
    }
    return 'rowLength';
  };
  const [editor, setEditor] = useState<RowEditor | null>(() => {
    if (!editable || !hasExplicitRows(plan) || !['row_length_m', 'row_spacing_m', 'in_row_spacing_m'].includes(demandField ?? '')) return null;
    const values = draftOf(plan, system);
    return startingEditor(values, openingDirection(plan), initialAutoField(values), 'unchanged');
  });
  const [plantCountFocused, setPlantCountFocused] = useState(false);
  const [plantCountCleared, setPlantCountCleared] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState('');
  const [confirmRemove, setConfirmRemove] = useState(false);
  const actionRef = useRef<HTMLInputElement>(null);
  // Focus returns to the action once the render that shows it again has committed and it is enabled;
  // an animation frame can run before that commit.
  const focusAction = useRef(false);
  useEffect(() => {
    if (!focusAction.current || !actionRef.current || actionRef.current.disabled) return;
    focusAction.current = false;
    actionRef.current.focus();
  });
  // Asked once per opened editor, not per keystroke; only the area typed is compared with it.
  const { data: capacity } = useRemainingAreaQuery(editor && plan.bed && plan.planting_date ? {
    params: {
      bed_id: plan.bed,
      start_date: plan.planting_date,
      exclude_plan_id: plan.id,
      ...(plan.crop ? { crop_id: plan.crop } : {}),
      ...(plan.cultivation_type === undefined ? {} : { cultivation_type: plan.cultivation_type }),
    },
    sourceSeason: sourceSeasonId,
  } : null);
  const freeArea = capacity?.has_bed_area && capacity.area_capacity_known !== false
    ? capacity.remaining_area_sqm : null;
  const rows = hasExplicitRows(plan);
  const number = (value: number) => formatLocalizedNumber(value, locale);
  const metres = (value: number) => t('rows.metres', {
    value: measurements.number(value, 'length'), unit: measurements.unit('length'),
  });
  const centimetres = (value: number) => t('rows.centimetres', {
    value: measurements.number(value, 'smallLength'), unit: measurements.unit('smallLength'),
  });
  const areaValue = (value: number) => measurements.number(value, 'area');
  const fieldLabel = (field: 'rowLength' | 'inRowSpacing' | 'rowSpacing' | 'areaSqm', kind: MeasurementKind) => (
    t(`rows.fields.${field}`, { unit: measurements.unit(kind) })
  );
  // In a metric project an entered length counts to the millimetre; a finer stored one stays.
  const enteredMetres = (value: number | null, stored: string | number | null | undefined): number | null => (
    value === null || system !== 'metric' || value === toPositiveNumber(stored) ? value : Number(value.toFixed(3))
  );
  const enteredRowLength = (value: number | null | undefined) => (
    value == null ? null : toPositiveNumber(enteredMetres(value, plan.row_length_m))
  );
  const ownRowSpacingM = (centimetreValue: number | null) => enteredMetres(toMetres(centimetreValue), plan.row_spacing_m);
  const ownInRowSpacingM = (centimetreValue: number | null) => enteredMetres(toMetres(centimetreValue), plan.in_row_spacing_m);
  const cropInRowM = toPositiveNumber(plan.crop_in_row_spacing_m);
  const cropRowM = toPositiveNumber(plan.crop_row_spacing_m);
  const cropInRowCm = toCentimetres(cropInRowM);
  const cropRowCm = toCentimetres(cropRowM);
  const bedLength = toPositiveNumber(plan.bed_dimensions?.length_m);
  const bedWidth = toPositiveNumber(plan.bed_dimensions?.width_m);
  const bedArea = toPositiveNumber(plan.bed_area_sqm);
  const allocation = toPositiveNumber(plan.area_usage_sqm);
  const defaultDirection = preferredRowDirection(bedLength, bedWidth);
  const canSwitch = bedLength !== null && bedWidth !== null;
  const draft = editor?.values ?? null;
  const plantsLabel = (count: number | null | undefined, method = plan.plant_count_method) => (
    count === null || count === undefined ? '—'
      : method === 'rows' ? number(count) : t('rows.estimate', { value: number(count) })
  );

  // An area plan with a plant count entered in the table carries that count into Specify rows (#3407).
  const enteredAreaPlantCount = !rows && typeof plan.quantity === 'number' && Number.isInteger(plan.quantity)
    && plan.quantity >= 1 && plan.quantity <= MAX_PLANT_COUNT
    && (plan.plants_count == null || plan.quantity === plan.plants_count)
    ? plan.quantity : null;

  const initial = draftOf(plan, system);
  const initialEffectiveInRowCm = initial.inRowSpacingCm ?? cropInRowCm;
  const changeEditor = (next: RowEditor | null) => {
    setEditor(next);
    if (next === null) {
      setPlantCountFocused(false);
      setPlantCountCleared(false);
      if (demandField) onCloseDemandField?.();
    }
    onDirtyChange(next !== null && JSON.stringify(next.values) !== JSON.stringify(initial));
  };
  const calculatedArea = (values: RowDraft, direction: RowDirection): number | null => {
    const count = parseRowCount(values.rowCount);
    const length = enteredRowLength(values.rowLength);
    const effectiveRowM = toPositiveNumber(ownRowSpacingM(values.rowSpacingCm) ?? cropRowM);
    return rowsAreaSqm(count, length, effectiveRowM, {
      bedLengthM: bedLength, bedWidthM: bedWidth, bedAreaSqm: bedArea, direction,
    });
  };
  const withCalculatedArea = (values: RowDraft, direction: RowDirection): RowDraft => {
    const calculated = calculatedArea(values, direction);
    return calculated === null ? values : { ...values, areaSqm: calculated };
  };
  const adaptRowLength = (
    values: RowDraft,
    direction: RowDirection,
    recalculateIfSameLength = true,
  ): { values: RowDraft; lengthChanged: boolean } => {
    const fixedPlants = parsePlantCount(values.plantCount);
    const count = parseRowCount(values.rowCount);
    const inRowM = toPositiveNumber(ownInRowSpacingM(values.inRowSpacingCm) ?? cropInRowM);
    if (fixedPlants !== null && count !== null && inRowM !== null) {
      const nextLength = rowLengthForPlantCount(fixedPlants, count, inRowM);
      if (nextLength !== null) {
        const lengthChanged = !isSameMeasurement(nextLength, values.rowLength, 'length', system);
        const updated = { ...values, rowLength: nextLength };
        return {
          values: lengthChanged || recalculateIfSameLength ? withCalculatedArea(updated, direction) : updated,
          lengthChanged,
        };
      }
    }
    return {
      values: recalculateIfSameLength ? withCalculatedArea(values, direction) : values,
      lengthChanged: false,
    };
  };
  const adaptInRowSpacing = (
    values: RowDraft,
    direction: RowDirection,
    inherited: Record<SpacingField, boolean>,
  ): { values: RowDraft; inherited: Record<SpacingField, boolean> } => {
    const fixedPlants = parsePlantCount(values.plantCount);
    const count = parseRowCount(values.rowCount);
    const length = enteredRowLength(values.rowLength);
    if (fixedPlants !== null && count !== null && length !== null) {
      const nextSpacingM = inRowSpacingForPlantCount(fixedPlants, count, length, spacingStepM);
      if (nextSpacingM !== null) {
        const nextCm = toCentimetres(nextSpacingM);
        const matchesCrop = cropInRowCm !== null && nextCm !== null && Math.abs(nextCm - cropInRowCm) <= 1e-6;
        const useInherited = matchesCrop && initial.inRowSpacingCm === null;
        return {
          values: withCalculatedArea({ ...values, inRowSpacingCm: useInherited ? null : nextCm }, direction),
          inherited: { ...inherited, inRowSpacingCm: useInherited },
        };
      }
    }
    return { values: withCalculatedArea(values, direction), inherited };
  };
  const rowSuggestion = (direction: RowDirection, rowSpacingCm: number | null) => suggestNumericRows(
    bedLength, bedWidth, direction, allocation, toPositiveNumber(ownRowSpacingM(rowSpacingCm) ?? cropRowM),
  );
  const plantCountRowSuggestion = (
    direction: RowDirection,
    fixedPlants: number,
    rowSpacingCm: number | null,
    inRowSpacingCm: number | null,
  ) => suggestRowsForPlantCount(
    bedLength,
    bedWidth,
    direction,
    fixedPlants,
    toPositiveNumber(ownRowSpacingM(rowSpacingCm) ?? cropRowM),
    toPositiveNumber(ownInRowSpacingM(inRowSpacingCm) ?? cropInRowM),
  );
  const suggestedDraft = (values: RowDraft, direction: RowDirection, keepUnknown = false): RowDraft => {
    const suggestion = rowSuggestion(direction, values.rowSpacingCm);
    const count = suggestion.count === null && keepUnknown ? values.rowCount
      : suggestion.count ? String(Math.min(suggestion.count, MAX_ROW_COUNT)) : '';
    return { ...values, rowLength: suggestion.length ?? (keepUnknown ? values.rowLength : null), rowCount: count };
  };
  const suggestedFixedCountDraft = (values: RowDraft, direction: RowDirection, fixedPlants: number): RowDraft => {
    const suggestion = plantCountRowSuggestion(direction, fixedPlants, values.rowSpacingCm, values.inRowSpacingCm);
    if (suggestion.count !== null || suggestion.length !== null) {
      const count = suggestion.count ? String(Math.min(suggestion.count, MAX_ROW_COUNT)) : '';
      return withCalculatedArea({
        ...values,
        plantCount: String(fixedPlants),
        rowCount: count,
        rowLength: suggestion.length,
      }, direction);
    }
    return { ...suggestedDraft(values, direction), plantCount: String(fixedPlants) };
  };
  const open = () => {
    setSaveError('');
    setPlantCountCleared(false);
    if (rows) {
      changeEditor(startingEditor(initial, openingDirection(plan), initialAutoField(initial), 'unchanged'));
      return;
    }
    if (enteredAreaPlantCount !== null) {
      changeEditor(startingEditor(
        suggestedFixedCountDraft(initial, defaultDirection, enteredAreaPlantCount),
        defaultDirection, 'rowLength', 'calculated',
      ));
      return;
    }
    changeEditor(startingEditor(suggestedDraft(initial, defaultDirection), defaultDirection, 'plantCount', 'unchanged'));
  };
  const switchDirection = () => {
    if (!editor) return;
    const direction = editor.direction === 'along_length' ? 'across_width' : 'along_length';
    const fixedPlants = editor.autoField === 'plantCount' ? null : parsePlantCount(editor.values.plantCount);
    // The new direction starts from its own suggested row length, without a plant count.
    const startingRowLength = rowSuggestion(direction, editor.values.rowSpacingCm).length ?? editor.entered.rowLength;
    const entered: EnteredValues = { ...editor.entered, rowLength: startingRowLength, startingRowLength, area: null };
    if (fixedPlants !== null) {
      changeEditor({
        ...editor,
        entered,
        direction,
        autoField: 'rowLength',
        areaSource: 'calculated',
        values: suggestedFixedCountDraft(editor.values, direction, fixedPlants),
      });
      return;
    }
    changeEditor({
      ...editor,
      entered,
      areaSource: 'calculated',
      values: withCalculatedArea(suggestedDraft(editor.values, direction), direction),
      direction,
    });
  };
  const defaultValues = (() => {
    const base: RowDraft = {
      ...initial,
      inRowSpacingCm: cropInRowCm === null ? initial.inRowSpacingCm : null,
      rowSpacingCm: cropRowCm === null ? initial.rowSpacingCm : null,
      plantCount: enteredAreaPlantCount !== null ? String(enteredAreaPlantCount) : '',
      areaSqm: initial.areaSqm,
    };
    return enteredAreaPlantCount !== null
      ? suggestedFixedCountDraft(base, defaultDirection, enteredAreaPlantCount)
      : suggestedDraft(base, defaultDirection, true);
  })();
  const restoreDefaults = () => {
    setPlantCountCleared(false);
    changeEditor(startingEditor(
      defaultValues,
      defaultDirection,
      enteredAreaPlantCount !== null ? 'rowLength' : 'plantCount',
      enteredAreaPlantCount !== null ? 'calculated' : 'unchanged',
    ));
  };
  const changeSpacing = (field: SpacingField, value: number | null, cropValue: number | null) => {
    if (!editor) return;
    // An adapted spacing does not end the grower's use of the crop's value.
    const inherits = value === null
      || (field === 'inRowSpacingCm' ? editor.entered.inRowInherited : editor.inherited[field]);
    const nextValues = { ...editor.values, [field]: inherits && value === cropValue ? null : value };
    const nextInherited = { ...editor.inherited, [field]: inherits };
    if (field === 'rowSpacingCm') {
      changeEditor({
        ...editor,
        entered: { ...editor.entered, area: null },
        inherited: nextInherited,
        areaSource: 'calculated',
        values: withCalculatedArea(nextValues, editor.direction),
      });
      return;
    }
    const entered = { ...editor.entered, inRowSpacingCm: nextValues.inRowSpacingCm, inRowInherited: inherits };
    if (editor.autoField !== 'plantCount') {
      const adapted = adaptRowLength(nextValues, editor.direction, false);
      changeEditor({
        ...editor,
        entered,
        autoField: 'rowLength',
        inherited: nextInherited,
        areaSource: adapted.lengthChanged ? 'calculated' : editor.areaSource,
        values: adapted.values,
      });
      return;
    }
    changeEditor({ ...editor, entered, inherited: nextInherited, values: nextValues });
  };
  const handleRowCountChange = (raw: string) => {
    if (!editor) return;
    const nextValues = { ...editor.values, rowCount: raw };
    const entered = parseRowCount(raw) === null ? editor.entered : { ...editor.entered, area: null };
    if (editor.autoField === 'plantCount') {
      changeEditor({ ...editor, entered, areaSource: 'calculated', values: withCalculatedArea(nextValues, editor.direction) });
      return;
    }
    const adapted = adaptRowLength(nextValues, editor.direction, true);
    changeEditor({ ...editor, entered, autoField: 'rowLength', areaSource: 'calculated', values: adapted.values });
  };
  const handleRowLengthChange = (value: number | null) => {
    if (!editor) return;
    const nextValues = { ...editor.values, rowLength: value };
    // An emptied field is no entry; its last digits must not count as one either.
    const isEntry = value !== null && value > 0;
    const entered = { ...editor.entered, rowLength: isEntry ? value : editor.entered.startingRowLength, area: null };
    if (editor.autoField === 'plantCount') {
      changeEditor({ ...editor, entered, areaSource: 'calculated', values: withCalculatedArea(nextValues, editor.direction) });
      return;
    }
    const adapted = adaptInRowSpacing(nextValues, editor.direction, editor.inherited);
    changeEditor({
      ...editor,
      entered,
      autoField: 'inRowSpacing',
      areaSource: 'calculated',
      values: adapted.values,
      inherited: adapted.inherited,
    });
  };
  const withoutPlantCount = (current: RowEditor): RowEditor => {
    if (current.autoField === 'plantCount') {
      return { ...current, values: { ...current.values, plantCount: '' } };
    }
    const { rowLength, inRowSpacingCm, inRowInherited, area } = current.entered;
    const values = { ...current.values, plantCount: '', rowLength, inRowSpacingCm };
    return {
      ...current,
      autoField: 'plantCount',
      areaSource: area?.source ?? 'calculated',
      inherited: { ...current.inherited, inRowSpacingCm: inRowInherited },
      values: area ? { ...values, areaSqm: area.sqm } : withCalculatedArea(values, current.direction),
    };
  };
  const handlePlantCountChange = (raw: string) => {
    if (!editor) return;
    if (raw.trim() === '') {
      setPlantCountCleared(plantCountFocused);
      changeEditor(withoutPlantCount(editor));
      return;
    }
    setPlantCountCleared(false);
    const nextValues = { ...editor.values, plantCount: raw };
    const parsed = parsePlantCount(raw);
    if (parsed === null) {
      changeEditor({ ...editor, autoField: 'rowLength', values: nextValues });
      return;
    }
    const adapted = adaptRowLength(nextValues, editor.direction, false);
    changeEditor({
      ...editor,
      autoField: 'rowLength',
      areaSource: adapted.lengthChanged ? 'calculated' : editor.areaSource,
      values: adapted.values,
    });
  };
  // An emptied area is no entry: it follows the rows again, or stays the plan's without a calculation (#3545).
  const handleAreaChange = (value: number | null) => {
    if (!editor) return;
    if (value !== null) {
      changeEditor({
        ...editor,
        areaSource: 'manual',
        entered: { ...editor.entered, area: enteredArea(value, 'manual') },
        values: { ...editor.values, areaSqm: value },
      });
      return;
    }
    const calculated = calculatedArea(editor.values, editor.direction);
    changeEditor({
      ...editor,
      areaSource: calculated === null ? 'unchanged' : 'calculated',
      entered: {
        ...editor.entered,
        area: calculated === null ? enteredArea(initial.areaSqm, 'unchanged') : null,
      },
      values: { ...editor.values, areaSqm: calculated ?? initial.areaSqm },
    });
  };
  const close = () => {
    changeEditor(null);
    fields.reset();
    setSaveError('');
    focusAction.current = true;
  };
  const formatSaveError = (error: unknown): string => {
    if (isAxiosError(error) && error.response?.status === 409) {
      const data: unknown = error.response.data;
      if (data && typeof data === 'object') {
        const { code, capacity } = data as { code?: unknown; capacity?: BedCapacityConflict };
        if (code === 'bed_capacity_exceeded' && capacity && typeof capacity === 'object') {
          const available = Math.max(0, Number(capacity.remaining_area_sqm ?? 0));
          const requested = Number(capacity.requested_area_sqm ?? 0);
          return t('rows.areaExceedsCapacity', {
            available: formatPlanArea(available, measurements),
            requested: formatPlanArea(requested, measurements),
          });
        }
      }
    }
    if (isAxiosError(error) && error.response?.status === 400) {
      return extractApiErrorMessage(error, t, t('rows.saveFailed'), 'plan_save');
    }
    return t('rows.saveFailed');
  };
  const patch = async (payload: Partial<PlantingPlan>, checkBedArea = false) => {
    setSaving(true);
    setSaveError('');
    try {
      if (checkBedArea) {
        await plantingPlanAPI.patch(plan.id, payload, sourceSeasonId, { checkBedArea: true });
      } else {
        await plantingPlanAPI.patch(plan.id, payload, sourceSeasonId);
      }
      onSaved();
      return true;
    } catch (error) {
      setSaveError(formatSaveError(error));
      return false;
    } finally {
      setSaving(false);
    }
  };

  const rowCount = draft ? parseRowCount(draft.rowCount) : null;
  const rowLength = enteredRowLength(draft?.rowLength);
  const inRowSpacingCm = draft?.inRowSpacingCm ?? cropInRowCm;
  const rowSpacingCm = draft?.rowSpacingCm ?? cropRowCm;
  const fixedPlantCount = draft && editor?.autoField !== 'plantCount' ? parsePlantCount(draft.plantCount) : null;
  const plantCountTextInvalid = draft !== null && draft.plantCount.trim() !== '' && parsePlantCount(draft.plantCount) === null;
  const ownInRowM = ownInRowSpacingM(draft?.inRowSpacingCm ?? null);
  const ownRowM = ownRowSpacingM(draft?.rowSpacingCm ?? null);
  const effectiveInRowM = toPositiveNumber(ownInRowM ?? cropInRowM);
  const calculatedPlants = rowCount !== null && rowLength !== null && effectiveInRowM !== null
    ? plantsInRows(rowCount, rowLength, effectiveInRowM) : null;
  const suggestion = editor ? (
    fixedPlantCount !== null
      ? plantCountRowSuggestion(editor.direction, fixedPlantCount, editor.values.rowSpacingCm, editor.values.inRowSpacingCm)
      : rowSuggestion(editor.direction, editor.values.rowSpacingCm)
  ) : null;
  const noRowsFit = suggestion?.count === 0 && draft?.rowCount === ''
    && (fixedPlantCount !== null || isSameMeasurement(rowLength, suggestion.length, 'length', system));
  const canReset = bedLength !== null || bedWidth !== null || cropInRowCm !== null || cropRowCm !== null;
  const normalizedDraftArea = draft ? planArea(draft.areaSqm, system) : null;
  const areaChanged = draft !== null && !isSameMeasurement(normalizedDraftArea, initial.areaSqm, 'area', system);
  // An entry in ft² that reads like the free area means exactly that area, as in the table (#3522).
  const areaCapacity = capacity ? areaCapacityFromResponse(capacity) : null;
  const requestedArea = (areaCapacity && normalizedDraftArea !== null
    ? matchingFreeArea(areaCapacity, normalizedDraftArea, system) : null) ?? normalizedDraftArea;
  const areaEnlarged = areaChanged && requestedArea !== null
    && (initial.areaSqm === null || requestedArea > initial.areaSqm);

  const alongBedSideM = editor ? (editor.direction === 'along_length' ? bedLength : bedWidth) : null;
  const tooManyPlantsError = (() => {
    if (!editor || editor.autoField === 'plantCount' || fixedPlantCount === null || rowCount === null) return '';
    if (editor.autoField === 'rowLength' && alongBedSideM !== null && effectiveInRowM !== null) {
      const neededLength = rowLengthForPlantCount(fixedPlantCount, rowCount, effectiveInRowM);
      if (neededLength !== null && neededLength > alongBedSideM + 1e-9) {
        const maxPlants = plantsInRows(rowCount, alongBedSideM, effectiveInRowM);
        return t('rows.tooManyPlants', {
          count: rowCount, max: number(maxPlants), spacing: centimetres(toCentimetres(effectiveInRowM)!),
        });
      }
    }
    if (editor.autoField === 'inRowSpacing' && rowLength !== null) {
      if (inRowSpacingForPlantCount(fixedPlantCount, rowCount, rowLength, spacingStepM) === null) {
        const maxPlants = plantsInRows(rowCount, rowLength, METRIC_IN_ROW_SPACING_STEP_M);
        return t('rows.tooManyPlants', {
          count: rowCount, max: number(maxPlants), spacing: centimetres(0.1),
        });
      }
      if (alongBedSideM !== null && rowLength > alongBedSideM + 1e-9 && effectiveInRowM !== null) {
        const maxPlants = plantsInRows(rowCount, alongBedSideM, effectiveInRowM);
        return t('rows.tooManyPlants', {
          count: rowCount, max: number(maxPlants), spacing: centimetres(toCentimetres(effectiveInRowM)!),
        });
      }
    }
    return '';
  })();

  const draftCalculatedArea = editor ? calculatedArea(editor.values, editor.direction) : null;
  // Marked "auto" (#3545) unless the grower typed it, now or in a saved plan.
  const areaCalculated = editor !== null && draftCalculatedArea !== null && editor.areaSource !== 'manual'
    && !(editor.areaSource === 'unchanged' && plan.row_area_is_explicit)
    && isSameMeasurement(draftCalculatedArea, normalizedDraftArea, 'area', system);
  // Saving a restored calculation also removes the stored mark of a typed area.
  const restoresAutomaticArea = areaCalculated && editor.areaSource === 'calculated'
    && Boolean(plan.row_area_is_explicit);

  // Warnings only (#3547). Rows may stand at the very edge of the bed, and one row always fits.
  const acrossBedSideM = editor ? (editor.direction === 'along_length' ? bedWidth : bedLength) : null;
  const effectiveRowM = toPositiveNumber(ownRowM ?? cropRowM);
  const maxRows = acrossBedSideM !== null && effectiveRowM !== null
    ? Math.max(1, fitRowCount(acrossBedSideM, effectiveRowM, 0)) : null;
  const tooWideMaxRows = rowCount !== null && maxRows !== null && rowCount > maxRows ? maxRows : null;

  // An incomplete or invalid draft is something to correct, even while it still equals the plan.
  const nothingToSave = JSON.stringify(draft) === JSON.stringify(initial) && !restoresAutomaticArea
    && rowCount !== null && rowLength !== null && !tooManyPlantsError && !plantCountTextInvalid;

  // Saved plans whose stored area differs from the rows rule show a neutral suggestion (#3177).
  const savedRowCount = parseRowCount(initial.rowCount);
  const savedRowSpacingM = toPositiveNumber(ownRowSpacingM(initial.rowSpacingCm) ?? cropRowM);
  const expectedSavedArea = rows && !plan.layout && savedRowCount !== null && initial.rowLength !== null
    ? rowsAreaSqm(savedRowCount, initial.rowLength, savedRowSpacingM, {
      bedLengthM: bedLength, bedWidthM: bedWidth, bedAreaSqm: bedArea,
    })
    : null;
  const showAreaMismatch = editable && !draft && rows && !plan.layout
    && !plan.row_area_is_explicit
    && initial.areaSqm !== null && expectedSavedArea !== null
    && !isSameMeasurement(expectedSavedArea, initial.areaSqm, 'area', system);

  // Entries that do not parse are red while typing; missing ones and bed-length limits on save (#2711, #3407).
  const countError = (value: string, max: number) => ((parseLocalizedWholeNumber(value, locale) ?? 0) > max
    ? t('rows.invalid.tooLarge', { max: number(max) }) : t('rows.invalid.rowCount'));
  const rowCountError = draft !== null && rowCount === null ? countError(draft.rowCount, MAX_ROW_COUNT) : '';
  const rowLengthError = draft !== null && rowLength === null ? t('rows.invalid.positive') : '';
  const plantCountTextError = plantCountTextInvalid ? countError(draft.plantCount, MAX_PLANT_COUNT) : '';
  const plantCountError = plantCountTextError || tooManyPlantsError;
  const positive = (value: number | null) => value !== null && value <= 0 ? t('rows.invalid.positive') : '';
  const fields = useSubmitFieldErrors({
    rowCount: rowCountError,
    rowLength: rowLengthError,
    inRow: positive(ownInRowM),
    rowSpacing: positive(ownRowM),
    plantCount: plantCountError,
    areaSqm: positive(draft?.areaSqm ?? null),
  });

  const rowLengthMarker = useCalculatedMarker(editor?.autoField === 'rowLength');
  const inRowSpacingMarker = useCalculatedMarker(editor?.autoField === 'inRowSpacing');
  const plantCountMarker = useCalculatedMarker(editor?.autoField === 'plantCount');
  const areaMarker = useCalculatedMarker(areaCalculated);

  if (plan.plant_count_method === 'individual') return null;

  const save = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!draft || nothingToSave || saving || plan.layout || !fields.validate() || rowCount === null || rowLength === null) return;
    const nextRowPlantCount = editor?.autoField === 'plantCount' ? null : fixedPlantCount;
    const includePlantCount = nextRowPlantCount !== null || plan.row_plant_count != null;
    const markAreaExplicit = editor?.areaSource === 'manual' && normalizedDraftArea !== null;
    // The server takes a new area on unchanged rows for a typed one, so a calculated one says otherwise.
    const rowsUnchanged = rowCount === parseRowCount(initial.rowCount)
      && rowLength === enteredRowLength(initial.rowLength) && ownRowM === ownRowSpacingM(initial.rowSpacingCm);
    const clearAreaExplicit = editor?.areaSource === 'calculated'
      && (Boolean(plan.row_area_is_explicit) || (areaChanged && rowsUnchanged));
    const payload: Partial<PlantingPlan> = {
      row_count: rowCount, row_length_m: rowLength, in_row_spacing_m: ownInRowM, row_spacing_m: ownRowM,
      ...(includePlantCount ? { row_plant_count: nextRowPlantCount } : {}),
      ...(areaChanged && requestedArea !== null ? { area_usage_sqm: requestedArea } : {}),
      ...(markAreaExplicit ? { row_area_is_explicit: true }
        : clearAreaExplicit ? { row_area_is_explicit: false } : {}),
    };
    if (await patch(payload, areaEnlarged)) close();
  };
  const adjustArea = async () => {
    if (!showAreaMismatch || expectedSavedArea === null || initial.areaSqm === null || saving) return;
    await patch(
      { area_usage_sqm: expectedSavedArea, row_area_is_explicit: false },
      expectedSavedArea > initial.areaSqm,
    );
  };
  const remove = async () => {
    setConfirmRemove(false);
    focusAction.current = true;
    if (await patch({ row_count: null })) close();
    else focusAction.current = false;
  };

  const preview = (() => {
    if (rowCount === null || rowLength === null) return '';
    const totalLength = rowCount * rowLength;
    const parts = [system === 'metric' ? t('rows.previewMetres', { value: number(totalLength) })
      : t('rows.previewFeet', { value: measurements.number(totalLength, 'length'), unit: measurements.unit('length') })];
    const planned = fixedPlantCount !== null ? fixedPlantCount : calculatedPlants;
    parts.push(planned === null ? t('rows.missing.inRowSpacing')
      : t('rows.previewPlants', { count: planned, formatted: number(planned) }));
    if (planned !== plan.plants_count && plan.plants_count !== null && plan.plants_count !== undefined) {
      parts.push(t('rows.previewPrevious', { value: plantsLabel(plan.plants_count) }));
    }
    return parts.join(' · ');
  })();

  const spacingRow = (label: string, own: number | null, crop: number | null) => {
    const value = own ?? crop;
    return value === null ? null : <DetailRow label={label} value={centimetres(value)} />;
  };
  const usesCropSpacing = (inRowSpacingCm !== null && draft?.inRowSpacingCm === null)
    || (rowSpacingCm !== null && draft?.rowSpacingCm === null);
  const hint = [
    suggestion?.count != null ? t('rows.suggestionsArea') : suggestion?.length != null ? t('rows.suggestionsBed') : '',
    usesCropSpacing ? t('rows.inheritedSpacing') : '',
  ].filter(Boolean).join(' ');
  const positiveError = (value: number | null) => value !== null && value <= 0;

  const rowLengthErrorText = fields.messageFor('rowLength') || (draft?.rowLength !== null ? rowLengthError : '');
  const joinHints = (...hints: string[]): string | undefined => hints.filter(Boolean).join(' · ') || undefined;
  const longerThanBed = rowLength !== null && alongBedSideM !== null && rowLength > alongBedSideM + 1e-9
    && !isSameMeasurement(rowLength, alongBedSideM, 'length', system);
  const rowLengthHelperText = rowLengthErrorText || joinHints(
    editor?.autoField === 'rowLength' && initial.rowLength !== null && rowLength !== null
      && !isSameMeasurement(rowLength, initial.rowLength, 'length', system)
      ? t('rows.areaChange', {
        from: measurements.number(initial.rowLength, 'length'),
        to: measurements.number(rowLength, 'length'),
        unit: measurements.unit('length'),
      })
      : '',
    longerThanBed
      ? t('rows.bedLength', { value: measurements.number(alongBedSideM, 'length'), unit: measurements.unit('length') })
      : '',
  );
  const inRowHelperText = positiveError(ownInRowM) ? t('rows.invalid.positive')
    : inRowSpacingCm === null ? t('rows.required')
      : editor?.autoField === 'inRowSpacing' && initialEffectiveInRowCm !== null
        && !isSameMeasurement(inRowSpacingCm, initialEffectiveInRowCm, 'smallLength', system)
        ? t('rows.areaChange', {
          from: measurements.number(initialEffectiveInRowCm, 'smallLength'),
          to: measurements.number(inRowSpacingCm, 'smallLength'),
          unit: measurements.unit('smallLength'),
        })
        : undefined;
  const plantCountErrorText = fields.messageFor('plantCount') || plantCountTextError;
  const plantCountHelperText = plantCountErrorText || (
    editor?.autoField === 'plantCount' && plan.plants_count != null && calculatedPlants !== null
      && calculatedPlants !== plan.plants_count
      ? t('rows.countChange', { from: number(plan.plants_count), to: number(calculatedPlants) })
      : undefined
  );
  const displayedPlantCount = editor?.autoField === 'plantCount'
    ? (plantCountCleared ? '' : calculatedPlants !== null ? String(calculatedPlants) : '')
    : (draft?.plantCount ?? '');
  const areaHelperText = positiveError(draft?.areaSqm ?? null) ? t('rows.invalid.positive') : joinHints(
    areaChanged && initial.areaSqm !== null && normalizedDraftArea !== null
      ? t('rows.areaChange', {
        from: areaValue(initial.areaSqm), to: areaValue(normalizedDraftArea), unit: measurements.unit('area'),
      })
      : '',
    freeArea !== null && requestedArea !== null && exceedsArea(requestedArea, freeArea)
      ? t('rows.freeArea', { value: areaValue(freeArea), unit: measurements.unit('area') })
      : '',
  );

  return (
    <DetailSection title={t('rows.title')} outlined>
      <Stack spacing={1.5} sx={{ alignItems: 'flex-start' }}>
        <Box sx={{ width: '100%' }}>
          <DetailGrid mobileColumns={2}>
            <DetailRow label={t('rows.method')} value={t(rows ? 'rows.methods.rows' : 'rows.methods.area')} />
            {rows && <DetailRow label={t('rows.layout')} value={initial.rowLength === null
              ? t('rows.missing.rowLength')
              : t('rows.layoutValue', {
                rows: number(plan.row_count ?? 0), length: measurements.number(initial.rowLength, 'length'),
                unit: measurements.unit('length'),
              })} />}
            {rows && plan.planned_row_metres != null && (
              <DetailRow label={t('rows.rowMetres')} value={metres(plan.planned_row_metres)} />
            )}
            {rows && (spacingRow(t('rows.inRowSpacing'), initial.inRowSpacingCm, cropInRowCm)
              ?? <DetailRow label={t('rows.inRowSpacing')} value={t('rows.missing.inRowSpacing')} />)}
            {rows && spacingRow(t('rows.rowSpacing'), initial.rowSpacingCm, cropRowCm)}
            <DetailRow label={t('rows.plants')} value={plantsLabel(plan.plants_count)} testId="plan-plants-count" />
          </DetailGrid>
        </Box>
        {showAreaMismatch && initial.areaSqm !== null && expectedSavedArea !== null && (
          <Alert severity="info" sx={{ width: '100%' }} data-testid="rows-area-mismatch-notice">
            <Stack spacing={1} sx={{ alignItems: 'flex-start' }}>
              <Typography variant="body2">{t('rows.areaMismatch')}</Typography>
              <Button size="small" variant="outlined" color="info" disabled={saving}
                sx={{ minHeight: { xs: 44, sm: 32 }, justifyContent: 'flex-start', textAlign: 'left' }}
                onClick={() => { void adjustArea(); }}>
                {t('rows.adjustArea', {
                  from: areaValue(initial.areaSqm), to: areaValue(expectedSavedArea), unit: measurements.unit('area'),
                })}
              </Button>
            </Stack>
          </Alert>
        )}
        {editable && !plan.layout && <FormControlLabel
          control={<Checkbox checked={rows || Boolean(editor)} disabled={saving}
            slotProps={{ input: { ref: actionRef } }}
            onChange={(_, checked) => {
              if (checked) open();
              else if (rows) setConfirmRemove(true);
              else close();
            }} />}
          label={t('rows.add')} />}
        {draft && editable && !plan.layout ? (
          <Stack component="form" noValidate spacing={1.5} sx={{ width: '100%' }} onSubmit={event => { void save(event); }}
            aria-label={t(rows ? 'rows.edit' : 'rows.add')}>
            <Box sx={{ display: 'grid', gap: 1.5, gridTemplateColumns: { xs: 'minmax(0, 1fr)', sm: 'repeat(2, minmax(0, 1fr))' } }}>
              <TextField size="small" label={t('rows.fields.rowCount')} value={draft.rowCount} autoFocus required
                disabled={saving} inputRef={fields.inputRefFor('rowCount')}
                error={Boolean(fields.messageFor('rowCount')) || (draft.rowCount.trim() !== '' && rowCount === null)}
                helperText={fields.messageFor('rowCount') || (draft.rowCount.trim() !== '' ? rowCountError : '') || undefined}
                onChange={event => handleRowCountChange(event.target.value)}
                slotProps={{ htmlInput: { inputMode: 'numeric' } }} />
              <Stack direction="row" spacing={0.5} sx={{ alignItems: 'flex-start', minWidth: 0 }}>
                <MeasurementField id={rowLengthId} kind="length" autoFocus={demandField === 'row_length_m'} size="small" fullWidth required
                  label={fieldLabel('rowLength', 'length')} value={draft.rowLength}
                  disabled={saving} inputRef={fields.inputRefFor('rowLength')}
                  error={Boolean(fields.messageFor('rowLength')) || (draft.rowLength !== null && rowLength === null)}
                  helperText={rowLengthHelperText}
                  slotProps={{
                    htmlInput: {
                      'aria-describedby': combineDescribedBy(rowLengthHelperText ? `${rowLengthId}-helper-text` : undefined, rowLengthMarker.describedBy),
                    },
                    input: { endAdornment: rowLengthMarker.endAdornment },
                  }}
                  onValueChange={handleRowLengthChange} />
                {canSwitch && <AppTooltip title={t('fields:graphical.cropLayout.switchDirection')} describeChild>
                  <span>
                    <IconButton aria-label={t('fields:graphical.cropLayout.switchDirection')} disabled={saving}
                      onClick={switchDirection} sx={{ minWidth: 44, minHeight: 44 }}>
                      <Rotate90DegreesCcwIcon fontSize="small" />
                    </IconButton>
                  </span>
                </AppTooltip>}
              </Stack>
              <MeasurementField id={inRowSpacingId} kind="smallLength" autoFocus={demandField === 'in_row_spacing_m'} size="small"
                label={fieldLabel('inRowSpacing', 'smallLength')} value={inRowSpacingCm}
                disabled={saving} error={positiveError(ownInRowM)} inputRef={fields.inputRefFor('inRow')}
                helperText={inRowHelperText}
                slotProps={{
                  htmlInput: {
                    'aria-describedby': combineDescribedBy(inRowHelperText ? `${inRowSpacingId}-helper-text` : undefined, inRowSpacingMarker.describedBy),
                  },
                  input: { endAdornment: inRowSpacingMarker.endAdornment },
                }}
                onValueChange={value => changeSpacing('inRowSpacingCm', value, cropInRowCm)} />
              <MeasurementField kind="smallLength" autoFocus={demandField === 'row_spacing_m'} size="small"
                label={fieldLabel('rowSpacing', 'smallLength')} value={rowSpacingCm}
                disabled={saving} error={positiveError(ownRowM)} inputRef={fields.inputRefFor('rowSpacing')}
                helperText={positiveError(ownRowM) ? t('rows.invalid.positive')
                  : rowSpacingCm === null ? t('rows.rowSpacingForArea') : undefined}
                onValueChange={value => changeSpacing('rowSpacingCm', value, cropRowCm)} />
              <TextField id={plantCountId} size="small" label={t('rows.plants')} value={displayedPlantCount}
                disabled={saving} inputRef={fields.inputRefFor('plantCount')}
                error={Boolean(plantCountErrorText)}
                helperText={plantCountHelperText}
                onFocus={() => setPlantCountFocused(true)}
                onBlur={() => {
                  setPlantCountFocused(false);
                  setPlantCountCleared(false);
                }}
                onChange={event => handlePlantCountChange(event.target.value)}
                slotProps={{
                  htmlInput: {
                    inputMode: 'numeric',
                    'aria-describedby': combineDescribedBy(plantCountHelperText ? `${plantCountId}-helper-text` : undefined, plantCountMarker.describedBy),
                  },
                  input: { endAdornment: plantCountMarker.endAdornment },
                }} />
              <MeasurementField id={areaId} kind="area" size="small" label={fieldLabel('areaSqm', 'area')} value={draft.areaSqm}
                disabled={saving} error={positiveError(draft.areaSqm)} inputRef={fields.inputRefFor('areaSqm')}
                helperText={areaHelperText}
                slotProps={{
                  htmlInput: {
                    'aria-describedby': combineDescribedBy(areaHelperText ? `${areaId}-helper-text` : undefined, areaMarker.describedBy),
                  },
                  input: { endAdornment: areaMarker.endAdornment },
                }}
                onValueChange={handleAreaChange} />
            </Box>
            {!rows && editor && projectId && <ReuseRowSettings plan={plan} projectId={projectId} disabled={saving}
              target={{ length: bedLength, width: bedWidth, area: allocation, direction: editor.direction,
                cropRowSpacing: cropRowM, cropPlantSpacing: cropInRowM }}
              onApply={source => {
                setPlantCountCleared(false);
                changeEditor(startingEditor({
                  rowCount: String(source.count), rowLength: source.length,
                  inRowSpacingCm: toCentimetres(source.ownPlantSpacing), rowSpacingCm: toCentimetres(source.ownRowSpacing),
                  plantCount: '', areaSqm: initial.areaSqm,
                }, source.direction, 'plantCount', 'unchanged'));
              }} />}
            {hint && <Typography variant="body2" color="text.secondary">{hint}</Typography>}
            {noRowsFit && <Alert severity="info">{t('rows.noFullRow')}</Alert>}
            {tooWideMaxRows !== null && effectiveRowM !== null && <Alert severity="warning" role="status" sx={{ py: 0.25 }}
              data-testid="rows-too-wide-warning">
              {t('rows.rowsTooWide', {
                count: tooWideMaxRows, formatted: number(tooWideMaxRows),
                spacing: centimetres(toCentimetres(effectiveRowM)!),
              })}
            </Alert>}
            {calculatedPlants === 0 && !tooManyPlantsError && rowCount !== null && <Alert severity="warning" role="status"
              sx={{ py: 0.25 }} data-testid="rows-no-plant-warning">
              {t('rows.noPlantFits', { count: rowCount })}
            </Alert>}
            <Typography role="status" variant="body2">{preview}</Typography>
            {saveError && <Alert severity="error">{saveError}</Alert>}
            <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: 'wrap' }}>
              {canReset && <Button onClick={restoreDefaults} disabled={saving || JSON.stringify(draft) === JSON.stringify(defaultValues)}>
                {t('rows.restoreDefaults')}
              </Button>}
              <Button onClick={close} disabled={saving}>{t('common:actions.cancel')}</Button>
              <Button type="submit" variant="contained" disabled={saving || nothingToSave}>
                {t('common:actions.save')}
              </Button>
            </Stack>
          </Stack>
        ) : editable && plan.layout ? (
          <Typography variant="body2" color="text.secondary">{t('rows.placed')}</Typography>
        ) : editable && rows && (
          <Button disabled={saving} onClick={open}>{t('rows.edit')}</Button>
        )}
        {!draft && saveError && <Alert severity="error">{saveError}</Alert>}
      </Stack>
      <ConfirmationDialog open={confirmRemove} title={t('rows.removeTitle')}
        message={plan.area_estimate_plants_count == null ? t('rows.removeMessageNoEstimate') : t('rows.removeMessage', {
          estimate: number(plan.area_estimate_plants_count), current: plantsLabel(plan.plants_count),
        })}
        cancelLabel={t('common:actions.cancel')} confirmLabel={t('rows.remove')}
        onCancel={() => setConfirmRemove(false)} onConfirm={() => { void remove(); }} />
    </DetailSection>
  );
}
