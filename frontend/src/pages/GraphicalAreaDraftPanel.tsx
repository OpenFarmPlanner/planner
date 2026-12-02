import { forwardRef, useRef, useState, type KeyboardEvent, type Ref } from 'react';
import { Alert, Box, Button, IconButton, Paper, Stack, TextField, Typography } from '@mui/material';
import DeleteOutlineIcon from '@mui/icons-material/DeleteOutlineOutlined';
import OpenWithIcon from '@mui/icons-material/OpenWith';
import { AppTooltip } from '../components/AppTooltip';
import { useTranslation } from '../i18n';
import { normalizeAreaValue, parseAreaValue } from '../components/hierarchy/utils/hierarchyAreaParsing';
import { DraftHistoryButtons, GraphicalContextToolbar } from './GraphicalContextToolbar';
import { useFocusAfterMenu } from './useFocusAfterMenu';
import {
  formatLocalizedNumber, formatLocalizedNumberForInput, getActiveFormattingLocale, parseLocalizedNumber,
} from '../utils/numberLocalization';

const NUDGE_M = 1;
const FINE_NUDGE_M = 0.1;
const ARROWS: Record<string, [number, number]> = {
  ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1],
};

const toInput = (value: number | null, locale: string) =>
  value === null ? '' : formatLocalizedNumberForInput(value, locale, { maximumFractionDigits: 2 });

export interface AreaMeasurements {
  name: string;
  lengthM: number | null;
  widthM: number | null;
}

/**
 * Length and width inputs with the derived area, shared by the new-area form
 * and the dimension toolbar. Values changed elsewhere, by the resize handles
 * (#1636), replace what the inputs show; a typed value that does not parse
 * stays visible and reports null.
 */
export function MeasurementFields({ lengthM, widthM, autoFocus = false, compact = false, disabled = false,
  readOnly = false, allowPartial = false, requireComplete = false, lengthInputRef, onChange }: {
  lengthM: number | null;
  widthM: number | null;
  autoFocus?: boolean;
  disabled?: boolean;
  readOnly?: boolean;
  lengthInputRef?: Ref<HTMLInputElement>;
  allowPartial?: boolean;
  requireComplete?: boolean;
  /** Narrow inputs for a toolbar row. */
  compact?: boolean;
  onChange: (lengthM: number | null, widthM: number | null, valid: boolean) => void;
}) {
  const { t } = useTranslation(['fields', 'hierarchy']);
  const locale = getActiveFormattingLocale();
  const [inputs, setInputs] = useState(() => ({
    lengthM, widthM, length: toInput(lengthM, locale), width: toInput(widthM, locale),
  }));
  const { length, width } = inputs;
  if (inputs.lengthM !== lengthM || inputs.widthM !== widthM) {
    setInputs({ lengthM, widthM, length: toInput(lengthM, locale), width: toInput(widthM, locale) });
  }
  const parse = (value: string) => {
    if (requireComplete && /[.,]$/.test(value.trim())) return null;
    const parsed = parseLocalizedNumber(value, locale);
    return parsed !== null && Number.isFinite(parsed) && parsed > 0 ? parsed : null;
  };
  const updateMeasurements = (currentLength: string, currentWidth: string) => {
    const nextLength = parse(currentLength);
    const nextWidth = parse(currentWidth);
    const valid = (!currentLength.trim() || nextLength !== null) && (!currentWidth.trim() || nextWidth !== null);
    setInputs({ lengthM: nextLength, widthM: nextWidth, length: currentLength, width: currentWidth });
    onChange(nextLength, nextWidth, valid);
  };
  const parsedLength = parse(length);
  const parsedWidth = parse(width);
  return (
    <>
      <Stack direction="row" spacing={1} sx={{ maxWidth: '100%' }}>
        <TextField size="small" required={!allowPartial} disabled={disabled} autoFocus={autoFocus} inputRef={lengthInputRef}
          label={t('hierarchy:columns.length')} value={length}
          slotProps={{ htmlInput: { inputMode: 'decimal', readOnly } }} sx={{ minWidth: 0, width: compact ? 112 : undefined }}
          onChange={event => updateMeasurements(event.target.value, width)} />
        <TextField size="small" required={!allowPartial} disabled={disabled} label={t('hierarchy:columns.width')} value={width}
          slotProps={{ htmlInput: { inputMode: 'decimal', readOnly } }} sx={{ minWidth: 0, width: compact ? 112 : undefined }}
          onChange={event => updateMeasurements(length, event.target.value)} />
      </Stack>
      <Typography variant="body2" role="status">
        {parsedLength !== null && parsedWidth !== null ? t('graphical.draft.area', {
          area: formatLocalizedNumber(parsedLength * parsedWidth, locale, { maximumFractionDigits: 2 }),
        }) : allowPartial ? null : t('graphical.draft.enterDimensions')}
      </Typography>
    </>
  );
}

