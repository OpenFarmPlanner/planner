import { forwardRef, useEffect, useId, useRef, useState, type Ref } from 'react';
import { Alert, Button, Checkbox, FormControlLabel, Dialog, DialogActions, DialogContent, DialogTitle, Popover, Stack, TextField, Typography } from '@mui/material';
import useEventCallback from '@mui/utils/useEventCallback';
import { useTranslation } from '../i18n';
import { Disclosure } from '../components/Disclosure';
import { LocalizedDecimalField } from '../components/inputs/LocalizedDecimalField';
import { formatSeasonDate } from '../seasons/formatSeasonDate';
import {
  formatLocalizedNumber, formatLocalizedNumberForInput, getActiveFormattingLocale, parseLocalizedNumber,
} from '../utils/numberLocalization';
import { DraftHistoryButtons } from './GraphicalContextToolbar';
import { GraphicalPlantingEditor } from './GraphicalPlantingEditor';
import { GraphicalPlantingSpacingNotice } from './GraphicalPlantingSpacingNotice';
import { ReuseRowSettings } from '../planting-plans/ReuseRowSettings';
import { CropLayoutCorrectionContent } from '../planting-plans/CropLayoutCorrectionContent';
import { preferredRowDirection, rowLayoutMargins, type RowDirection } from '../planting-plans/plantLayouts';
import { GraphicalPlacementSpacing, GraphicalPlacementOptions } from './GraphicalPlacementOptions';
import { GraphicalRowDirectionField } from './GraphicalRowDirectionField';
import { GraphicalRowSpacingFields } from './GraphicalRowSpacingFields';
import { positiveMetres, rowSpacingDiagnostics } from './plantingSpacingDiagnostics';
import { useFocusAfterMenu } from './useFocusAfterMenu';
import { getGraphicalPortalContainer } from './useGraphicalStageSize';
import {
  activeCropLayout, cropLayoutChanged, cropLayoutDirection, cropLayoutPartSummaries, cropLayoutRect, cropLayoutRows,
  cropLayoutSpacing, isMultiPartCropLayout,
  type CropLayoutConfirmation, type CropLayoutEdit, type CropLayoutValues,
} from './useCropLayoutEdit';
import { GraphicalCropLayoutParts, type CropLayoutDrawing } from './GraphicalCropLayoutParts';

const toInput = (value: number | null, locale: string) =>
  value === null ? '' : formatLocalizedNumberForInput(value, locale, { maximumFractionDigits: 9 });

// Match the backend's decimal allocation and plant-count rounding at exact halves.
function roundHalfEven(value: number): number {
  const floor = Math.floor(value);
  return Math.abs(value - floor - 0.5) <= 1e-8 ? floor + floor % 2 : Math.round(value);
}

/** Preserve the last preview while an edited metric is incomplete. */
function MetreField({ label, value, precision = 2, min = 0.01, disabled, inputRef, onChange, onInvalid }: {
  label: string;
  inputRef?: Ref<HTMLInputElement>;
  disabled: boolean;
  value: number | null;
  precision?: number;
  min?: number;
  onChange: (value: number) => void;
  onInvalid: () => void;
}) {
  const locale = getActiveFormattingLocale();
  const [text, setText] = useState(() => toInput(value, locale));
  const parse = (input: string) => {
    if (/[.,]$/.test(input.trim())) return null;
    const parsed = parseLocalizedNumber(input, locale);
    if (parsed === null || Number(parsed.toFixed(precision)) !== parsed) return null;
    return parsed >= min ? parsed : null;
  };
  const confirmMetric = useEventCallback(onChange);
  useEffect(() => { if (value !== null) confirmMetric(value); }, [confirmMetric, value]);
  const [shown, setShown] = useState(value);
  if (shown !== value) {
    setShown(value);
    if (value !== null && parse(text) !== value) setText(toInput(value, locale));
  }
  return (
    <TextField size="small" required label={label} value={text} inputRef={inputRef} disabled={disabled}
      error={parse(text) === null}
      slotProps={{ htmlInput: { inputMode: 'decimal' } }} sx={{ minWidth: 0, width: 112 }}
      onChange={event => {
        setText(event.target.value);
        const metric = parse(event.target.value);
        if (metric === null) onInvalid();
        else onChange(metric);
      }} />
  );
}

