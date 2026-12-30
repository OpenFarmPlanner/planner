import { isAxiosError } from 'axios';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Alert, Box, Button, Checkbox, FormControlLabel, IconButton, Stack, TextField, Typography } from '@mui/material';
import Rotate90DegreesCcwIcon from '@mui/icons-material/Rotate90DegreesCcw';
import { plantingPlanAPI } from '../api/api';
import type { BedCapacityConflict, PlantingPlan, PlantingPlanDetail } from '../api/types';
import { AppTooltip } from '../components/AppTooltip';
import { ConfirmationDialog } from '../components/feedback/ConfirmationDialog';
import { MeasurementField } from '../components/inputs/MeasurementField';
import { DetailGrid, DetailRow, DetailSection } from '../components/layout/DetailPrimitives';
import { useSubmitFieldErrors } from '../hooks/useSubmitFieldErrors';
import { useMeasurements } from '../hooks/useMeasurements';
import { useTranslation } from '../i18n';
import { formatPlanArea } from '../pages/plantingPlansUtils';
import { isSameMeasurement, type MeasurementKind, type UnitSystem } from '../utils/measurementConversion';
import { formatLocalizedNumber } from '../utils/numberLocalization';
import {
  hasExplicitRows, plantsInRows, roundAreaSqm, rowsAreaSqm, suggestNumericRows, toPositiveNumber,
} from './explicitRows';
import { ReuseRowSettings } from './ReuseRowSettings';
import { preferredRowDirection, type RowDirection } from './plantLayouts';
import { formatCalendarDate } from '../utils/dateFormat';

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

interface RowDraft {
  rowCount: string;
  rowLength: number | null;
  inRowSpacingCm: number | null;
  rowSpacingCm: number | null;
  areaSqm: number | null;
}

type SpacingField = 'inRowSpacingCm' | 'rowSpacingCm';

interface RowEditor {
  values: RowDraft;
  direction: RowDirection;
  inherited: Record<SpacingField, boolean>;
}

const MAX_ROW_COUNT = 32767;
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
  areaSqm: planArea(plan.area_usage_sqm, system),
});

const parseRowCount = (value: string): number | null => {
  const trimmed = value.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const count = Number(trimmed);
  return count >= 1 && count <= MAX_ROW_COUNT ? count : null;
};

/**
 * The plan's plant count and its optional explicit rows (#961): concise facts,
 * an opt-in editor with a live result, and an explicit, previewed way back to
 * the area estimate. Individual plants have their own section.
 */
