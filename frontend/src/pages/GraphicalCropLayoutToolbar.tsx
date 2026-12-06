import { forwardRef, useEffect, useId, useRef, useState, type Ref } from 'react';
import { Alert, Button, Dialog, DialogActions, DialogContent, DialogTitle, Popover, Stack, TextField, Typography } from '@mui/material';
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
import { CropLayoutCorrectionContent } from '../planting-plans/CropLayoutCorrectionContent';
import { generateRows, rowLayoutMargins, type RowDirection } from '../planting-plans/plantLayouts';
import { GraphicalPlacementOptions } from './GraphicalPlacementOptions';
import { GraphicalRowDirectionField } from './GraphicalRowDirectionField';
import { GraphicalRowSpacingFields } from './GraphicalRowSpacingFields';
import { positiveMetres, rowSpacingDiagnostics } from './plantingSpacingDiagnostics';
import { useFocusAfterMenu } from './useFocusAfterMenu';
import { getGraphicalPortalContainer } from './useGraphicalStageSize';
import {
  cropLayoutChanged, cropLayoutDirection, cropLayoutFromEdit, cropLayoutRect, cropLayoutRows, cropLayoutSpacing,
  type CropLayoutConfirmation, type CropLayoutEdit, type CropLayoutValues,
} from './useCropLayoutEdit';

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
  targetName?: string;
  plantsPerSqm?: number | null;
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
}>(function GraphicalCropLayoutToolbar({
  edit, targetName, plantsPerSqm, saving, error, problem, onChange, onChangeDirection, onSave, onCancel, onEscape, history, onInputsBlur,
  confirmation, onConfirm, onDismissConfirmation, recovery,
}, ref) {
  const { t } = useTranslation(['fields', 'hierarchy', 'plantingPlans', 'common']);
  const locale = getActiveFormattingLocale();
  const lengthInput = useRef<HTMLInputElement>(null);
  const spacingId = useId();
  const formId = useId();
  const [spacingAnchor, setSpacingAnchor] = useState<HTMLButtonElement | null>(null);
  const { values } = edit;
  type Metric = 'xM' | 'yM' | 'lengthM' | 'widthM';
  const [unparsed, setUnparsed] = useState<Partial<Record<Metric, number | null>>>({});
  const hasInvalidMetric = (Object.keys(unparsed) as Metric[]).some(key => unparsed[key] === values[key]);
  const isSingleRow = values.angleDeg !== undefined;
  const complete = Object.values(values).every(value => value !== null);
  const placing = edit.placingExisting || Boolean(edit.creation);
  const layout = cropLayoutFromEdit(edit);
  const hasPlacementOptions = Boolean(edit.creation || edit.plan.layout?.procedural);
  const disclosure = useRef<HTMLButtonElement>(null);
  useFocusAfterMenu(lengthInput, edit.focusInputs, disclosure);
  const canSave = complete && !hasInvalidMetric && !problem && !saving && !recovery?.draft && (placing || cropLayoutChanged(edit));
  const inputsDisabled = saving;
  const rows = cropLayoutRows(edit);
  const area = values.widthM !== null && values.lengthM !== null
    ? roundHalfEven(values.widthM * values.lengthM * 100) / 100 : null;
  const density = edit.creation?.plantsPerSqm ?? plantsPerSqm;
  const plantCount = layout?.kind === 'rows' ? rows?.plantCount ?? null
    : edit.plan.plants_count != null && area === Number(edit.plan.area_usage_sqm) ? edit.plan.plants_count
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
  const linkedSpacing = (recommendedRowSpacing === null || recommendedRowSpacing === recommendedPlantSpacing)
    && (values.rowSpacingM === values.inRowSpacingM || values.rowSpacingM === undefined);
  const effectiveMargins = rowLayoutMargins(cropLayoutRect(values), layout?.direction ?? 'along_length',
    { in_row_m: values.inRowSpacingM ?? 0, row_m: values.rowSpacingM ?? 0 },
    { ...values, plantDiameterM: values.plantDiameterM ?? undefined });
  const margins = {
    marginWidth: values.marginWidthM === undefined ? values.marginM : values.marginWidthM,
    marginLength: values.marginLengthM === undefined ? values.marginM : values.marginLengthM,
  };
  const canResetSpacing = recommendedPlantSpacing !== null && values.inRowSpacingM !== recommendedPlantSpacing
    || recommendedRowSpacing !== null && values.rowSpacingM !== recommendedRowSpacing;
  const availableRows = layout?.kind === 'rows' && !layout.procedural && spacing && values.widthM && values.lengthM
    ? generateRows({ widthM: values.widthM, lengthM: values.lengthM, direction: layout.direction ?? 'along_length',
      inRowSpacingM: spacing.in_row_m, rowSpacingM: spacing.row_m, marginM: values.marginM })
    : null;
  const count = rows && rows.rowCount > 0 ? <span data-testid="crop-layout-rows">
    {t('plantingPlans:placement.rowsPreview', {
      count: rows.rowCount, rows: number(rows.rowCount, 0), length: number(rows.rowLengthM), plants: number(rows.plantCount, 0),
    })}
  </span> : plantCount == null ? undefined
    : t('plantingPlans:rows.previewPlants', { count: plantCount, formatted: number(plantCount, 0) });
  return <>
    <GraphicalPlantingEditor ref={ref} initiallyExpanded={placing || Boolean(edit.proposed)} disclosureRef={disclosure}
      collapsedFeedback={values.lengthM == null || values.widthM == null ? t('fields:graphical.dimensions.invalid') : null}
      target={[targetName && t('fields:individualPlants.tools.target', { name: targetName }),
        edit.proposed && t('fields:graphical.cropLayout.automatic')].filter(Boolean).join(' · ')}
      count={count} label={edit.proposed ? t('fields:graphical.cropLayout.automatic') : placing ? t('fields:graphical.cropLayout.place')
      : t('fields:graphical.cropLayout.title', { name: edit.name })}
      title={edit.name} testId="graphical-crop-layout"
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
        {history && (history.canUndo || history.canRedo) && (
          <DraftHistoryButtons canUndo={history.canUndo} canRedo={history.canRedo} disabled={saving}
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
        <MetreField label={t('fields:individualPlants.x')} {...metric('xM')} min={0} />
        <MetreField label={t('fields:individualPlants.y')} {...metric('yM')} min={0} precision={9} />
        <MetreField label={t('hierarchy:columns.length')} {...metric('lengthM')} min={1e-9} precision={9} inputRef={lengthInput} />
        <MetreField label={t('hierarchy:columns.width')} {...metric('widthM')} disabled={inputsDisabled || isSingleRow} />
        {edit.plan.bed != null && edit.plan.layout?.kind === 'area' && !edit.plan.layout.procedural && (
          <Button size="small" disabled={inputsDisabled} aria-pressed={Boolean(values.direction)}
            onClick={() => onChange(values.direction
              ? { ...values, direction: undefined, plantLimit: undefined, rowSpacingM: undefined, inRowSpacingM: undefined, marginM: undefined }
              : { ...values, direction: 'along_length',
                rowSpacingM: edit.plan.row_spacing_m ? Number(edit.plan.row_spacing_m) : recommendedRowSpacing,
                inRowSpacingM: edit.plan.in_row_spacing_m ? Number(edit.plan.in_row_spacing_m) : recommendedPlantSpacing })}>
            {t('plantingPlans:placement.rows')}
          </Button>
        )}
        {layout?.kind === 'rows' && <>
          <GraphicalRowDirectionField direction={cropLayoutDirection({ ...values, direction: layout.direction })}
            disabled={inputsDisabled} onChange={onChangeDirection} />
          {availableRows && !isSingleRow && <LocalizedDecimalField size="small" inputMode="numeric"
            label={t('plantingPlans:rows.fields.rowCount')} disabled={inputsDisabled}
            value={values.plantLimit === null ? null : rows?.rowCount} error={values.plantLimit === null}
            onValueChange={count => onChange({ ...values, plantLimit: count === availableRows.rowCount ? undefined
              : count && Number.isInteger(count) && count > 0 && count <= availableRows.rowCount
                ? count * availableRows.plantsPerRow : null })}
            onInvalidValue={() => onChange({ ...values, plantLimit: null })} />}
          {!hasPlacementOptions && <>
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
        {(edit.plan.planting_date || hasPlacementOptions) && <Stack component="section" spacing={0.75}
          sx={{ width: '100%', minWidth: 0 }} aria-label={t('fields:individualPlants.planSection')}>
          <Typography component="h3" variant="subtitle2">{t('fields:individualPlants.planSection')}</Typography>
          {edit.plan.planting_date && <Typography variant="body2" color="text.secondary">
            {formatSeasonDate(edit.plan.planting_date, locale)}
          </Typography>}
          {hasPlacementOptions && <>
              <LocalizedDecimalField size="small" label={t('fields:individualPlants.canopy')} disabled={inputsDisabled}
                value={values.plantDiameterM || null} error={values.plantDiameterM === null}
                onValueChange={value => onChange({ ...values, plantDiameterM: value === null ? 0
                  : value >= 0.01 && value <= 99999.99
                    && Math.abs(value * 100 - Math.round(value * 100)) < 1e-8 ? value : null })}
                onInvalidValue={() => onChange({ ...values, plantDiameterM: null })} />
          <Typography variant="body2" color="text.secondary">
            {recommendedPlantSpacing === null ? t('fields:individualPlants.tools.noSpacingRecommendation')
              : t('fields:individualPlants.spacing', { distance: number(recommendedPlantSpacing, 3) })}
          </Typography>
          </>}
        </Stack>}
        {hasPlacementOptions && <Stack spacing={0.75} sx={{ width: '100%', minWidth: 0 }}>
          <Disclosure label={t('fields:individualPlants.tools.options')} buttonProps={{ sx: { minHeight: 44 } }}>
            <Stack spacing={1.5}>
              <GraphicalPlacementOptions
                spacing={{ inRowSpacingM: values.inRowSpacingM ?? null, rowSpacingM: values.rowSpacingM ?? null }}
                disabled={inputsDisabled}
                onSpacingChange={(field, value) => onChange({ ...values, [field]: value,
                  ...(field === 'inRowSpacingM' && linkedSpacing && { rowSpacingM: value }) })}
                onSpacingReset={canResetSpacing ? () => onChange({
                  ...values,
                  inRowSpacingM: recommendedPlantSpacing ?? values.inRowSpacingM,
                  rowSpacingM: recommendedRowSpacing ?? (linkedSpacing ? recommendedPlantSpacing : null) ?? values.rowSpacingM,
                }) : undefined}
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