/**
 * The contextual toolbar of a selected crop layout (#1582): measurements,
 * plant spacing and the resulting rows.
 */
export const GraphicalCropLayoutToolbar = forwardRef<HTMLElement, {
  edit: CropLayoutEdit;
  projectId?: number | null;
  targetName?: string;
  plantsPerSqm?: number | null;
  areaEstimate?: number | null;
  rowSettingsOnly?: boolean;
  saving: boolean;
  error: string | null;
  recovery?: { draft: boolean; onReload: () => void };
  problem: string | null;
  onChange: (values: CropLayoutValues) => void;
  onChangeDirection: (direction: RowDirection) => void;
  onSave: () => void;
  onCancel: () => void;
  onEscape: () => void;
  confirmation: CropLayoutConfirmation | null;
  onConfirm: () => void;
  onDismissConfirmation: () => void;
  /** Undo and redo of the draft (#1780). */
  history?: { canUndo: boolean; canRedo: boolean; onUndo: () => void; onRedo: () => void };
  /** An input lost the focus: its typed value ends as one step. */
  onInputsBlur?: () => void;
  /** The layouts of a plan drawn as several (#2299). */
  parts?: { onSelect: (index: number) => void; onRemove: (index: number) => void };
  /** The tool a new plan is drawn with, to draw its next layout. */
  drawing?: CropLayoutDrawing;
}>(function GraphicalCropLayoutToolbar({
  edit, projectId, targetName, plantsPerSqm, areaEstimate, rowSettingsOnly, saving, error, problem, onChange, onChangeDirection, onSave, onCancel, onEscape, history, onInputsBlur,
  confirmation, onConfirm, onDismissConfirmation, recovery, parts, drawing,
}, ref) {
  const { t } = useTranslation(['fields', 'hierarchy', 'plantingPlans', 'common']);
  const locale = getActiveFormattingLocale();
  const rowCheckbox = useRef<HTMLInputElement>(null);
  const lengthInput = useRef<HTMLInputElement>(null);
  const spacingId = useId();
  const formId = useId();
  const [spacingAnchor, setSpacingAnchor] = useState<HTMLButtonElement | null>(null);
  const { values } = edit;
  type Metric = 'xM' | 'yM' | 'lengthM' | 'widthM';
  const [unparsed, setUnparsed] = useState<Partial<Record<Metric, number | null>>>({});
  const hasInvalidMetric = (Object.keys(unparsed) as Metric[]).some(key => unparsed[key] === values[key]);
  const isSingleRow = values.angleDeg !== undefined;
  const optionalRows = edit.plan.bed != null && Boolean(edit.plan.layout) && !edit.plan.layout?.procedural && !isSingleRow;
  const complete = values.rowsDisabled ? cropLayoutRect(values) !== null : Object.values(values).every(value => value !== null);
  const placing = edit.placingExisting || Boolean(edit.creation);
  // Fields edit the selected layout; the count and area cover all layouts of the plan (#2299).
  const layout = activeCropLayout(edit);
  const multiPart = isMultiPartCropLayout(edit);
  const summaries = multiPart ? cropLayoutPartSummaries(edit) : null;
  const rowsEnabled = !values.rowsDisabled && (edit.plan.layout?.kind === 'rows' || values.direction !== undefined);
  const [dimensionsOpen, setDimensionsOpen] = useState(false);
  const hasPlacementOptions = Boolean(edit.creation || edit.plan.layout?.procedural || isSingleRow);
  const disclosure = useRef<HTMLButtonElement>(null);
  useFocusAfterMenu(optionalRows ? rowCheckbox : lengthInput, edit.focusInputs, disclosure);
  const canSave = complete && !hasInvalidMetric && !problem && !saving && !recovery?.draft && (placing || cropLayoutChanged(edit));
  const inputsDisabled = saving;
  const rows = cropLayoutRows(edit);
  const partAreas = summaries ? summaries.parts.map(part => part.widthM !== null && part.lengthM !== null
    ? part.widthM * part.lengthM : null) : [values.widthM !== null && values.lengthM !== null ? values.widthM * values.lengthM : null];
  const area = partAreas.every(value => value !== null)
    ? roundHalfEven(partAreas.reduce<number>((sum, value) => sum + value!, 0) * 100) / 100 : null;
  const density = edit.creation?.plantsPerSqm ?? plantsPerSqm;
  const plantCount = layout?.kind === 'rows' ? rows?.plantCount ?? null
    : edit.plan.plant_count_method !== 'rows' && edit.plan.plants_count != null && area === Number(edit.plan.area_usage_sqm) ? edit.plan.plants_count
    : areaEstimate != null && area === Number(edit.plan.area_usage_sqm) ? areaEstimate
    : density && area != null ? Math.round(area * density) : null;
  const spacing = cropLayoutSpacing(values);
  const metric = (key: Metric) => ({
    value: values[key], disabled: inputsDisabled,
    onChange: (value: number) => {
      setUnparsed(current => current[key] === undefined ? current : { ...current, [key]: undefined });
      if (value !== values[key]) onChange({ ...values, [key]: value });
    },
    onInvalid: () => setUnparsed(current => ({ ...current, [key]: values[key] })),
  });
  const number = (value: number, digits = 2) => formatLocalizedNumber(value, locale, { maximumFractionDigits: digits });
  const recommendedPlantSpacing = edit.plan.layout_recommended_spacing?.in_row_m ?? null;
  const recommendedRowSpacing = edit.plan.layout_recommended_spacing?.row_m ?? null;
  const spacingDiagnostics = rowSpacingDiagnostics(rows, spacing,
    { in_row_m: recommendedPlantSpacing, row_m: recommendedRowSpacing }, positiveMetres(values.plantDiameterM));
  // New single rows use the plant distance for their hidden pitch. Older rows may have a separate saved pitch.
  const linkedSpacing = isSingleRow
    ? Boolean(edit.creation || edit.plan.layout?.procedural && edit.original.rowSpacingM === edit.original.inRowSpacingM)
    : recommendedRowSpacing !== null && recommendedRowSpacing === recommendedPlantSpacing
      && (values.rowSpacingM === values.inRowSpacingM || values.rowSpacingM === undefined);
  const effectiveMargins = rowLayoutMargins(cropLayoutRect(values), layout?.direction ?? 'along_length',
    spacing ?? { in_row_m: values.inRowSpacingM ?? 0, row_m: values.rowSpacingM ?? 0 },
    { ...values, plantDiameterM: values.plantDiameterM ?? undefined });
  const margins = {
    marginWidth: values.marginWidthM === undefined ? values.marginM : values.marginWidthM,
    marginLength: values.marginLengthM === undefined ? values.marginM : values.marginLengthM,
  };
  const resetPitch = isSingleRow && linkedSpacing ? recommendedPlantSpacing : recommendedRowSpacing;
  const canResetSpacing = recommendedPlantSpacing !== null && values.inRowSpacingM !== recommendedPlantSpacing
    || !isSingleRow && recommendedRowSpacing !== null && values.rowSpacingM !== recommendedRowSpacing;
  const count = summaries ? summaries.rowCount !== null && summaries.plantCount !== null ? <span data-testid="crop-layout-rows">
    {t('fields:graphical.cropLayout.parts.total', {
      count: summaries.rowCount, rows: number(summaries.rowCount, 0), plants: number(summaries.plantCount, 0),
    })}
  </span> : undefined : rows && rows.rowCount > 0 ? <span data-testid="crop-layout-rows">
    {t('plantingPlans:placement.rowsPreview', {
      count: rows.rowCount, rows: number(rows.rowCount, 0), length: number(rows.rowLengthM), plants: number(rows.plantCount, 0),
    })}
  </span> : plantCount == null ? undefined
    : t('plantingPlans:rows.previewPlants', { count: plantCount, formatted: t('plantingPlans:rows.estimate', { value: number(plantCount, 0) }) });
  const metrics = <Stack direction="row" useFlexGap sx={{ flexWrap: 'wrap', gap: 1 }}>
        <MetreField label={t('fields:individualPlants.x')} {...metric('xM')} min={0} />
        <MetreField label={t('fields:individualPlants.y')} {...metric('yM')} min={0} precision={9} />
        <MetreField label={t('hierarchy:columns.length')} {...metric('lengthM')} min={1e-9} precision={9} inputRef={lengthInput} />
        <MetreField label={t('hierarchy:columns.width')} {...metric('widthM')} disabled={inputsDisabled || isSingleRow} />
  </Stack>;
  return <>
    <GraphicalPlantingEditor ref={ref} stableActions={optionalRows || hasPlacementOptions} initiallyExpanded={rowSettingsOnly || placing || Boolean(edit.proposed)} disclosureRef={disclosure}
      primaryControl={optionalRows ? expand => <FormControlLabel
          control={<Checkbox slotProps={{ input: { ref: rowCheckbox } }} checked={rowsEnabled} disabled={inputsDisabled}
            onChange={(_, checked) => {
              if (checked) expand();
              onInputsBlur?.();
              onChange(checked ? { ...values, rowsDisabled: undefined,
                direction: values.direction ?? preferredRowDirection(values.lengthM, values.widthM),
                rowSpacingM: values.rowSpacingM ?? recommendedRowSpacing,
                inRowSpacingM: values.inRowSpacingM ?? recommendedPlantSpacing }
                : { ...values, rowsDisabled: true });
              onInputsBlur?.();
            }} />}
          label={t('plantingPlans:rows.add')} /> : undefined}
      collapsedFeedback={values.lengthM == null || values.widthM == null ? t('fields:graphical.dimensions.invalid') : null}
      target={[targetName && t('fields:individualPlants.tools.target', { name: targetName }),
        edit.proposed && t('fields:graphical.cropLayout.automatic')].filter(Boolean).join(' · ')}
      count={count} label={edit.proposed ? t('fields:graphical.cropLayout.automatic') : placing ? t('fields:graphical.cropLayout.place')
      : t('fields:graphical.cropLayout.title', { name: edit.name })}
      title={rowSettingsOnly ? t('plantingPlans:rows.title') : edit.name} testId="graphical-crop-layout"
      footer={error || problem ? <Alert severity="error" sx={{ py: 0 }} action={recovery && (
        <Button color="inherit" size="small" onClick={recovery.onReload} disabled={saving}>
          {t(recovery.draft ? 'fields:graphicConflict.discardDraft' : 'fields:graphicConflict.refresh')}
        </Button>
      )}>{error ?? problem}</Alert> : hasInvalidMetric
        ? <Alert severity="error" sx={{ py: 0 }}>{t('fields:individualPlants.invalidMetric')}</Alert> : spacingDiagnostics.length > 0 &&
        <GraphicalPlantingSpacingNotice comparisons={spacingDiagnostics} />}
      onKeyDown={event => {
        if (event.key !== 'Escape' || spacingAnchor) return;
        event.preventDefault();
        event.stopPropagation();
        if (!saving) onEscape();
      }}
      actions={<>
        {history && (optionalRows || history.canUndo || history.canRedo) && (
          <DraftHistoryButtons showMobileRedo={optionalRows} canUndo={history.canUndo} canRedo={history.canRedo} disabled={saving}
            onUndo={history.onUndo} onRedo={history.onRedo} />
        )}
        <Button onClick={onCancel} disabled={saving} sx={{ minHeight: 44 }}>{t('common:actions.cancel')}</Button>
        <Button type="submit" form={formId} variant="contained" disabled={!canSave}
          sx={{ minHeight: 44 }}>{t('common:actions.save')}</Button>
      </>}>
      <Stack id={formId} component="form" noValidate direction="row"
        sx={{ alignItems: 'center', flexWrap: 'wrap', columnGap: 1, rowGap: 1, minWidth: 0 }}
        onBlur={() => onInputsBlur?.()}
        onKeyDown={event => {
          if (event.key === 'Enter' && !event.nativeEvent.isComposing && event.target instanceof HTMLInputElement) {
            event.preventDefault();
            event.target.blur();
          }
        }}
        onSubmit={event => {
          event.preventDefault();
          if (canSave) onSave();
        }}>
        {layout?.kind === 'rows' && <>
          <GraphicalRowDirectionField direction={cropLayoutDirection({ ...values, direction: layout.direction })}
            disabled={inputsDisabled} onChange={onChangeDirection} />
          {optionalRows && <LocalizedDecimalField size="small" inputMode="numeric" sx={{ width: 140, maxWidth: '100%' }}
            label={t('plantingPlans:rows.fields.rowCount')} disabled={inputsDisabled}
            value={values.requestedRows === undefined ? rows?.rowCount : values.requestedRows}
            error={values.requestedRows === null || Boolean(values.requestedRows && rows && values.requestedRows > rows.rowCount)}
            onValueChange={count => onChange({ ...values, plantLimit: undefined,
              requestedRows: count && Number.isInteger(count) && count > 0 && count <= 32767 ? count : null })}
            onInvalidValue={() => onChange({ ...values, requestedRows: null })} />}
          {optionalRows && <GraphicalRowSpacingFields compact
            values={{ inRowSpacingM: values.inRowSpacingM ?? null, rowSpacingM: values.rowSpacingM ?? null }}
            disabled={inputsDisabled} onChange={(field, value) => onChange({ ...values, [field]: value })}
            margin={{ value: values.marginM, onChange: marginM => onChange({ ...values, marginM }) }} />}
          {optionalRows && projectId && edit.plan.plant_count_method !== 'rows' && <ReuseRowSettings
            projectId={projectId} plan={edit.plan} disabled={inputsDisabled}
            target={{ length: values.lengthM, width: values.widthM, area,
              direction: layout.direction ?? 'along_length', cropRowSpacing: recommendedRowSpacing, cropPlantSpacing: recommendedPlantSpacing }}
            onApply={source => {
              onInputsBlur?.();
              onChange({ ...values, direction: source.direction, suggestDirection: undefined, marginM: undefined,
                rowSpacingM: source.pitch, inRowSpacingM: source.spacing,
                plantLimit: undefined, requestedRows: source.count });
              onInputsBlur?.();
            }} />}
          {!optionalRows && !hasPlacementOptions && <>
          <Button size="small" sx={{ minHeight: 44 }} disabled={inputsDisabled} aria-haspopup="dialog"
            aria-expanded={Boolean(spacingAnchor)} aria-controls={spacingAnchor ? spacingId : undefined}
            onClick={event => setSpacingAnchor(event.currentTarget)}>{t('fields:graphical.cropLayout.spacing')}</Button>
          <Popover open={Boolean(spacingAnchor)} anchorEl={spacingAnchor} onClose={() => setSpacingAnchor(null)}
            anchorOrigin={{ vertical: 'bottom', horizontal: 'left' }} container={getGraphicalPortalContainer()}
            slotProps={{ paper: { role: 'dialog', id: spacingId, 'aria-label': t('fields:graphical.cropLayout.spacing'),
              sx: { p: 1.5, maxWidth: 'calc(100vw - 32px)' } } }}>
            <GraphicalRowSpacingFields values={{ inRowSpacingM: values.inRowSpacingM ?? null, rowSpacingM: values.rowSpacingM ?? null }}
              disabled={inputsDisabled} onChange={(field, value) => onChange({ ...values, [field]: value })}
              margin={{ value: values.marginM, onChange: marginM => onChange({ ...values, marginM }) }} />
          </Popover>
          </>}
        </>}
        {parts && (drawing || summaries) && <GraphicalCropLayoutParts parts={summaries?.parts ?? []}
          active={edit.activePart ?? 0} disabled={inputsDisabled} drawing={drawing}
          onSelect={parts.onSelect} onRemove={parts.onRemove} />}
        {!rowSettingsOnly && (optionalRows ? <Disclosure label={t('plantingPlans:rows.positionDimensions')} expanded={dimensionsOpen}
          onExpandedChange={setDimensionsOpen} buttonProps={{ sx: { minHeight: 44 } }}>{metrics}</Disclosure> : metrics)}
        {!rowSettingsOnly && (edit.plan.planting_date || hasPlacementOptions) && <Stack component="section" spacing={0.75}
          sx={{ width: '100%', minWidth: 0 }} aria-label={t('fields:individualPlants.planSection')}>
          <Typography component="h3" variant="subtitle2">{t('fields:individualPlants.planSection')}</Typography>
          {edit.plan.planting_date && <Typography variant="body2" color="text.secondary">
            {formatSeasonDate(edit.plan.planting_date, locale)}
          </Typography>}
          {hasPlacementOptions && recommendedPlantSpacing !== null && <Typography variant="body2" color="text.secondary">
            {t('fields:individualPlants.spacing', { distance: number(recommendedPlantSpacing, 3) })}
          </Typography>}
        </Stack>}
        {hasPlacementOptions && <Stack spacing={0.75} sx={{ width: '100%', minWidth: 0 }}>
          <GraphicalPlacementSpacing singleRow={isSingleRow}
            spacing={{ inRowSpacingM: values.inRowSpacingM ?? null, rowSpacingM: values.rowSpacingM ?? null }}
            disabled={inputsDisabled}
            onSpacingChange={(field, value) => onChange({ ...values, [field]: value,
              ...(field === 'inRowSpacingM' && linkedSpacing && { rowSpacingM: value }) })}
            onSpacingReset={canResetSpacing ? () => onChange({
              ...values,
              inRowSpacingM: recommendedPlantSpacing ?? values.inRowSpacingM,
              rowSpacingM: !isSingleRow || linkedSpacing ? resetPitch ?? values.rowSpacingM : values.rowSpacingM,
            }) : undefined}
          />
          <Disclosure label={t('fields:individualPlants.tools.options')} buttonProps={{ sx: { minHeight: 44 } }}>
            <Stack spacing={1.5}>
              <LocalizedDecimalField size="small" label={t('fields:individualPlants.canopy')} disabled={inputsDisabled}
                value={values.plantDiameterM || null} error={values.plantDiameterM === null}
                onValueChange={value => onChange({ ...values, plantDiameterM: value === null ? 0
                  : value >= 0.01 && value <= 99999.99
                    && Math.abs(value * 100 - Math.round(value * 100)) < 1e-8 ? value : null })}
                onInvalidValue={() => onChange({ ...values, plantDiameterM: null })} />
              <GraphicalPlacementOptions disabled={inputsDisabled}
                limit={values.plantLimit} onLimitChange={plantLimit => onChange({ ...values, plantLimit })}
                margins={margins}
                effectiveMargins={effectiveMargins}
                onMarginChange={(field, value) => onChange({ ...values, marginM: undefined,
                  marginWidthM: field === 'marginWidth' ? value : margins.marginWidth,
                  marginLengthM: field === 'marginLength' ? value : margins.marginLength })}
                onMarginsReset={() => onChange({ ...values, marginM: undefined,
                  marginWidthM: undefined, marginLengthM: undefined })}
              />
            </Stack>
          </Disclosure>
        </Stack>}
        {area !== null && <Typography variant="body2">
          {t('fields:graphical.cropLayout.allocationArea', { value: number(area) })}
        </Typography>}
        {rows && rows.plantCount < rows.capacity &&
          <Typography role="status" variant="body2" color="text.secondary">
            {t('fields:individualPlants.tools.cappedPreview', {
              count: number(rows.plantCount, 0), capacity: number(rows.capacity, 0),
            })}
          </Typography>}
      </Stack>
    </GraphicalPlantingEditor>
    {confirmation && <Dialog open onClose={saving ? undefined : onDismissConfirmation}
      aria-labelledby="crop-layout-allocation-title" container={getGraphicalPortalContainer()}>
      <DialogTitle id="crop-layout-allocation-title">{t(confirmation.recorded_work
        ? 'fields:graphical.cropLayout.corrections.title' : 'fields:graphical.cropLayout.confirmAllocation')}</DialogTitle>
      <DialogContent>
        {confirmation.refreshed && <Alert severity="info" sx={{ mb: 1 }}>
          {t('fields:graphical.cropLayout.corrections.changed')}
        </Alert>}
        <Typography sx={{ mb: 1 }}>{edit.name}</Typography>
        <CropLayoutCorrectionContent preview={confirmation} planId={edit.plan.id} />
      </DialogContent>
      <DialogActions sx={{ flexWrap: 'wrap' }}>
        <Button onClick={onDismissConfirmation} disabled={saving} autoFocus>{t('common:actions.cancel')}</Button>
        <Button onClick={onConfirm} variant="contained" disabled={inputsDisabled}>
          {t(confirmation.recorded_work ? 'fields:graphical.cropLayout.corrections.confirm'
            : edit.placingExisting ? 'fields:graphical.cropLayout.place' : 'common:actions.save')}
        </Button>
      </DialogActions>
    </Dialog>}
  </>;
});
