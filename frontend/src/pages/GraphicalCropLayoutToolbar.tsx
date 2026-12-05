import { forwardRef, useId, useRef, useState, type Ref } from 'react';
import { Alert, Button, Dialog, DialogActions, DialogContent, DialogTitle, Popover, Stack, TextField, Typography } from '@mui/material';
import { useTranslation } from '../i18n';
import { Disclosure } from '../components/Disclosure';
import { LocalizedDecimalField } from '../components/inputs/LocalizedDecimalField';
import { formatSeasonDate } from '../seasons/formatSeasonDate';
import {
  formatLocalizedNumber, formatLocalizedNumberForInput, getActiveFormattingLocale, parseLocalizedNumber,
} from '../utils/numberLocalization';
import { DraftHistoryButtons } from './GraphicalContextToolbar';
import { GraphicalPlantingEditor } from './GraphicalPlantingEditor';
import { CropLayoutCorrectionContent } from '../planting-plans/CropLayoutCorrectionContent';
import { automaticRowMargins, type RowDirection } from '../planting-plans/plantLayouts';
import { GraphicalPlacementOptions } from './GraphicalPlacementOptions';
import { GraphicalRowDirectionField } from './GraphicalRowDirectionField';
import { GraphicalRowSpacingFields } from './GraphicalRowSpacingFields';
import { useFocusAfterMenu } from './useFocusAfterMenu';
import { getGraphicalPortalContainer } from './useGraphicalStageSize';
import {
  cropLayoutChanged, cropLayoutDirection, cropLayoutFromEdit, cropLayoutRect, cropLayoutRows, cropLayoutSpacing,
  type CropLayoutConfirmation, type CropLayoutEdit, type CropLayoutValues,
} from './useCropLayoutEdit';

const toInput = (value: number | null, locale: string) =>
  value === null ? '' : formatLocalizedNumberForInput(value, locale, { maximumFractionDigits: 3 });

// Match the backend's decimal allocation and plant-count rounding at exact halves.
function roundHalfEven(value: number): number {
  const floor = Math.floor(value);
  return Math.abs(value - floor - 0.5) <= 1e-8 ? floor + floor % 2 : Math.round(value);
}

/** A metre input that keeps unparsed text visible and reports null for it. */
function MetreField({ label, value, disabled, inputRef, onChange }: {
  label: string;
  inputRef?: Ref<HTMLInputElement>;
  disabled: boolean;
  value: number | null;
  onChange: (value: number | null) => void;
}) {
  const locale = getActiveFormattingLocale();
  const [text, setText] = useState(() => toInput(value, locale));
  const parse = (input: string) => {
    const parsed = parseLocalizedNumber(input, locale);
    if (parsed === null || Math.abs(parsed * 100 - Math.round(parsed * 100)) > 1e-8) return null;
    return parsed > 0 ? parsed : null;
  };
  const [shown, setShown] = useState(value);
  if (shown !== value) {
    setShown(value);
    if (value !== null && parse(text) !== value) setText(toInput(value, locale));
  }
  return (
    <TextField size="small" required label={label} value={text} inputRef={inputRef} disabled={disabled}
      error={value === null && text !== ''}
      slotProps={{ htmlInput: { inputMode: 'decimal' } }} sx={{ minWidth: 0, width: 112 }}
      onChange={event => { setText(event.target.value); onChange(parse(event.target.value)); }} />
  );
}

/**
 * The contextual toolbar of a selected crop layout (#1582): measurements,
 * plant spacing and the resulting rows.
 */
