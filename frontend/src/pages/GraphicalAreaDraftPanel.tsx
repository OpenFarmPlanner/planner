import { forwardRef, useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode, type Ref } from 'react';
import {
  Alert, Box, Button, IconButton, Paper, Stack, TextField, Typography, type TextFieldProps,
} from '@mui/material';
import DeleteOutlineIcon from '@mui/icons-material/DeleteOutlineOutlined';
import OpenWithIcon from '@mui/icons-material/OpenWith';
import { AppTooltip } from '../components/AppTooltip';
import { DisabledActionTooltip } from '../components/DisabledActionTooltip';
import { useMeasurements } from '../hooks/useMeasurements';
import { useMetreGrid } from '../hooks/useMetreGrid';
import { useTranslation } from '../i18n';
import { normalizeAreaValue, parseAreaValue } from '../components/hierarchy/utils/hierarchyAreaParsing';
import { focusFirstInvalidField } from '../utils/formValidation';
import { undoRedoShortcut } from '../utils/platform';
import { DraftHistoryButtons, GraphicalContextToolbar } from './GraphicalContextToolbar';
import type { GraphicalParentArea } from './GraphicalParentAreaLink';
import { useFocusAfterMenu } from './useFocusAfterMenu';
import type { Measurements } from '../utils/measurements';

const ARROWS: Record<string, [number, number]> = {
  ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1],
};

const toInput = (value: number | null, measurements: Measurements) =>
  value === null ? '' : measurements.input(value, 'length', { maximumFractionDigits: 2 });

export interface AreaMeasurements {
  name: string;
  lengthM: number | null;
  widthM: number | null;
}

export interface MeasurementInputState {
  lengthInvalid: boolean;
  widthInvalid: boolean;
}

/**
 * Length and width inputs with the derived area, shared by the new-area form
 * and the dimension toolbar. Values changed elsewhere, by the resize handles
 * (#1636), replace what the inputs show; a typed value that does not parse
 * stays visible and reports null.
 */