export function PlantingPlanRows({ plan, projectId, editable, sourceSeasonId, locale, onSaved, onDirtyChange, demandField, onCloseDemandField }: PlantingPlanRowsProps) {
  const { t } = useTranslation(['plantingPlans', 'common', 'fields']);
  const measurements = useMeasurements();
  const { system } = measurements;
  const [editor, setEditor] = useState<RowEditor | null>(() => {
    if (!editable || !hasExplicitRows(plan) || !['row_length_m', 'row_spacing_m', 'in_row_spacing_m'].includes(demandField ?? '')) return null;
    const values = draftOf(plan, system);
    return { values, direction: preferredRowDirection(toPositiveNumber(plan.bed_dimensions?.length_m),
      toPositiveNumber(plan.bed_dimensions?.width_m)), inherited: {
      inRowSpacingCm: values.inRowSpacingCm === null, rowSpacingCm: values.rowSpacingCm === null,
    } };
  });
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

  const initial = draftOf(plan, system);
  const changeEditor = (next: RowEditor | null) => {
    setEditor(next);
    if (next === null && demandField) onCloseDemandField?.();
    onDirtyChange(next !== null && JSON.stringify(next.values) !== JSON.stringify(initial));
  };
  const withCalculatedArea = (values: RowDraft, direction: RowDirection): RowDraft => {
    const count = parseRowCount(values.rowCount);
    const length = enteredRowLength(values.rowLength);
    const effectiveRowM = toPositiveNumber(ownRowSpacingM(values.rowSpacingCm) ?? cropRowM);
    const calculated = rowsAreaSqm(count, length, effectiveRowM, {
      bedLengthM: bedLength, bedWidthM: bedWidth, bedAreaSqm: bedArea, direction,
    });
    return calculated === null ? values : { ...values, areaSqm: calculated };
  };
  const rowSuggestion = (direction: RowDirection, rowSpacingCm: number | null) => suggestNumericRows(
    bedLength, bedWidth, direction, allocation, toPositiveNumber(ownRowSpacingM(rowSpacingCm) ?? cropRowM),
  );
  const suggestedDraft = (values: RowDraft, direction: RowDirection, keepUnknown = false): RowDraft => {
    const suggestion = rowSuggestion(direction, values.rowSpacingCm);
    const count = suggestion.count === null && keepUnknown ? values.rowCount
      : suggestion.count ? String(Math.min(suggestion.count, MAX_ROW_COUNT)) : '';
    return { ...values, rowLength: suggestion.length ?? (keepUnknown ? values.rowLength : null), rowCount: count };
  };
  const changeDraft = (values: RowDraft) => {
    if (editor) changeEditor({ ...editor, values });
  };
  const open = () => {
    setSaveError('');
    changeEditor({ values: rows ? initial : suggestedDraft(initial, defaultDirection), direction: defaultDirection,
      inherited: { inRowSpacingCm: initial.inRowSpacingCm === null, rowSpacingCm: initial.rowSpacingCm === null } });
  };
  const switchDirection = () => {
    if (!editor) return;
    const direction = editor.direction === 'along_length' ? 'across_width' : 'along_length';
    changeEditor({
      ...editor, values: withCalculatedArea(suggestedDraft(editor.values, direction), direction), direction,
    });
  };
  const defaults = suggestedDraft({ ...initial,
    inRowSpacingCm: cropInRowCm === null ? initial.inRowSpacingCm : null,
    rowSpacingCm: cropRowCm === null ? initial.rowSpacingCm : null,
    areaSqm: initial.areaSqm,
  }, defaultDirection, true);
  const restoreDefaults = () => changeEditor({ values: defaults, direction: defaultDirection,
    inherited: { inRowSpacingCm: defaults.inRowSpacingCm === null, rowSpacingCm: defaults.rowSpacingCm === null } });
  const changeSpacing = (field: SpacingField, value: number | null, cropValue: number | null) => {
    if (!editor) return;
    const inherits = value === null || editor.inherited[field];
    const nextValues = { ...editor.values, [field]: inherits && value === cropValue ? null : value };
    changeEditor({
      ...editor,
      inherited: { ...editor.inherited, [field]: inherits },
      values: field === 'rowSpacingCm' ? withCalculatedArea(nextValues, editor.direction) : nextValues,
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
          const message = t('rows.areaExceedsCapacity', {
            available: formatPlanArea(available, measurements),
            requested: formatPlanArea(requested, measurements),
          });
          if (capacity.succession_limit) {
            const limit = t('areaValidation.successionLimit', {
              count: capacity.succession_limit.min_days_after_harvest_start,
              crop: capacity.succession_limit.crop_label,
              date: formatCalendarDate(capacity.succession_limit.harvest_start_date),
            });
            return `${message} ${limit}`;
          }
          return message;
        }
      }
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
  const suggestion = editor ? rowSuggestion(editor.direction, editor.values.rowSpacingCm) : null;
  const noRowsFit = suggestion?.count === 0 && draft?.rowCount === ''
    && isSameMeasurement(rowLength, suggestion.length, 'length', system);
  const canReset = bedLength !== null || bedWidth !== null || cropInRowCm !== null || cropRowCm !== null;
  const ownInRowM = enteredMetres(toMetres(draft?.inRowSpacingCm ?? null), plan.in_row_spacing_m);
  const ownRowM = ownRowSpacingM(draft?.rowSpacingCm ?? null);
  const normalizedDraftArea = draft ? planArea(draft.areaSqm, system) : null;
  const areaChanged = draft !== null && !isSameMeasurement(normalizedDraftArea, initial.areaSqm, 'area', system);
  const areaEnlarged = areaChanged && normalizedDraftArea !== null
    && (initial.areaSqm === null || normalizedDraftArea > initial.areaSqm);
  // An incomplete draft is something to correct, even while it still equals the plan.
  const nothingToSave = JSON.stringify(draft) === JSON.stringify(initial) && rowCount !== null && rowLength !== null;

  // Saved plans whose stored area differs from the rows rule show a neutral suggestion (#3177).
  const savedRowCount = parseRowCount(initial.rowCount);
  const savedRowSpacingM = toPositiveNumber(ownRowSpacingM(initial.rowSpacingCm) ?? cropRowM);
  const expectedSavedArea = rows && !plan.layout && savedRowCount !== null && initial.rowLength !== null
    ? rowsAreaSqm(savedRowCount, initial.rowLength, savedRowSpacingM, {
      bedLengthM: bedLength, bedWidthM: bedWidth, bedAreaSqm: bedArea,
    })
    : null;
  const showAreaMismatch = editable && !draft && rows && !plan.layout
    && initial.areaSqm !== null && expectedSavedArea !== null
    && !isSameMeasurement(expectedSavedArea, initial.areaSqm, 'area', system);

  // Entries that do not parse are red while typing; missing ones only after a save attempt (#2711).
  const rowCountError = draft !== null && rowCount === null ? t('rows.invalid.rowCount') : '';
  const rowLengthError = draft !== null && rowLength === null ? t('rows.invalid.positive') : '';
  const positive = (value: number | null) => value !== null && value <= 0 ? t('rows.invalid.positive') : '';
  const fields = useSubmitFieldErrors({
    rowCount: rowCountError,
    rowLength: rowLengthError,
    inRow: positive(ownInRowM),
    rowSpacing: positive(ownRowM),
    areaSqm: positive(draft?.areaSqm ?? null),
  });
  if (plan.plant_count_method === 'individual') return null;

  const save = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!draft || nothingToSave || saving || plan.layout || !fields.validate() || rowCount === null || rowLength === null) return;
    const payload: Partial<PlantingPlan> = {
      row_count: rowCount, row_length_m: rowLength, in_row_spacing_m: ownInRowM, row_spacing_m: ownRowM,
      ...(areaChanged && normalizedDraftArea !== null ? { area_usage_sqm: normalizedDraftArea } : {}),
    };
    if (await patch(payload, areaEnlarged)) close();
  };
  const adjustArea = async () => {
    if (!showAreaMismatch || expectedSavedArea === null || initial.areaSqm === null || saving) return;
    await patch({ area_usage_sqm: expectedSavedArea }, expectedSavedArea > initial.areaSqm);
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
    const spacing = toPositiveNumber(ownInRowM ?? cropInRowM);
    const planned = spacing ? plantsInRows(rowCount, rowLength, spacing) : null;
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
  const areaHelperText = positiveError(draft?.areaSqm ?? null) ? t('rows.invalid.positive')
    : areaChanged && initial.areaSqm !== null && normalizedDraftArea !== null
      ? t('rows.areaChange', {
        from: areaValue(initial.areaSqm), to: areaValue(normalizedDraftArea), unit: measurements.unit('area'),
      })
      : undefined;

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
                onChange={event => {
                  if (editor) {
                    changeEditor({ ...editor, values: withCalculatedArea({ ...draft, rowCount: event.target.value }, editor.direction) });
                  }
                }}
                slotProps={{ htmlInput: { inputMode: 'numeric' } }} />
              <Stack direction="row" spacing={0.5} sx={{ alignItems: 'flex-start', minWidth: 0 }}>
                <MeasurementField kind="length" autoFocus={demandField === 'row_length_m'} size="small" fullWidth required label={fieldLabel('rowLength', 'length')} value={draft.rowLength}
                  disabled={saving} inputRef={fields.inputRefFor('rowLength')}
                  error={Boolean(fields.messageFor('rowLength')) || (draft.rowLength !== null && rowLength === null)}
                  helperText={fields.messageFor('rowLength') || (draft.rowLength !== null ? rowLengthError : '') || undefined}
                  onValueChange={value => {
                    if (editor) {
                      changeEditor({ ...editor, values: withCalculatedArea({ ...draft, rowLength: value }, editor.direction) });
                    }
                  }} />
                {canSwitch && <AppTooltip title={t('fields:graphical.cropLayout.switchDirection')} describeChild>
                  <span>
                    <IconButton aria-label={t('fields:graphical.cropLayout.switchDirection')} disabled={saving}
                      onClick={switchDirection} sx={{ minWidth: 44, minHeight: 44 }}>
                      <Rotate90DegreesCcwIcon fontSize="small" />
                    </IconButton>
                  </span>
                </AppTooltip>}
              </Stack>
              <MeasurementField kind="smallLength" autoFocus={demandField === 'in_row_spacing_m'} size="small" label={fieldLabel('inRowSpacing', 'smallLength')} value={inRowSpacingCm}
                disabled={saving} error={positiveError(ownInRowM)} inputRef={fields.inputRefFor('inRow')}
                helperText={positiveError(ownInRowM) ? t('rows.invalid.positive')
                  : inRowSpacingCm === null ? t('rows.required') : undefined}
                onValueChange={value => changeSpacing('inRowSpacingCm', value, cropInRowCm)} />
              <MeasurementField kind="smallLength" autoFocus={demandField === 'row_spacing_m'} size="small" label={fieldLabel('rowSpacing', 'smallLength')} value={rowSpacingCm}
                disabled={saving} error={positiveError(ownRowM)} inputRef={fields.inputRefFor('rowSpacing')}
                helperText={positiveError(ownRowM) ? t('rows.invalid.positive')
                  : rowSpacingCm === null ? t('rows.rowSpacingForArea') : undefined}
                onValueChange={value => changeSpacing('rowSpacingCm', value, cropRowCm)} />
              <MeasurementField kind="area" size="small" label={fieldLabel('areaSqm', 'area')} value={draft.areaSqm}
                disabled={saving} error={positiveError(draft.areaSqm)} inputRef={fields.inputRefFor('areaSqm')}
                helperText={areaHelperText}
                onValueChange={value => changeDraft({ ...draft, areaSqm: value })} />
            </Box>
            {!rows && editor && projectId && <ReuseRowSettings plan={plan} projectId={projectId} disabled={saving}
              target={{ length: bedLength, width: bedWidth, area: allocation, direction: editor.direction,
                cropRowSpacing: cropRowM, cropPlantSpacing: cropInRowM }}
              onApply={source => changeEditor({ direction: source.direction,
                values: { rowCount: String(source.count), rowLength: source.length,
                  inRowSpacingCm: toCentimetres(source.ownPlantSpacing), rowSpacingCm: toCentimetres(source.ownRowSpacing),
                  areaSqm: initial.areaSqm },
                inherited: { inRowSpacingCm: source.ownPlantSpacing === null, rowSpacingCm: source.ownRowSpacing === null } })} />}
            {hint && <Typography variant="body2" color="text.secondary">{hint}</Typography>}
            {noRowsFit && <Alert severity="info">{t('rows.noFullRow')}</Alert>}
            <Typography role="status" variant="body2">{preview}</Typography>
            {saveError && <Alert severity="error">{saveError}</Alert>}
            <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: 'wrap' }}>
              {canReset && <Button onClick={restoreDefaults} disabled={saving || JSON.stringify(draft) === JSON.stringify(defaults)}>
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
