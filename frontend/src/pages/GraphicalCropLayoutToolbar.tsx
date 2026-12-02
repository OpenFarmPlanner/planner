import { forwardRef, useId, useRef, useState, type Ref } from 'react';
import { Alert, Button, Dialog, DialogActions, DialogContent, DialogTitle, Popover, Stack, TextField, Typography } from '@mui/material';
import type { CropLayoutPlacementPreview } from '../api/types';
import { useTranslation } from '../i18n';
import { formatSeasonDate } from '../seasons/formatSeasonDate';
import {
  formatLocalizedNumber, formatLocalizedNumberForInput, getActiveFormattingLocale, parseLocalizedNumber,
} from '../utils/numberLocalization';
import { DraftHistoryButtons, GraphicalContextToolbar } from './GraphicalContextToolbar';
import type { RowDirection } from '../planting-plans/plantLayouts';
import { GraphicalRowDirectionField } from './GraphicalRowDirectionField';
import { GraphicalRowSpacingFields } from './GraphicalRowSpacingFields';
import { useFocusAfterMenu } from './useFocusAfterMenu';
import { getGraphicalPortalContainer } from './useGraphicalStageSize';
import {
  cropLayoutChanged, cropLayoutRows, cropLayoutSpacing, type CropLayoutEdit, type CropLayoutValues,
} from './useCropLayoutEdit';

const toInput = (value: number | null, locale: string) =>
  value === null ? '' : formatLocalizedNumberForInput(value, locale, { maximumFractionDigits: 3 });

// Match the backend's decimal allocation and plant-count rounding at exact halves.
function roundHalfEven(value: number): number {
  const floor = Math.floor(value);
  return Math.abs(value - floor - 0.5) <= 1e-8 ? floor + floor % 2 : Math.round(value);
}

/** A metre input that keeps unparsed text visible and reports null for it. */
function MetreField({ label, value, minimum, wide = false, disabled, inputRef, onChange }: {
  label: string;
  inputRef?: Ref<HTMLInputElement>;
  /** Room for a longer label. */
  wide?: boolean;
  disabled: boolean;
  value: number | null;
  /** The smallest valid value: 0 for an offset, above 0 for a size. */
  minimum: 'zero' | 'positive';
  onChange: (value: number | null) => void;
}) {
  const locale = getActiveFormattingLocale();
  const [text, setText] = useState(() => toInput(value, locale));
  const parse = (input: string) => {
    const parsed = parseLocalizedNumber(input, locale);
    if (parsed === null || Math.abs(parsed * 100 - Math.round(parsed * 100)) > 1e-8) return null;
    return minimum === 'zero' ? (parsed >= 0 ? parsed : null) : (parsed > 0 ? parsed : null);
  };
  const [shown, setShown] = useState(value);
  if (shown !== value) {
    setShown(value);
    if (value !== null && parse(text) !== value) setText(toInput(value, locale));
  }
  return (
    <TextField size="small" required label={label} value={text} inputRef={inputRef} disabled={disabled}
      error={value === null && text !== ''}
      slotProps={{ htmlInput: { inputMode: 'decimal' } }} sx={{ minWidth: 0, width: wide ? 152 : 112 }}
      onChange={event => { setText(event.target.value); onChange(parse(event.target.value)); }} />
  );
}

/**
 * The contextual toolbar of a selected crop layout (#1582): exact size and
 * offset in the bed, the resulting rows, Save and Cancel.
 */