export function MeasurementFields({
  lengthM, widthM, autoFocus = false, compact = false, disabled = false,
  readOnly = false, allowPartial = false, requireComplete = false, emptyHint,
  lengthFieldId, lengthFieldRef, widthFieldRef, lengthInputRef, widthInputRef,
  lengthError = false, widthError = false, lengthHelperText, widthHelperText,
  lengthDescribedBy, widthDescribedBy, onChange,
}: {
  lengthM: number | null;
  widthM: number | null;
  autoFocus?: boolean;
  disabled?: boolean;
  readOnly?: boolean;
  lengthFieldId?: string;
  lengthFieldRef?: Ref<HTMLDivElement>;
  widthFieldRef?: Ref<HTMLDivElement>;
  lengthInputRef?: Ref<HTMLInputElement>;
  widthInputRef?: Ref<HTMLInputElement>;
  lengthError?: boolean;
  widthError?: boolean;
  lengthHelperText?: string;
  widthHelperText?: string;
  lengthDescribedBy?: string;
  widthDescribedBy?: string;
  allowPartial?: boolean;
  requireComplete?: boolean;
  emptyHint?: string;
  /** Narrow inputs for a toolbar row. */
  compact?: boolean;
  onChange: (lengthM: number | null, widthM: number | null, valid: boolean, state: MeasurementInputState) => void;
}) {
  const { t } = useTranslation(['fields', 'hierarchy']);
  const measurements = useMeasurements();
  // Typing a shown number again restores the value the inputs were entered with.
  const [opened, setOpened] = useState({ lengthM, widthM });
  const [inputs, setInputs] = useState(() => ({
    lengthM, widthM, length: toInput(lengthM, measurements), width: toInput(widthM, measurements),
  }));
  const { length, width } = inputs;
  if (inputs.lengthM !== lengthM || inputs.widthM !== widthM) {
    setInputs({ lengthM, widthM, length: toInput(lengthM, measurements), width: toInput(widthM, measurements) });
  }
  const parse = (value: string, stored: number | null) => {
    if (requireComplete && /[.,]$/.test(value.trim())) return null;
    const parsed = measurements.parse(value, 'length', stored);
    return parsed !== null && Number.isFinite(parsed) && parsed > 0 ? parsed : null;
  };
  const updateMeasurements = (currentLength: string, currentWidth: string) => {
    const nextLength = parse(currentLength, opened.lengthM);
    const nextWidth = parse(currentWidth, opened.widthM);
    const lengthInvalid = currentLength.trim() !== '' && nextLength === null;
    const widthInvalid = currentWidth.trim() !== '' && nextWidth === null;
    const valid = !lengthInvalid && !widthInvalid;
    setInputs({ lengthM: nextLength, widthM: nextWidth, length: currentLength, width: currentWidth });
    onChange(nextLength, nextWidth, valid, { lengthInvalid, widthInvalid });
  };
  const parsedLength = parse(length, opened.lengthM);
  const parsedWidth = parse(width, opened.widthM);
  const fieldSx = {
    minWidth: 0,
    width: compact ? 112 : undefined,
    '& .MuiFormHelperText-root': { mx: 0 },
  };
  return (
    <>
      <Stack direction="row" spacing={1} sx={{ maxWidth: '100%' }}
        onFocus={event => {
          if (!event.currentTarget.contains(event.relatedTarget)) setOpened({ lengthM, widthM });
        }}>
        <TextField id={lengthFieldId} ref={lengthFieldRef} size="small" required={!allowPartial} disabled={disabled}
          autoFocus={autoFocus} inputRef={lengthInputRef}
          label={t('hierarchy:columns.length', { unit: measurements.unit('length') })} value={length}
          error={lengthError} helperText={lengthHelperText}
          slotProps={{
            htmlInput: {
              inputMode: 'decimal',
              readOnly,
              ...(!lengthHelperText && lengthDescribedBy ? { 'aria-describedby': lengthDescribedBy } : {}),
            },
          }}
          sx={fieldSx}
          onChange={event => updateMeasurements(event.target.value, width)} />
        <TextField ref={widthFieldRef} size="small" required={!allowPartial} disabled={disabled}
          inputRef={widthInputRef} label={t('hierarchy:columns.width', { unit: measurements.unit('length') })} value={width}
          error={widthError} helperText={widthHelperText}
          slotProps={{
            htmlInput: {
              inputMode: 'decimal',
              readOnly,
              ...(!widthHelperText && widthDescribedBy ? { 'aria-describedby': widthDescribedBy } : {}),
            },
          }}
          sx={fieldSx}
          onChange={event => updateMeasurements(length, event.target.value)} />
      </Stack>
      <Typography variant="body2" role="status">
        {parsedLength !== null && parsedWidth !== null ? t('graphical.draft.area', {
          area: measurements.number(parsedLength * parsedWidth, 'area', { maximumFractionDigits: 2 }),
          unit: measurements.unit('area'),
        }) : allowPartial ? null : (emptyHint ?? t('graphical.draft.enterDimensions'))}
      </Typography>
    </>
  );
}

/**
 * The declared area of an unmeasured parcel or bed: `value` is the m² text of the draft, the input shows
 * the project's unit. An entry that is not an area is passed on as it is and reported by the draft.
 */
const DeclaredAreaField = forwardRef<HTMLDivElement, Omit<TextFieldProps, 'value' | 'onChange'> & {
  value: string;
  onValueChange: (value: string) => void;
}>(function DeclaredAreaField({ value, onValueChange, ...fieldProps }, ref) {
  const measurements = useMeasurements();
  const shownText = (metric: string) => {
    const area = parseAreaValue(metric);
    return measurements.system === 'metric' || area === undefined ? metric : measurements.input(area, 'area');
  };
  const [opened, setOpened] = useState(value);
  const [input, setInput] = useState(() => ({ value, text: shownText(value) }));
  if (input.value !== value) setInput({ value, text: shownText(value) });
  const toMetric = (text: string) => {
    const entered = parseAreaValue(text);
    return measurements.system === 'metric' || entered === undefined ? text
      : String(measurements.toMetric(entered, 'area', parseAreaValue(opened)));
  };
  return <TextField ref={ref} {...fieldProps} value={input.text}
    onFocus={() => setOpened(value)}
    onChange={event => {
      const text = event.target.value;
      const metric = toMetric(text);
      setInput({ value: metric, text });
      onValueChange(metric);
    }} />;
});