export const GraphicalCropLayoutToolbar = forwardRef<HTMLElement, {
  edit: CropLayoutEdit;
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
  edit, plantsPerSqm, saving, error, problem, onChange, onChangeDirection, onSave, onCancel, onEscape, history, onInputsBlur,
  confirmation, onConfirm, onDismissConfirmation, recovery,
}, ref) {
  const { t } = useTranslation(['fields', 'hierarchy', 'plantingPlans', 'common']);
  const locale = getActiveFormattingLocale();
  const lengthInput = useRef<HTMLInputElement>(null);
  const spacingId = useId();
  const formId = useId();
  const [spacingAnchor, setSpacingAnchor] = useState<HTMLButtonElement | null>(null);
  const { values } = edit;
  const isSingleRow = values.angleDeg !== undefined;
  const complete = Object.values(values).every(value => value !== null);
  const placing = edit.placingExisting || Boolean(edit.creation);
  const layout = cropLayoutFromEdit(edit);
  const hasPlacementOptions = Boolean(edit.creation || edit.plan.layout?.procedural);
  const disclosure = useRef<HTMLButtonElement>(null);
  useFocusAfterMenu(lengthInput, edit.focusInputs, disclosure);
  const canSave = complete && !problem && !saving && !recovery?.draft && (placing || cropLayoutChanged(edit));
  const inputsDisabled = saving;
  const rows = cropLayoutRows(edit);
  const area = values.widthM !== null && values.lengthM !== null
    ? roundHalfEven(values.widthM * values.lengthM * 100) / 100 : null;
  const density = edit.creation?.plantsPerSqm ?? plantsPerSqm;
  const plantCount = rows ? rows.plantCount
    : edit.plan.plants_count != null && area === Number(edit.plan.area_usage_sqm) ? edit.plan.plants_count
    : density && area != null ? Math.round(area * density) : null;
  const spacing = cropLayoutSpacing(values);
  const set = (name: 'lengthM' | 'widthM') => (value: number | null) => onChange({ ...values, [name]: value });
  const number = (value: number, digits = 2) => formatLocalizedNumber(value, locale, { maximumFractionDigits: digits });
  const recommendedPlantSpacing = edit.plan.layout_recommended_spacing?.in_row_m ?? null;
  const recommendedRowSpacing = edit.plan.layout_recommended_spacing?.row_m ?? null;
  const tighter = spacing && ((recommendedPlantSpacing !== null && spacing.in_row_m < recommendedPlantSpacing)
    || (recommendedRowSpacing !== null && spacing.row_m < recommendedRowSpacing));
  const linkedSpacing = (recommendedRowSpacing === null || recommendedRowSpacing === recommendedPlantSpacing)
    && (values.rowSpacingM === values.inRowSpacingM || values.rowSpacingM === undefined);
  const effectiveMargins = automaticRowMargins(cropLayoutRect(values), layout?.direction ?? 'along_length',
    { in_row_m: values.inRowSpacingM ?? 0, row_m: values.rowSpacingM ?? 0 }, values.plantDiameterM ?? undefined);
  const margins = {
    marginWidth: values.marginWidthM === undefined ? values.marginM : values.marginWidthM,
    marginLength: values.marginLengthM === undefined ? values.marginM : values.marginLengthM,
  };
  const canResetSpacing = recommendedPlantSpacing !== null && values.inRowSpacingM !== recommendedPlantSpacing
    || recommendedRowSpacing !== null && values.rowSpacingM !== recommendedRowSpacing;
  return <>
    <GraphicalPlantingEditor ref={ref} initiallyExpanded={placing} disclosureRef={disclosure}
      collapsedFeedback={values.lengthM == null || values.widthM == null ? t('fields:graphical.dimensions.invalid') : null}
      count={plantCount == null ? undefined : t('plantingPlans:rows.previewPlants', { count: plantCount, formatted: number(plantCount, 0) })} label={placing ? t('fields:graphical.cropLayout.place')
      : t('fields:graphical.cropLayout.title', { name: edit.name })}
      title={edit.name} testId="graphical-crop-layout"
      footer={error || problem ? <Alert severity="error" sx={{ py: 0 }} action={recovery && (
        <Button color="inherit" size="small" onClick={recovery.onReload} disabled={saving}>
          {t(recovery.draft ? 'fields:graphicConflict.discardDraft' : 'fields:graphicConflict.refresh')}
        </Button>
      )}>{error ?? problem}</Alert> : tighter &&
        <Typography variant="body2" color="text.secondary">{t('fields:graphical.cropLayout.tighterSpacing')}</Typography>}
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
        onSubmit={event => {
          event.preventDefault();
          if (canSave) onSave();
        }}>
        {edit.plan.planting_date && <Typography variant="body2" color="text.secondary">
          {formatSeasonDate(edit.plan.planting_date, locale)}
        </Typography>}
        <MetreField label={t('hierarchy:columns.length')} value={values.lengthM} disabled={inputsDisabled}
          inputRef={lengthInput} onChange={set('lengthM')} />
        <MetreField label={t('hierarchy:columns.width')} value={values.widthM} disabled={inputsDisabled || isSingleRow}
          onChange={set('widthM')} />
        {layout?.kind === 'rows' && <>
          <GraphicalRowDirectionField direction={cropLayoutDirection({ ...values, direction: layout.direction })}
            disabled={inputsDisabled} onChange={onChangeDirection} />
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
        {hasPlacementOptions && <Stack spacing={0.75} sx={{ width: '100%', minWidth: 0 }}>
          <Typography variant="body2" color="text.secondary">
            {recommendedPlantSpacing === null ? t('fields:individualPlants.tools.noSpacingRecommendation')
              : t('fields:individualPlants.spacing', { distance: number(recommendedPlantSpacing, 3) })}
          </Typography>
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
                effectiveMargins={{ marginWidth: margins.marginWidth ?? effectiveMargins.marginWidth,
                  marginLength: margins.marginLength ?? effectiveMargins.marginLength }}
                onMarginChange={(field, value) => onChange({ ...values, marginM: undefined,
                  marginWidthM: field === 'marginWidth' ? value : margins.marginWidth,
                  marginLengthM: field === 'marginLength' ? value : margins.marginLength })}
                onMarginsReset={() => onChange({ ...values, marginM: undefined,
                  marginWidthM: undefined, marginLengthM: undefined })}
              />
              <LocalizedDecimalField size="small" label={t('fields:individualPlants.canopy')} disabled={inputsDisabled}
                value={values.plantDiameterM || null} error={values.plantDiameterM === null}
                onValueChange={value => onChange({ ...values, plantDiameterM: value === null ? 0
                  : value >= 0.01 && value <= 99999.99
                    && Math.abs(value * 100 - Math.round(value * 100)) < 1e-8 ? value : null })}
                onInvalidValue={() => onChange({ ...values, plantDiameterM: null })} />
            </Stack>
          </Disclosure>
        </Stack>}
        {area !== null && <Typography variant="body2">
          {t('fields:graphical.cropLayout.allocationArea', { value: number(area) })}
          {layout?.kind === 'area' && plantCount != null && ` · ${t('fields:graphical.cropLayout.allocationPlants', {
            value: number(plantCount, 0),
          })}`}
        </Typography>}
        {rows && rows.rowCount > 0 && (
          <Typography variant="body2" role="status" data-testid="crop-layout-rows" sx={{ overflowWrap: 'anywhere' }}>
            {t('plantingPlans:placement.rowsPreview', {
              count: rows.rowCount, rows: number(rows.rowCount, 0), length: number(rows.rowLengthM),
              plants: number(rows.plantCount, 0),
            })}
          </Typography>
        )}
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