export const GraphicalCropLayoutToolbar = forwardRef<HTMLElement, {
  edit: CropLayoutEdit;
  saving: boolean;
  locked?: boolean;
  error: string | null;
  recovery?: { draft: boolean; onReload: () => void };
  problem: string | null;
  onChange: (values: CropLayoutValues) => void;
  onChangeDirection: (direction: RowDirection) => void;
  onSave: () => void;
  onCancel: () => void;
  onEscape: () => void;
  confirmation: CropLayoutPlacementPreview | null;
  onConfirm: () => void;
  onDismissConfirmation: () => void;
  /** Undo and redo of the draft (#1780). */
  history?: { canUndo: boolean; canRedo: boolean; onUndo: () => void; onRedo: () => void };
  /** An input lost the focus: its typed value ends as one step. */
  onInputsBlur?: () => void;
}>(function GraphicalCropLayoutToolbar({
  edit, saving, error, problem, onChange, onChangeDirection, onSave, onCancel, onEscape, history, onInputsBlur,
  confirmation, onConfirm, onDismissConfirmation, recovery, locked = false,
}, ref) {
  const { t } = useTranslation(['fields', 'hierarchy', 'plantingPlans', 'common']);
  const locale = getActiveFormattingLocale();
  const lengthInput = useRef<HTMLInputElement>(null);
  const spacingId = useId();
  const [spacingAnchor, setSpacingAnchor] = useState<HTMLButtonElement | null>(null);
  useFocusAfterMenu(lengthInput, edit.focusInputs && !locked);
  const { values } = edit;
  const complete = Object.values(values).every(value => value !== null);
  const placing = edit.placingExisting || Boolean(edit.creation);
  const canSave = complete && !problem && !saving && !locked && !recovery?.draft && (placing || cropLayoutChanged(edit));
  const inputsDisabled = saving || locked;
  const rows = cropLayoutRows(edit);
  const area = values.widthM !== null && values.lengthM !== null
    ? roundHalfEven(values.widthM * values.lengthM * 100) / 100 : null;
  const density = edit.creation?.plantsPerSqm;
  const spacing = cropLayoutSpacing(values);
  const recommendedSpacing = edit.plan.layout_recommended_spacing;
  const tighter = spacing && recommendedSpacing
    && (spacing.in_row_m < recommendedSpacing.in_row_m || spacing.row_m < recommendedSpacing.row_m);
  const set = (name: Exclude<keyof CropLayoutValues, 'direction'>) => (value: number | null) => onChange({ ...values, [name]: value });
  const number = (value: number, digits = 2) => formatLocalizedNumber(value, locale, { maximumFractionDigits: digits });
  const changeText = (before: string | number | null, after: string | number | null, digits?: number) => (
    [before, after].map(value => value === null ? '—' : number(Number(value), digits)).join(' → ')
  );
  return <>
    <GraphicalContextToolbar ref={ref} label={placing ? t('fields:graphical.cropLayout.place')
      : t('fields:graphical.cropLayout.title', { name: edit.name })}
      title={edit.name} locked={locked} testId="graphical-crop-layout"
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
        {!locked && <Button type="submit" form="graphical-crop-layout-form" variant="contained" disabled={!canSave}
          sx={{ minHeight: 44 }}>{t('common:actions.save')}</Button>}
      </>}>
      <Stack id="graphical-crop-layout-form" component="form" noValidate direction="row"
        sx={{ alignItems: 'center', flexWrap: 'wrap', columnGap: 1, rowGap: 1, minWidth: 0 }}
        onBlur={() => onInputsBlur?.()}
        onSubmit={event => {
          event.preventDefault();
          if (canSave) onSave();
        }}>
        {placing && edit.plan.planting_date && <Typography variant="body2" color="text.secondary">
          {formatSeasonDate(edit.plan.planting_date, locale)}
        </Typography>}
        <MetreField label={t('hierarchy:columns.length')} value={values.lengthM} minimum="positive" disabled={inputsDisabled}
          inputRef={lengthInput} onChange={set('lengthM')} />
        <MetreField label={t('hierarchy:columns.width')} value={values.widthM} minimum="positive" disabled={inputsDisabled}
          onChange={set('widthM')} />
        <MetreField label={t('fields:graphical.cropLayout.offsetAlong')} value={values.yM} minimum="zero" wide disabled={inputsDisabled}
          onChange={set('yM')} />
        <MetreField label={t('fields:graphical.cropLayout.offsetAcross')} value={values.xM} minimum="zero" wide disabled={inputsDisabled}
          onChange={set('xM')} />
        {values.direction && <>
          <GraphicalRowDirectionField direction={values.direction} disabled={inputsDisabled} onChange={onChangeDirection} />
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
        {placing && area !== null && <Typography variant="body2">
          {t('fields:graphical.cropLayout.allocationArea', { value: number(area) })}
          {edit.plan.layout?.kind === 'area' && area > 0 && density ? ` · ${t('fields:graphical.cropLayout.allocationPlants', {
            value: number(roundHalfEven(area * density), 0),
          })}` : null}
        </Typography>}
        {rows && rows.rowCount > 0 && (
          <Typography variant="body2" role="status" data-testid="crop-layout-rows" sx={{ whiteSpace: 'nowrap' }}>
            {t('plantingPlans:placement.rowsPreview', {
              count: rows.rowCount, rows: number(rows.rowCount, 0), length: number(rows.rowLengthM),
              plants: number(rows.rowCount * rows.plantsPerRow, 0),
            })}
          </Typography>
        )}
      </Stack>
    </GraphicalContextToolbar>
    {confirmation && <Dialog open onClose={onDismissConfirmation} aria-labelledby="crop-layout-allocation-title"
      container={getGraphicalPortalContainer()}>
      <DialogTitle id="crop-layout-allocation-title">{t('fields:graphical.cropLayout.confirmAllocation')}</DialogTitle>
      <DialogContent>
        <Stack spacing={0.75}>
          <Typography>{edit.name}</Typography>
          <Typography>{t('fields:graphical.cropLayout.allocationArea', {
            value: changeText(confirmation.before.area_sqm, confirmation.after.area_sqm),
          })}</Typography>
          {confirmation.after.row_count !== null && <Typography>{t('fields:graphical.cropLayout.allocationRows', {
            count: changeText(confirmation.before.row_count, confirmation.after.row_count, 0),
            metres: changeText(confirmation.before.row_metres, confirmation.after.row_metres, 3),
          })}</Typography>}
          <Typography>{t('fields:graphical.cropLayout.allocationPlants', {
            value: changeText(confirmation.before.plants, confirmation.after.plants, 0),
          })}</Typography>
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button onClick={onDismissConfirmation} autoFocus>{t('common:actions.cancel')}</Button>
        <Button onClick={onConfirm} variant="contained" disabled={inputsDisabled}>
          {edit.placingExisting ? t('fields:graphical.cropLayout.place') : t('common:actions.save')}
        </Button>
      </DialogActions>
    </Dialog>}
  </>;
});