/**
 * The form of a parcel or bed being created in Graphic (#1635, #2486): name,
 * length and width. The rectangle on the canvas can be drawn directly on free
 * parent space or placed automatically from typed dimensions before saving,
 * and can be dragged, resized or moved with the arrow keys.
 */
export function GraphicalAreaDraftPanel({
  title, values, blockedReason, placementIssue = null, hasPreview, canDraw = false, saving, error, nameError = null,
  onChange, onNudge, onSave, onCancel, inline = false,
}: {
  title: string;
  /** In the sidebar (#1993) instead of floating over the canvas. */
  inline?: boolean;
  values: AreaMeasurements;
  /** Why the area cannot be placed (an unmeasured parcel), or null. */
  blockedReason: string | null;
  /** Why the entered dimensions cannot be placed in free parent space, or null. */
  placementIssue?: string | null;
  /** Whether a preview rectangle is currently shown on the canvas. */
  hasPreview?: boolean;
  /** Whether direct drawing on free parent space is available. */
  canDraw?: boolean;
  saving: boolean;
  error: string | null;
  /** Why the server rejected the current name (already taken), shown at the name field. */
  nameError?: string | null;
  onChange: (values: AreaMeasurements) => void;
  /** Move the draft on screen, in metres. */
  onNudge: (dxM: number, dyM: number) => void;
  onSave: () => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation(['fields', 'hierarchy', 'common']);
  const measurements = useMeasurements();
  const { nudge: nudgeSteps } = useMetreGrid();
  const moveHint = t('graphical.draft.moveHint', {
    step: measurements.number(nudgeSteps.small * 100, 'smallLength'), unit: measurements.unit('smallLength'),
  });
  const noFitAlertId = useId();
  const nameFieldRef = useRef<HTMLDivElement | null>(null);
  const nameInputRef = useRef<HTMLInputElement | null>(null);
  const lengthFieldRef = useRef<HTMLDivElement | null>(null);
  const lengthInputRef = useRef<HTMLInputElement | null>(null);
  const widthFieldRef = useRef<HTMLDivElement | null>(null);
  const widthInputRef = useRef<HTMLInputElement | null>(null);
  const [submitted, setSubmitted] = useState(false);
  const [placementSubmitted, setPlacementSubmitted] = useState(false);
  const [rawInvalid, setRawInvalid] = useState<{
    length: number | null;
    width: number | null;
    lengthInvalid: boolean;
    widthInvalid: boolean;
  } | null>(null);
  const [invalidFocusRequest, setInvalidFocusRequest] = useState<{
    seq: number;
    target: 'name' | 'length' | 'width';
  } | null>(null);

  const { lengthM, widthM } = values;
  const controlledMeasurementsChanged = rawInvalid !== null
    && (lengthM !== rawInvalid.length || widthM !== rawInvalid.width);
  if (controlledMeasurementsChanged) setRawInvalid(null);
  if (placementSubmitted && !placementIssue) setPlacementSubmitted(false);

  const lengthInvalid = !controlledMeasurementsChanged && Boolean(rawInvalid?.lengthInvalid);
  const widthInvalid = !controlledMeasurementsChanged && Boolean(rawInvalid?.widthInvalid);
  const nameEmpty = values.name.trim() === '';
  const lengthEmpty = lengthM === null && !lengthInvalid;
  const widthEmpty = widthM === null && !widthInvalid;
  const measured = lengthM !== null && widthM !== null;
  const movable = measured && (hasPreview ?? !placementIssue);
  const saveDisabled = Boolean(blockedReason) || saving;
  const saveDisabledReason = saving
    ? t('common:disabledReasons.busy')
    : blockedReason ?? '';

  const showPlacementError = Boolean(placementIssue) && placementSubmitted;
  const nameErrorText = submitted && nameEmpty ? t('graphical.draft.nameRequired') : nameError ?? undefined;
  const lengthErrorText = !submitted ? undefined
    : lengthInvalid ? t('hierarchy:dialogs.bulkCreateBeds.positiveNumber')
      : lengthEmpty ? t('hierarchy:dialogs.bulkCreateBeds.lengthRequired')
        : undefined;
  const widthErrorText = !submitted ? undefined
    : widthInvalid ? t('hierarchy:dialogs.bulkCreateBeds.positiveNumber')
      : widthEmpty ? t('hierarchy:dialogs.bulkCreateBeds.widthRequired')
        : undefined;
  const lengthError = Boolean(lengthErrorText) || showPlacementError;
  const widthError = Boolean(widthErrorText) || showPlacementError;

  useEffect(() => {
    if (!invalidFocusRequest) return;
    focusFirstInvalidField([
      invalidFocusRequest.target === 'name' && { focusTarget: nameInputRef.current, scrollTarget: nameFieldRef.current },
      invalidFocusRequest.target === 'length' && { focusTarget: lengthInputRef.current, scrollTarget: lengthFieldRef.current },
      invalidFocusRequest.target === 'width' && { focusTarget: widthInputRef.current, scrollTarget: widthFieldRef.current },
    ]);
  }, [invalidFocusRequest]);

  // A rejected name takes the focus, like any other field error.
  useEffect(() => {
    if (nameError) {
      focusFirstInvalidField([{ focusTarget: nameInputRef.current, scrollTarget: nameFieldRef.current }]);
    }
  }, [nameError]);

  const update = (changed: Partial<AreaMeasurements>) => onChange({ name: values.name, lengthM, widthM, ...changed });
  const nudge = (event: KeyboardEvent<HTMLElement>) => {
    const arrow = ARROWS[event.key];
    if (!arrow) return;
    event.preventDefault();
    const step = event.shiftKey ? nudgeSteps.small : nudgeSteps.large;
    onNudge(arrow[0] * step, arrow[1] * step);
  };

  return (
    <Paper component="section" aria-label={title} data-graphical-annotation-obstacle data-testid="graphical-area-draft"
      elevation={inline ? 0 : 4}
      onKeyDown={event => {
        if (event.key !== 'Escape') return;
        event.preventDefault();
        event.stopPropagation();
        onCancel();
      }}
      sx={inline ? { p: 1.5, borderRadius: 0 } : {
        position: 'absolute', zIndex: 3, top: 12, left: 12, width: 'min(340px, calc(100% - 88px))', p: 1.5,
        // Short phone landscape: the form scrolls instead of hiding Save below the canvas.
        maxHeight: 'calc(100% - 56px)', overflowY: 'auto', overscrollBehavior: 'contain',
      }}>
      <Stack spacing={1.25} component="form" noValidate onSubmit={event => {
        event.preventDefault();
        if (saveDisabled) return;
        const hasNameError = nameEmpty;
        const hasLengthError = lengthInvalid || lengthEmpty;
        const hasWidthError = widthInvalid || widthEmpty;
        const hasPlacementError = Boolean(placementIssue);
        if (hasNameError || hasLengthError || hasWidthError || hasPlacementError) {
          setSubmitted(true);
          if (hasPlacementError) setPlacementSubmitted(true);
          const target = hasNameError ? 'name'
            : (hasLengthError || hasPlacementError) ? 'length'
              : 'width';
          setInvalidFocusRequest(prev => ({ seq: (prev?.seq ?? 0) + 1, target }));
          return;
        }
        onSave();
      }}>
        <Typography component="h2" variant="subtitle2" sx={{ overflowWrap: 'anywhere' }}>{title}</Typography>
        <TextField ref={nameFieldRef} inputRef={nameInputRef} size="small" required autoFocus disabled={saving}
          label={t('graphical.draft.name')} value={values.name}
          error={Boolean(nameErrorText)} helperText={nameErrorText}
          onChange={event => update({ name: event.target.value })} />
        <MeasurementFields lengthM={lengthM} widthM={widthM} disabled={saving}
          lengthFieldRef={lengthFieldRef} widthFieldRef={widthFieldRef}
          lengthInputRef={lengthInputRef} widthInputRef={widthInputRef}
          lengthError={lengthError} widthError={widthError}
          lengthHelperText={lengthErrorText} widthHelperText={widthErrorText}
          lengthDescribedBy={showPlacementError ? noFitAlertId : undefined}
          widthDescribedBy={showPlacementError ? noFitAlertId : undefined}
          emptyHint={canDraw && !blockedReason ? t('graphical.draft.enterOrDraw') : undefined}
          onChange={(nextLength, nextWidth, valid, state) => {
            setRawInvalid(valid ? null : { length: nextLength, width: nextWidth, ...state });
            update({ lengthM: nextLength, widthM: nextWidth });
          }} />
        {blockedReason ? <Alert severity="info">{blockedReason}</Alert> : (
          <>
            {placementIssue && (
              <Alert
                id={noFitAlertId}
                severity={showPlacementError ? 'error' : 'warning'}
                role={showPlacementError ? 'alert' : 'status'}
                data-testid="graphical-area-draft-no-fit"
              >
                {placementIssue}
              </Alert>
            )}
            <Box>
              <Button type="button" size="small" variant="outlined" startIcon={<OpenWithIcon fontSize="small" />}
                disabled={!movable}
                onKeyDown={nudge} aria-keyshortcuts="ArrowLeft ArrowRight ArrowUp ArrowDown Shift+ArrowLeft"
                aria-description={moveHint} sx={{ minHeight: 44 }}>
                {t('graphical.draft.move')}
              </Button>
              <Typography variant="caption" color="text.secondary" component="p" sx={{
                mt: 0.5, display: { xs: 'none', sm: 'block' }, '@media (max-height: 500px)': { display: 'none' },
              }}>{moveHint}</Typography>
            </Box>
          </>
        )}
        {error && (
          <Alert severity="error" sx={{ '& .MuiAlert-message': { overflowWrap: 'anywhere', whiteSpace: 'pre-line', minWidth: 0 } }}>
            {error}
          </Alert>
        )}
        <Stack direction="row" spacing={1} sx={{ justifyContent: 'flex-end' }}>
          <Button type="button" disabled={saving} onClick={onCancel} sx={{ minHeight: 44 }}>
            {t('common:actions.cancel')}
          </Button>
          <DisabledActionTooltip title={saveDisabledReason}>
            <Button
              type="submit"
              variant="contained"
              disabled={saveDisabled}
              loading={saving}
              loadingPosition="start"
              sx={{ minHeight: 44 }}
            >
              <span>
                {t('common:actions.save')}
              </span>
            </Button>
          </DisabledActionTooltip>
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
  /** Containing area link (e.g. parcel of a selected bed, #2742). */
  parentArea?: GraphicalParentArea;
  correction?: boolean;
  automatic?: boolean;
  allowPartial?: boolean;
  values: { lengthM: number | null; widthM: number | null; declaredArea?: string };
  /** How a resize is anchored, or that the area has no measurements yet. */
  notice: string | null;
  /** Optional full-width neutral notice (e.g. unmeasured parcel placeholder, #2631). */
  banner?: ReactNode;
  saving: boolean;
  blocked?: boolean;
  error: string | null;
  /** Whether "Try again" can succeed for the current automatic save error (#2777). */
  errorRetryable?: boolean;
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
  /** Further actions of the selected area in the sidebar (#1993), such as duplicate or exact position. */
  extraActions?: ReactNode;
  /** Undo and redo of the unsaved measurements (#1780). */
  history?: { canUndo: boolean; canRedo: boolean; onUndo: () => void; onRedo: () => void };
  /** The measurement group lost focus. */
  onInputsBlur?: () => void;
  /** The saved changes that Ctrl/⌘+Z steps through once a size typed here is saved (#3600). */
  savedHistory?: { canUndo: boolean; canRedo: boolean; onUndo: () => void; onRedo: () => void };
}>(function GraphicalDimensionToolbar({
  name, parentArea, correction, automatic, allowPartial, values, notice, banner, saving, blocked, error, errorRetryable = true, unchanged, focusInputs, onChange, onSave, onCancel, onEscape,
  history, onInputsBlur, savedHistory, reviewCurrent, onDeclaredAreaChange, onRemove, extraActions,
}, ref) {
  const { t } = useTranslation(['fields', 'common', 'hierarchy']);
  const measurements = useMeasurements();
  const lengthFieldId = useId();
  const lengthFieldRef = useRef<HTMLDivElement | null>(null);
  const lengthInput = useRef<HTMLInputElement>(null);
  const widthFieldRef = useRef<HTMLDivElement | null>(null);
  const widthInput = useRef<HTMLInputElement>(null);
  const [submitted, setSubmitted] = useState(false);
  const [rawInvalid, setRawInvalid] = useState<{
    length: number | null;
    width: number | null;
    lengthInvalid: boolean;
    widthInvalid: boolean;
  } | null>(null);
  const [invalidFocusRequest, setInvalidFocusRequest] = useState<{
    seq: number;
    target: 'length' | 'width';
  } | null>(null);

  const controlledMeasurementsChanged = rawInvalid !== null
    && (values.lengthM !== rawInvalid.length || values.widthM !== rawInvalid.width);
  if (controlledMeasurementsChanged) {
    setRawInvalid(null);
    if (submitted) setSubmitted(false);
  }
  const lengthInvalid = !controlledMeasurementsChanged && Boolean(rawInvalid?.lengthInvalid);
  const widthInvalid = !controlledMeasurementsChanged && Boolean(rawInvalid?.widthInvalid);
  const measurementsValid = !lengthInvalid && !widthInvalid;
  const effectivelyUnchanged = unchanged && (values.declaredArea !== undefined || measurementsValid);
  if (submitted && effectivelyUnchanged) setSubmitted(false);

  const focusMissingWidth = !correction && values.declaredArea === undefined
    && values.lengthM !== null && values.widthM === null;
  useFocusAfterMenu(focusMissingWidth ? widthInput : lengthInput, focusInputs);

  const typed = useRef(false);
  // A history step disables the inputs, which drops the cursor; it returns with them.
  const historyFocus = useRef<HTMLInputElement | null>(null);
  useEffect(() => {
    if (blocked || !historyFocus.current) return;
    if (document.activeElement === document.body) historyFocus.current.focus({ preventScroll: true });
    historyFocus.current = null;
  }, [blocked]);

  useEffect(() => {
    if (!invalidFocusRequest) return;
    focusFirstInvalidField([
      invalidFocusRequest.target === 'length' && { focusTarget: lengthInput.current, scrollTarget: lengthFieldRef.current },
      invalidFocusRequest.target === 'width' && { focusTarget: widthInput.current, scrollTarget: widthFieldRef.current },
    ]);
  }, [invalidFocusRequest]);

  const declaredAreaEmpty = (values.declaredArea ?? '').trim() === '';
  const declaredAreaValid = (normalizeAreaValue(parseAreaValue(values.declaredArea)) ?? 0) > 0;
  const measured = values.declaredArea === undefined
    ? (allowPartial ? values.lengthM !== null || values.widthM !== null
      : values.lengthM !== null && values.widthM !== null) && measurementsValid
    : declaredAreaValid;
  const canRetry = measured && !saving && !blocked && !unchanged && !reviewCurrent && errorRetryable;
  const saveDisabled = saving || Boolean(blocked) || effectivelyUnchanged || Boolean(reviewCurrent);
  const saveDisabledReason = saving || blocked
    ? t('common:disabledReasons.busy')
    : reviewCurrent
      ? t('graphical.dimensions.stale')
      : effectivelyUnchanged
        ? t('common:disabledReasons.noChanges')
        : '';

  const showValidation = submitted && !automatic && !effectivelyUnchanged;
  const lengthEmpty = values.lengthM === null && !lengthInvalid;
  const widthEmpty = values.widthM === null && !widthInvalid;
  const bothEmpty = Boolean(allowPartial) && lengthEmpty && widthEmpty;
  const lengthErrorText = !showValidation ? undefined
    : lengthInvalid ? t('hierarchy:dialogs.bulkCreateBeds.positiveNumber')
      : bothEmpty ? t('graphical.dimensions.oneSideRequired')
        : !allowPartial && lengthEmpty ? t('hierarchy:dialogs.bulkCreateBeds.lengthRequired')
          : undefined;
  const widthErrorText = !showValidation ? undefined
    : widthInvalid ? t('hierarchy:dialogs.bulkCreateBeds.positiveNumber')
      : !allowPartial && widthEmpty ? t('hierarchy:dialogs.bulkCreateBeds.widthRequired')
        : undefined;
  const widthError = Boolean(widthErrorText) || (showValidation && bothEmpty);
  const declaredAreaErrorText = !showValidation || declaredAreaValid ? undefined
    : declaredAreaEmpty ? t('graphical.dimensions.areaRequired')
      : t('hierarchy:dialogs.bulkCreateBeds.positiveNumber');

  const toolbarTitle = correction ? t('hierarchy:geometryChange.correction') : name;
  return (
    <GraphicalContextToolbar ref={ref} label={correction ? toolbarTitle : t('graphical.dimensions.title', { name })} title={toolbarTitle}
      parentArea={parentArea} hint={notice} banner={banner} testId="graphical-area-dimensions"
      footer={error && <Alert severity="error" sx={{
        py: 0.25,
        '& .MuiAlert-message': { overflowWrap: 'anywhere', whiteSpace: 'pre-line', minWidth: 0 },
      }}>
        {error}
        {reviewCurrent && <Box>
          <Button type="button" color="inherit" onClick={reviewCurrent} disabled={saving} sx={{ minHeight: 44 }}>
            {t('graphical.dimensions.reviewCurrent')}
          </Button>
        </Box>}
        {automatic && <Box sx={{ display: 'flex', flexWrap: 'wrap' }}>
          {canRetry && <Button type="button" color="inherit" onClick={onSave} sx={{ minHeight: 44 }}>
            {t('graphical.dimensions.retry')}
          </Button>}
          <Button type="button" color="inherit" onClick={onEscape} disabled={saving} sx={{ minHeight: 44 }}>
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
        {extraActions}
        {onRemove && <AppTooltip title={t('common:actions.delete')}>
          <IconButton aria-label={t('common:actions.delete')} aria-keyshortcuts="Delete" color="error"
            onClick={onRemove} sx={{ width: 44, height: 44 }}><DeleteOutlineIcon fontSize="small" /></IconButton>
        </AppTooltip>}
        {!automatic && <Button type="button" disabled={saving} onClick={onCancel}
          sx={{ minHeight: 44, px: { xs: 1, sm: 2 } }}>{t('common:actions.cancel')}</Button>}
        {!automatic && (
          <DisabledActionTooltip title={saveDisabledReason}>
            <Button
              type="submit"
              form="graphical-dimension-form"
              variant="contained"
              disabled={saveDisabled}
              loading={saving}
              sx={{ minHeight: 44, px: { xs: 1, sm: 2 } }}
            >
              <span>
                {t('common:actions.save')}
              </span>
            </Button>
          </DisabledActionTooltip>
        )}
      </>}>
      <Stack id="graphical-dimension-form" component="form" noValidate direction="row"
        sx={{ alignItems: 'center', flexWrap: 'wrap', columnGap: 1.5, rowGap: 0.5, minWidth: 0 }}
        onBlur={event => {
          if (automatic && event.currentTarget.contains(event.relatedTarget)) return;
          onInputsBlur?.();
          if (automatic && !saving && !blocked && !error && !unchanged) onSave();
        }}
        onKeyDown={event => {
          if (!automatic) return;
          const shortcut = undoRedoShortcut(event.nativeEvent);
          // Unsaved typed text keeps the field's own undo. Once it is saved, that undo would only bring
          // back the old text, which leaving the field would save again.
          if (shortcut && savedHistory && typed.current && (saving || effectivelyUnchanged)) {
            const available = shortcut === 'undo' ? savedHistory.canUndo : savedHistory.canRedo;
            // Without a saved redo, the field may still redo text it has just undone.
            if (!saving && shortcut === 'redo' && !available) return;
            event.preventDefault();
            if (saving || !available) return;
            historyFocus.current = event.target as HTMLInputElement;
            if (shortcut === 'undo') savedHistory.onUndo();
            else savedHistory.onRedo();
            return;
          }
          if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
          event.preventDefault();
          if (!saving && !blocked && !unchanged && !reviewCurrent) onSave();
        }}
        onSubmit={event => {
          event.preventDefault();
          if (automatic || saveDisabled) return;
          if (onDeclaredAreaChange) {
            if (!declaredAreaValid) {
              setSubmitted(true);
              setInvalidFocusRequest(prev => ({ seq: (prev?.seq ?? 0) + 1, target: 'length' }));
              return;
            }
            onSave();
            return;
          }
          const hasLengthError = allowPartial ? (lengthInvalid || bothEmpty) : (lengthInvalid || lengthEmpty);
          const hasWidthError = allowPartial ? (widthInvalid || bothEmpty) : (widthInvalid || widthEmpty);
          if (hasLengthError || hasWidthError) {
            setSubmitted(true);
            setInvalidFocusRequest(prev => ({ seq: (prev?.seq ?? 0) + 1, target: hasLengthError ? 'length' : 'width' }));
            return;
          }
          onSave();
        }}>
        {onDeclaredAreaChange ? <DeclaredAreaField ref={lengthFieldRef} size="small" inputRef={lengthInput} disabled={saving}
          label={t('hierarchy:columns.area', { unit: measurements.unit('area') })} value={values.declaredArea ?? ''}
          error={Boolean(declaredAreaErrorText)} helperText={declaredAreaErrorText}
          slotProps={{ htmlInput: { inputMode: 'decimal' } }}
          sx={{ width: 112, '& .MuiFormHelperText-root': { mx: 0 } }}
          onValueChange={onDeclaredAreaChange} />
          : <MeasurementFields lengthM={values.lengthM} widthM={values.widthM}
            lengthFieldId={lengthFieldId}
            lengthFieldRef={lengthFieldRef} widthFieldRef={widthFieldRef}
            lengthInputRef={lengthInput} widthInputRef={widthInput}
            lengthError={Boolean(lengthErrorText)} widthError={widthError}
            lengthHelperText={lengthErrorText} widthHelperText={widthErrorText}
            widthDescribedBy={showValidation && bothEmpty ? `${lengthFieldId}-helper-text` : undefined}
            compact allowPartial={allowPartial} requireComplete={automatic}
            disabled={blocked || Boolean(!automatic && saving)} readOnly={saving}
            onChange={(length, width, valid, state) => {
              typed.current = true;
              setRawInvalid(valid ? null : { length, width, ...state });
              onChange(length, width);
            }} />}
      </Stack>
    </GraphicalContextToolbar>
  );
});