/**
 * The form of a parcel or bed being created in Graphic (#1635): name, length
 * and width. The rectangle on the canvas follows the values before anything is
 * saved, and can be dragged or moved with the arrow keys.
 */
export function GraphicalAreaDraftPanel({
  title, values, blockedReason, saving, error, onChange, onNudge, onSave, onCancel,
}: {
  title: string;
  values: AreaMeasurements;
  /** Why the area cannot be placed (an unmeasured parcel), or null. */
  blockedReason: string | null;
  saving: boolean;
  error: string | null;
  onChange: (values: AreaMeasurements) => void;
  /** Move the draft on screen, in meters. */
  onNudge: (dxM: number, dyM: number) => void;
  onSave: () => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation(['fields', 'hierarchy', 'common']);
  const { lengthM, widthM } = values;
  const measured = lengthM !== null && widthM !== null;
  const canSave = values.name.trim() !== '' && measured && !blockedReason && !saving;

  const update = (changed: Partial<AreaMeasurements>) => onChange({ name: values.name, lengthM, widthM, ...changed });
  const nudge = (event: KeyboardEvent<HTMLElement>) => {
    const arrow = ARROWS[event.key];
    if (!arrow) return;
    event.preventDefault();
    const step = event.shiftKey ? FINE_NUDGE_M : NUDGE_M;
    onNudge(arrow[0] * step, arrow[1] * step);
  };

  return (
    <Paper component="section" aria-label={title} data-graphical-annotation-obstacle data-testid="graphical-area-draft"
      elevation={4}
      onKeyDown={event => {
        if (event.key !== 'Escape') return;
        event.preventDefault();
        event.stopPropagation();
        onCancel();
      }}
      sx={{
        position: 'absolute', zIndex: 3, top: 48, left: 12, width: 'min(340px, calc(100% - 88px))', p: 1.5,
        // Short phone landscape: the form scrolls instead of hiding Save below the canvas.
        maxHeight: 'calc(100% - 56px)', overflowY: 'auto', overscrollBehavior: 'contain',
      }}>
      <Stack spacing={1.25} component="form" noValidate onSubmit={event => {
        event.preventDefault();
        if (canSave) onSave();
      }}>
        <Typography component="h2" variant="subtitle2" sx={{ overflowWrap: 'anywhere' }}>{title}</Typography>
        <TextField size="small" required autoFocus label={t('graphical.draft.name')} value={values.name}
          onChange={event => update({ name: event.target.value })} />
        <MeasurementFields lengthM={lengthM} widthM={widthM}
          onChange={(nextLength, nextWidth) => update({ lengthM: nextLength, widthM: nextWidth })} />
        {blockedReason ? <Alert severity="info">{blockedReason}</Alert> : (
          <Box>
            <Button size="small" variant="outlined" startIcon={<OpenWithIcon fontSize="small" />} disabled={!measured}
              onKeyDown={nudge} aria-keyshortcuts="ArrowLeft ArrowRight ArrowUp ArrowDown Shift+ArrowLeft"
              aria-description={t('graphical.draft.moveHint')} sx={{ minHeight: 44 }}>
              {t('graphical.draft.move')}
            </Button>
            <Typography variant="caption" color="text.secondary" component="p" sx={{
              mt: 0.5, display: { xs: 'none', sm: 'block' }, '@media (max-height: 500px)': { display: 'none' },
            }}>{t('graphical.draft.moveHint')}</Typography>
          </Box>
        )}
        {error && <Alert severity="error">{error}</Alert>}
        <Stack direction="row" spacing={1} sx={{ justifyContent: 'flex-end' }}>
          <Button onClick={onCancel} sx={{ minHeight: 44 }}>{t('common:actions.cancel')}</Button>
          <Button type="submit" variant="contained" disabled={!canSave} sx={{ minHeight: 44 }}>
            {t('common:actions.save')}</Button>
        </Stack>
      </Stack>
    </Paper>
  );
}

/**
 * The measurements of a selected location, parcel or bed in the contextual
 * toolbar above the canvas (#1776). Selecting an area shows it without taking
 * the focus; the inputs and the resize handles (#1636) edit the same draft.
 */
export const GraphicalDimensionToolbar = forwardRef<HTMLElement, {
  name: string;
  correction?: boolean;
  automatic?: boolean;
  allowPartial?: boolean;
  values: { lengthM: number | null; widthM: number | null; declaredArea?: string };
  /** How a resize is anchored, or that the area has no measurements yet. */
  notice: string | null;
  saving: boolean;
  blocked?: boolean;
  error: string | null;
  reviewCurrent?: () => void;
  /** Nothing to save yet. */
  unchanged: boolean;
  /** Only a deliberate command, never a selection, moves the focus to the inputs. */
  focusInputs: boolean;
  onChange: (lengthM: number | null, widthM: number | null) => void;
  onDeclaredAreaChange?: (value: string) => void;
  onSave: () => void;
  onCancel: () => void;
  onEscape: () => void;
  onRemove?: () => void;
  /** Starts moving this area together with others: the touch route to a move selection (#1779). */
  onMoveSeveral?: () => void;
  /** Undo and redo of the unsaved measurements (#1780). */
  history?: { canUndo: boolean; canRedo: boolean; onUndo: () => void; onRedo: () => void };
  /** The measurement group lost focus. */
  onInputsBlur?: () => void;
}>(function GraphicalDimensionToolbar({
  name, correction, automatic, allowPartial, values, notice, saving, blocked, error, unchanged, focusInputs, onChange, onSave, onCancel, onEscape, onMoveSeveral,
  history, onInputsBlur, reviewCurrent, onDeclaredAreaChange, onRemove,
}, ref) {
  const { t } = useTranslation(['fields', 'common', 'hierarchy']);
  const lengthInput = useRef<HTMLInputElement>(null);
  const [invalidPair, setInvalidPair] = useState<{ length: number | null; width: number | null } | null>(null);
  const controlledMeasurementsChanged = invalidPair
    && (values.lengthM !== invalidPair.length || values.widthM !== invalidPair.width);
  if (controlledMeasurementsChanged) setInvalidPair(null);
  const measurementsValid = !invalidPair || controlledMeasurementsChanged;
  useFocusAfterMenu(lengthInput, focusInputs);
  const measured = values.declaredArea === undefined
    ? (allowPartial ? values.lengthM !== null || values.widthM !== null
      : values.lengthM !== null && values.widthM !== null) && measurementsValid
    : (normalizeAreaValue(parseAreaValue(values.declaredArea)) ?? 0) > 0;
  const canSave = measured && !saving && !blocked && !unchanged && !reviewCurrent;
  const toolbarTitle = correction ? t('hierarchy:geometryChange.correction') : name;
  const moveSeveralLabel = t('graphical.moveSelection.start');
  return (
    <GraphicalContextToolbar ref={ref} label={correction ? toolbarTitle : t('graphical.dimensions.title', { name })} title={toolbarTitle}
      hint={notice} testId="graphical-area-dimensions"
      footer={error && <Alert severity="error" sx={{ py: 0 }}>
        {error}
        {reviewCurrent && <Box>
          <Button color="inherit" onClick={reviewCurrent} disabled={saving} sx={{ minHeight: 44 }}>
            {t('graphical.dimensions.reviewCurrent')}
          </Button>
        </Box>}
        {automatic && <Box sx={{ display: 'flex', flexWrap: 'wrap' }}>
          {canSave && <Button color="inherit" onClick={onSave} sx={{ minHeight: 44 }}>
            {t('graphical.dimensions.retry')}
          </Button>}
          <Button color="inherit" onClick={onEscape} disabled={saving} sx={{ minHeight: 44 }}>
            {t('common:actions.cancel')}
          </Button>
        </Box>}
      </Alert>}
      onKeyDown={event => {
        if (event.key !== 'Escape') return;
        event.preventDefault();
        event.stopPropagation();
        onEscape();
      }}
      actions={<>
        {automatic && saving && <Typography variant="caption" role="status">{t('graphical.dimensions.saving')}</Typography>}
        {history && (history.canUndo || history.canRedo) && (
          <DraftHistoryButtons canUndo={history.canUndo} canRedo={history.canRedo} disabled={saving}
            onUndo={history.onUndo} onRedo={history.onRedo} />
        )}
        {onRemove && <AppTooltip title={t('common:actions.delete')}>
          <IconButton aria-label={t('common:actions.delete')} aria-keyshortcuts="Delete" color="error"
            onClick={onRemove} sx={{ width: 44, height: 44 }}><DeleteOutlineIcon fontSize="small" /></IconButton>
        </AppTooltip>}
        {onMoveSeveral && unchanged && (
          <AppTooltip title={moveSeveralLabel}>
            <Button onClick={onMoveSeveral} disabled={saving} aria-label={moveSeveralLabel}
              sx={{ minHeight: 44, minWidth: { xs: 44, sm: 64 }, px: { xs: 0, sm: 2 } }}>
              <OpenWithIcon sx={{ display: { xs: 'block', sm: 'none' } }} fontSize="small" />
              <Box component="span" sx={{ display: { xs: 'none', sm: 'inline' } }}>{moveSeveralLabel}</Box>
            </Button>
          </AppTooltip>
        )}
        {!automatic && <Button onClick={onCancel} sx={{ minHeight: 44, px: { xs: 1, sm: 2 } }}>{t('common:actions.cancel')}</Button>}
        {!automatic && <Button type="submit" form="graphical-dimension-form" variant="contained" disabled={!canSave}
          sx={{ minHeight: 44, px: { xs: 1, sm: 2 } }}>{t('common:actions.save')}</Button>}
      </>}>
      <Stack id="graphical-dimension-form" component="form" noValidate direction="row"
        sx={{ alignItems: 'center', flexWrap: 'wrap', columnGap: 1.5, rowGap: 0.5, minWidth: 0 }}
        onBlur={event => {
          if (automatic && event.currentTarget.contains(event.relatedTarget)) return;
          onInputsBlur?.();
          if (automatic && !saving && !blocked && !error && !unchanged) onSave();
        }}
        onKeyDown={event => {
          if (!automatic || event.key !== 'Enter' || event.nativeEvent.isComposing) return;
          event.preventDefault();
          if (!saving && !blocked && !unchanged && !reviewCurrent) onSave();
        }}
        onSubmit={event => {
          event.preventDefault();
          if (canSave) onSave();
        }}>
        {onDeclaredAreaChange ? <TextField size="small" inputRef={lengthInput} disabled={saving}
          label={t('hierarchy:columns.area')} value={values.declaredArea}
          slotProps={{ htmlInput: { inputMode: 'decimal' } }} sx={{ width: 112 }}
          onChange={event => onDeclaredAreaChange(event.target.value)} />
          : <MeasurementFields lengthM={values.lengthM} widthM={values.widthM} lengthInputRef={lengthInput}
            compact allowPartial={allowPartial} requireComplete={automatic}
            disabled={blocked || Boolean(!automatic && saving)} readOnly={saving}
            onChange={(length, width, valid) => {
              setInvalidPair(valid ? null : { length, width });
              onChange(length, width);
            }} />}
      </Stack>
    </GraphicalContextToolbar>
  );
});

/**
 * The instruction shown while a parcel or bed is drawn on the canvas (#1635),
 * with the live metric size of the rectangle and a way out.
 */
export function GraphicalDrawingBanner({ title, sizeLabel, onCancel }: {
  title: string;
  /** The live length, width and area of the rectangle, once drawing has started. */
  sizeLabel: string | null;
  onCancel: () => void;
}) {
  const { t } = useTranslation(['fields', 'common']);
  return (
    <Paper component="section" aria-label={title} data-graphical-annotation-obstacle data-testid="graphical-draw-banner"
      elevation={4}
      sx={{ position: 'absolute', zIndex: 3, top: 48, left: 12, width: 'min(340px, calc(100% - 88px))', px: 1.5, py: 1 }}>
      <Stack direction={{ xs: 'column', sm: 'row' }} spacing={{ xs: 0.5, sm: 1 }} sx={{ alignItems: { xs: 'stretch', sm: 'center' } }}>
        <Box sx={{ flex: 1, minWidth: 0 }}>
          <Typography component="h2" variant="subtitle2" sx={{ overflowWrap: 'anywhere' }}>{title}</Typography>
          {/* Short phone landscape keeps the canvas free: the hint is also in the action name. */}
          <Typography variant="body2" color="text.secondary"
            sx={{ '@media (max-height: 500px)': { display: 'none' } }}>{t('graphical.draw.hint')}</Typography>
          <Typography variant="body2" role="status" aria-live="polite" sx={{ minHeight: '1.5em' }}>{sizeLabel}</Typography>
        </Box>
        <Button autoFocus onClick={onCancel} sx={{ minHeight: 44, flexShrink: 0, alignSelf: { xs: 'flex-end', sm: 'center' } }}>
          {t('common:actions.cancel')}</Button>
      </Stack>
    </Paper>
  );
}
