import { useTheme } from '@mui/material/styles';
import { forwardRef, useEffect, useId, useRef, useState, type ReactNode, type Ref } from 'react';
import { Alert, Box, Button, Checkbox, FormControlLabel, Dialog, DialogActions, DialogContent, DialogTitle, Popover, Stack, TextField, Typography } from '@mui/material';
import useEventCallback from '@mui/utils/useEventCallback';
import { useTranslation } from '../i18n';
import { findFirstInvalidControl, focusFirstInvalidField } from '../utils/formValidation';
import { Disclosure } from '../components/Disclosure';
import LoadRetryButton from '../components/LoadRetryButton';
import { MeasurementField } from '../components/inputs/MeasurementField';
import { formatCalendarDate } from '../utils/dateFormat';
import { useMeasurements } from '../hooks/useMeasurements';
import { useMetreDisplay } from '../hooks/useMetreDisplay';
import { useMetreGrid } from '../hooks/useMetreGrid';
import type { MetreDisplay } from '../utils/metreDisplay';
import { formatLocalizedNumber } from '../utils/numberLocalization';
import { DraftHistoryButtons } from './GraphicalContextToolbar';
import { GraphicalPlantingEditor } from './GraphicalPlantingEditor';
import { GraphicalPlantingSpacingNotice } from './GraphicalPlantingSpacingNotice';
import { ReuseRowSettings } from '../planting-plans/ReuseRowSettings';
import { CropLayoutCorrectionContent } from '../planting-plans/CropLayoutCorrectionContent';
import { preferredRowDirection, rowLayoutMargins, type RowDirection } from '../planting-plans/plantLayouts';
import { GraphicalPlacementSpacing, GraphicalPlacementOptions } from './GraphicalPlacementOptions';
import { GraphicalRowDirectionField } from './GraphicalRowDirectionField';
import { GraphicalRowCountField } from './GraphicalRowCountField';
import { GraphicalRowSpacingFields } from './GraphicalRowSpacingFields';
import { withEnteredRowCount, withEnteredRowSpacing } from './cropLayoutRowCount';
import { positiveMetres, rowSpacingDiagnostics } from './plantingSpacingDiagnostics';
import { useFocusAfterMenu } from './useFocusAfterMenu';
import { MIN_CANOPY_M, positiveSpacingKey } from './graphicalMeasurementTexts';
import { getGraphicalPortalContainer } from './useGraphicalStageSize';
import {
  activeCropLayout, cropLayoutChanged, invalidCropLayoutOptions, cropLayoutDirection, cropLayoutPartSummaries, cropLayoutRect, cropLayoutRows,
  cropLayoutSpacing, isMultiPartCropLayout,
  type CropLayoutConfirmation, type CropLayoutEdit, type CropLayoutValues,
} from './useCropLayoutEdit';
import { GraphicalCropLayoutParts } from './GraphicalCropLayoutParts';
import { GraphicalCropLayoutValues } from './GraphicalCropLayoutValues';
import { cropLayoutPlantingValues, savedPlantingValues } from './cropLayoutPlantingValues';

const toInput = (value: number | null, metres: MetreDisplay) =>
  value === null ? '' : metres.input(value, { maximumFractionDigits: 9 });

/** Preserve the last preview while an edited metric is incomplete. */
function MetreField({ label, value, precision = 2, min = 0.01, limit, disabled, inputRef, errorText, onChange, onInvalid }: {
  label: string;
  /** Shown under an invalid entry once a save was rejected. */
  errorText?: string;
  inputRef?: Ref<HTMLInputElement>;
  disabled: boolean;
  value: number | null;
  precision?: number;
  min?: number;
  /** The value that ends at the edge of the bed; an entry that reads the same is taken as this one. */
  limit?: number | null;
  onChange: (value: number) => void;
  onInvalid: () => void;
}) {
  const metres = useMetreDisplay('extent');
  // Typing the shown number again restores the value the field was entered with.
  const [opened, setOpened] = useState(value);
  const [text, setText] = useState(() => toInput(value, metres));
  const parse = (input: string) => {
    if (/[.,]$/.test(input.trim())) return null;
    const parsed = metres.parse(input, precision, [opened, limit]);
    return parsed !== null && parsed >= min ? parsed : null;
  };
  const confirmMetric = useEventCallback(onChange);
  useEffect(() => { if (value !== null) confirmMetric(value); }, [confirmMetric, value]);
  const [shown, setShown] = useState(value);
  if (shown !== value) {
    setShown(value);
    if (value !== null && parse(text) !== value) setText(toInput(value, metres));
  }
  return (
    <TextField size="small" fullWidth required label={label} value={text} inputRef={inputRef} disabled={disabled}
      error={parse(text) === null} helperText={parse(text) === null ? errorText : undefined}
      slotProps={{ htmlInput: { inputMode: 'decimal' } }} sx={{ minWidth: 0 }}
      onFocus={() => setOpened(value)}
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
  /** `asEntered`: the values are applied as they are, without spreading a fixed row count again (#2662). */
  onChange: (values: CropLayoutValues, options?: { asEntered?: boolean }) => void;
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
  /**
   * Row or area drawing (#2670): drawn layouts are saved on release, so the editor offers Done and the
   * save status instead of Save, Cancel and draft steps, and Retry and Discard for a layout that failed.
   * Done is the one action; it is Cancel while the session has drawn nothing, which the Add plants panel shows (#2715).
   */
  drawing?: {
    /** Why the last released row or area was not taken over. */
    notice?: string | null;
    status: ReactNode;
    /** The docked sidebar's header slot for the title and Done; undefined where the sheet keeps them (#2715). */
    headerTarget?: HTMLElement | null;
    unsaved: boolean;
    /** Whether "Try again" can succeed for the current save error (#2777). */
    canRetry?: boolean;
    onDone: () => void;
    onRetry: () => void;
    onDiscard: () => void;
  };
  /**
   * A direct edit in the selection inspector (#2349): values are saved on Enter, when the focus
   * leaves the fields, or at once for a choice, instead of with Save.
   */
  onCommit?: () => void;
  /** Keep the live planting values pinned above scrolling controls on desktop (#2485). */
  stickySummary?: boolean;
  /** Secondary contextual actions and tasks rendered below the editing fields in embedded mode (#2485). */
  afterFields?: ReactNode;
}>(function GraphicalCropLayoutToolbar({
  edit, projectId, targetName, plantsPerSqm, areaEstimate, rowSettingsOnly, saving, error, problem, onChange, onChangeDirection, onSave, onCancel, onEscape, history, onInputsBlur,
  confirmation, onConfirm, onDismissConfirmation, recovery, parts, drawing, onCommit, stickySummary = false, afterFields,
}, ref) {
  const { t } = useTranslation(['fields', 'hierarchy', 'plantingPlans', 'common']);
  const measurements = useMeasurements();
  const extents = useMetreDisplay('extent');
  const spacings = useMetreDisplay('spacing');
  const grid = useMetreGrid();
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
  // Earlier row settings are offered for rows switched on in this editor, though a direct edit saves them at once (#2349).
  const [offersReuse] = useState(edit.plan.plant_count_method !== 'rows');
  const complete = values.rowsDisabled ? cropLayoutRect(values) !== null : Object.values(values).every(value => value !== null);
  const placing = edit.placingExisting || Boolean(edit.creation) || Boolean(edit.drawing);
  // Fields edit the selected layout; the count and area cover all layouts of the plan (#2299).
  const layout = activeCropLayout(edit);
  const multiPart = isMultiPartCropLayout(edit);
  const summaries = multiPart ? cropLayoutPartSummaries(edit) : null;
  const rowsEnabled = !values.rowsDisabled && (edit.plan.layout?.kind === 'rows' || values.direction !== undefined);
  const [dimensionsOpen, setDimensionsOpen] = useState(false);
  const hasPlacementOptions = Boolean(edit.creation || edit.plan.layout?.procedural || isSingleRow);
  const disclosure = useRef<HTMLButtonElement>(null);
  useFocusAfterMenu(optionalRows ? rowCheckbox : lengthInput, edit.focusInputs, disclosure);
  const [optionsOpen, setOptionsOpen] = useState(false);
  // A rejected save (#2711) marks missing entries and moves to the first invalid one.
  const [rejected, setRejected] = useState<{ planId: typeof edit.plan.id; count: number }>({ planId: edit.plan.id, count: 0 });
  const submitted = rejected.planId === edit.plan.id && rejected.count > 0;
  const formRef = useRef<HTMLFormElement>(null);
  const footerRef = useRef<HTMLDivElement>(null);
  const unfoldMs = useTheme().transitions.duration.standard;
  useEffect(() => {
    if (!rejected.count) return;
    const footer = footerRef.current;
    const target = findFirstInvalidControl(formRef.current);
    focusFirstInvalidField([target ?? footer]);
    // A section this save opened is still unfolding: scroll again once it has its height.
    const timer = window.setTimeout(() => target?.scrollTarget?.scrollIntoView?.({ block: 'nearest' }), unfoldMs + 50);
    return () => window.clearTimeout(timer);
  }, [rejected, unfoldMs]);
  const canSave = complete && !hasInvalidMetric && !problem && !saving && !recovery?.draft && (placing || cropLayoutChanged(edit));
  // Save stays enabled for entries to correct; only what the form cannot solve disables it.
  const saveBlocked = saving || Boolean(recovery?.draft) || (!placing && !hasInvalidMetric && !cropLayoutChanged(edit));
  const embedded = Boolean(edit.direct && onCommit);
  // A direct edit and a drawing (#2670) save a confirmed value at once and keep the focus in the field meanwhile.
  const direct = Boolean((edit.direct || edit.drawing) && onCommit);
  const inputsDisabled = saving && !direct;
  const commit = () => { if (direct && !hasInvalidMetric) onCommit?.(); };
  const rows = cropLayoutRows(edit);
  const plantingValues = cropLayoutPlantingValues(edit, { plantsPerSqm, areaEstimate });
  const { areaSqm: area, plants: plantCount } = plantingValues;
  // A saved plan compares its draft with what it saved; placing it changes what the plan saved without a layout.
  const savedValues = !edit.creation && (edit.placingExisting || cropLayoutChanged(edit))
    ? savedPlantingValues(edit.plan, { areaEstimate }) : null;
  const spacing = cropLayoutSpacing(values);
  const metric = (key: Metric) => ({
    value: values[key], disabled: inputsDisabled,
    onChange: (value: number) => {
      setUnparsed(current => current[key] === undefined ? current : { ...current, [key]: undefined });
      if (value !== values[key]) onChange({ ...values, [key]: value });
    },
    onInvalid: () => setUnparsed(current => ({ ...current, [key]: values[key] })),
  });
  const number = (value: number, digits: number) => formatLocalizedNumber(value, measurements.locale, { maximumFractionDigits: digits });
  const recommendedPlantSpacing = edit.plan.layout_recommended_spacing?.in_row_m ?? null;
  const recommendedRowSpacing = edit.plan.layout_recommended_spacing?.row_m ?? null;
  const spacingDiagnostics = rowSpacingDiagnostics(rows, spacing,
    { in_row_m: recommendedPlantSpacing, row_m: recommendedRowSpacing }, positiveMetres(values.plantDiameterM), grid.distanceTolerance);
  // New single rows use the plant distance for their hidden pitch. Older rows may have a separate saved pitch.
  const linkedSpacing = isSingleRow
    ? Boolean(edit.creation || edit.plan.layout?.procedural && edit.original.rowSpacingM === edit.original.inRowSpacingM)
    : recommendedRowSpacing !== null && recommendedRowSpacing === recommendedPlantSpacing
      && (values.rowSpacingM === values.inRowSpacingM || values.rowSpacingM === undefined);
  const effectiveMargins = rowLayoutMargins(cropLayoutRect(values), layout?.direction ?? 'along_length',
    spacing ?? { in_row_m: values.inRowSpacingM ?? 0, row_m: values.rowSpacingM ?? 0 },
    { ...values, plantDiameterM: values.plantDiameterM ?? undefined });
  const bed = isSingleRow ? null : edit.bed;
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
      count: rows.rowCount, rows: number(rows.rowCount, 0), length: extents.number(rows.rowLengthM, { maximumFractionDigits: 2 }), unit: extents.unit,
      plants: number(rows.plantCount, 0),
    })}
  </span> : plantCount == null ? undefined
    : t('plantingPlans:rows.previewPlants', { count: plantCount, formatted: t('plantingPlans:rows.estimate', { value: number(plantCount, 0) }) });
  const aboveZero = submitted ? t('fields:individualPlants.positiveMetres', { unit: extents.unit }) : undefined;
  const fromZero = submitted ? t('fields:individualPlants.nonNegativeMetres', { unit: extents.unit }) : undefined;
  const marginError = submitted ? t('fields:individualPlants.nonNegativeMetres', { unit: spacings.unit }) : undefined;
  const remaining = (side: number, used: number | null) => (used === null ? null : grid.trim(side - used));
  const metrics = <Box sx={{
    display: 'grid',
    gap: 1,
    width: '100%',
    gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 112px), 1fr))',
  }}>
    <MetreField label={t('fields:individualPlants.x', { unit: extents.unit })} {...metric('xM')} min={0}
      limit={bed && remaining(bed.widthM, values.widthM)} errorText={fromZero} />
    <MetreField label={t('fields:individualPlants.y', { unit: extents.unit })} {...metric('yM')} min={0} precision={9}
      limit={bed && remaining(bed.lengthM, values.lengthM)} errorText={fromZero} />
    <MetreField label={t('hierarchy:columns.length', { unit: extents.unit })} {...metric('lengthM')} min={1e-9} precision={9}
      limit={bed && remaining(bed.lengthM, values.yM)} inputRef={lengthInput} errorText={aboveZero} />
    <MetreField label={t('hierarchy:columns.width', { unit: extents.unit })} {...metric('widthM')}
      limit={bed && remaining(bed.widthM, values.xM)} disabled={inputsDisabled || isSingleRow}
      errorText={aboveZero} />
  </Box>;
  const summaryNode = <GraphicalCropLayoutValues current={plantingValues} saved={savedValues}
    partCount={summaries?.parts.length} compact={!stickySummary} />;
  // After a rejected save the field names its problem; the summary would only take its room.
  const rowCountMisfit = optionalRows && Boolean(rows?.rowCount && values.requestedRows && values.requestedRows > rows.rowCount);
  const misfitText = t('fields:graphical.cropLayout.rowCountDoesNotFit');
  const shownAtFields = submitted && (hasInvalidMetric || (rowCountMisfit && problem === misfitText));
  return <>
    <GraphicalPlantingEditor ref={ref} expandRequest={rejected.count} stableActions={!drawing && (optionalRows || hasPlacementOptions)} initiallyExpanded={rowSettingsOnly || placing || Boolean(edit.proposed)} disclosureRef={disclosure}
      summary={summaryNode} stickySummary={stickySummary} afterFields={afterFields}
      status={drawing && !(error && drawing.unsaved) ? drawing.status : undefined} headerTarget={drawing?.headerTarget}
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
              commit();
            }} />}
          label={t('plantingPlans:rows.add')} /> : undefined}
      collapsedFeedback={values.lengthM == null || values.widthM == null ? t('fields:graphical.dimensions.invalid') : null}
      target={[targetName && t('fields:individualPlants.tools.target', { name: targetName }),
        edit.proposed && t('fields:graphical.cropLayout.automatic')].filter(Boolean).join(' · ')}
      count={count} label={edit.proposed && !embedded ? t('fields:graphical.cropLayout.automatic') : placing ? t('fields:graphical.cropLayout.place')
      : t('fields:graphical.cropLayout.title', { name: edit.name })}
      title={rowSettingsOnly ? t('plantingPlans:rows.title') : edit.name} testId={embedded ? 'graphical-crop-layout-inspector' : 'graphical-crop-layout'} embedded={embedded}
      footer={(error || problem || hasInvalidMetric || drawing?.notice || spacingDiagnostics.length > 0) && (
        <Stack spacing={0.5} ref={footerRef} tabIndex={-1}>
          {(error || (problem && !shownAtFields)) && <Alert severity="error" sx={{
            py: 0.25,
            '& .MuiAlert-message': { overflowWrap: 'anywhere', whiteSpace: 'pre-line', minWidth: 0 },
          }} action={!drawing && recovery && (
            <Button color="inherit" size="small" onClick={recovery.onReload} disabled={saving}>
              {t(recovery.draft ? 'fields:graphicConflict.discardDraft' : 'fields:graphicConflict.refresh')}
            </Button>
          )}>
            {drawing && error && drawing.unsaved ? (
              <Stack spacing={0.5} sx={{ alignItems: 'flex-start', minWidth: 0 }}>
                <span>{error}</span>
                <Stack direction="row" sx={{
                  columnGap: 0.5, rowGap: 0, flexWrap: 'wrap', ml: -1,
                  '& .MuiButton-root': { px: 1, py: 0.5, minWidth: 0 },
                }}>
                  {drawing.canRetry !== false && <LoadRetryButton disabled={saving} onClick={drawing.onRetry} />}
                  <Button color="inherit" size="small" onClick={drawing.onDiscard} disabled={saving}>
                    {t('fields:graphical.drawing.discard')}
                  </Button>
                </Stack>
              </Stack>
            ) : error ?? problem}
          </Alert>}
          {!error && !problem && hasInvalidMetric && !submitted && (
            <Alert severity="error" sx={{ py: 0.25 }}>{t('fields:individualPlants.invalidMetric')}</Alert>
          )}
          {drawing?.notice && (
            <Alert severity="warning" sx={{ py: 0.25 }} data-testid="crop-layout-drawing-notice">{drawing.notice}</Alert>
          )}
          {!error && !problem && !hasInvalidMetric && spacingDiagnostics.length > 0 && (
            <GraphicalPlantingSpacingNotice comparisons={spacingDiagnostics} />
          )}
        </Stack>
      )}
      onKeyDown={event => {
        if (event.key !== 'Escape' || spacingAnchor || ((direct || edit.drawing) && !cropLayoutChanged(edit))) return;
        event.preventDefault();
        event.stopPropagation();
        // A direct edit drops typed values while Graphic refreshes, e.g. after Redo; its own write guards Escape.
        if (!saving || direct) onEscape();
      }}
      actions={drawing ? (
        <Button variant="outlined" onClick={drawing.onDone} disabled={drawing.unsaved || saving}
          sx={{ minHeight: 44 }}>{t('fields:graphical.drawing.done')}</Button>
      ) : <>
        {history && (optionalRows || history.canUndo || history.canRedo) && (
          <DraftHistoryButtons showMobileRedo={optionalRows} canUndo={history.canUndo} canRedo={history.canRedo} disabled={saving}
            onUndo={history.onUndo} onRedo={history.onRedo} />
        )}
        <Button onClick={onCancel} disabled={saving} sx={{ minHeight: 44 }}>{t('common:actions.cancel')}</Button>
        <Button type="submit" form={formId} variant="contained" disabled={saveBlocked}
          sx={{ minHeight: 44 }}>{t('common:actions.save')}</Button>
      </>}>
      <Stack id={formId} ref={formRef} component="form" noValidate spacing={1}
        sx={{ width: '100%', minWidth: 0 }}
        data-crop-layout-fields
        onBlur={event => {
          onInputsBlur?.();
          const next = event.relatedTarget;
          if (!(next instanceof Element && next.closest('[data-crop-layout-fields]'))) commit();
        }}
        onKeyDown={event => {
          if (event.key === 'Enter' && !event.nativeEvent.isComposing && event.target instanceof HTMLInputElement) {
            event.preventDefault();
            if (direct) {
              onInputsBlur?.();
              commit();
            } else event.target.blur();
          }
        }}
        onSubmit={event => {
          event.preventDefault();
          if (canSave) {
            onSave();
          } else if (!saveBlocked) {
            if (hasInvalidMetric) setDimensionsOpen(true);
            if (invalidCropLayoutOptions(values)) setOptionsOpen(true);
            setRejected({ planId: edit.plan.id, count: rejected.count + 1 });
          }
        }}>
        {layout?.kind === 'rows' && <>
          <Box data-testid="crop-layout-direction-row-pair" sx={{
            display: 'grid',
            gap: 1,
            width: '100%',
            alignItems: 'start',
            gridTemplateColumns: optionalRows ? 'repeat(auto-fit, minmax(min(100%, 124px), 1fr))' : 'minmax(0, 1fr)',
          }}>
            <GraphicalRowDirectionField fullWidth={optionalRows}
              direction={cropLayoutDirection({ ...values, direction: layout.direction })}
              disabled={inputsDisabled} onChange={direction => {
                onChangeDirection(direction);
                commit();
              }} />
            {optionalRows && <GraphicalRowCountField disabled={inputsDisabled}
              errorText={!submitted ? undefined : values.requestedRows === null
                ? t('fields:individualPlants.generation.count') : rowCountMisfit ? misfitText : undefined}
              value={values.requestedRows === undefined ? rows?.rowCount : values.requestedRows}
              calculated={values.requestedRows === undefined}
              error={values.requestedRows === null || Boolean(values.requestedRows && rows && values.requestedRows > rows.rowCount)}
              onChange={count => onChange(withEnteredRowCount(values, count))} />}
          </Box>
          {optionalRows && <GraphicalRowSpacingFields compact
            requiredHint={submitted ? t(positiveSpacingKey(measurements.system)) : undefined}
            values={{ inRowSpacingM: values.inRowSpacingM ?? null, rowSpacingM: values.rowSpacingM ?? null }}
            disabled={inputsDisabled} rowSpacingCalculated={Boolean(values.requestedRows)}
            onChange={(field, value) => onChange(field === 'rowSpacingM'
              ? withEnteredRowSpacing(values, value) : { ...values, [field]: value })}
            margin={{ value: values.marginM, onChange: marginM => onChange({ ...values, marginM }) }} />}
          {optionalRows && projectId && offersReuse && <ReuseRowSettings
            projectId={projectId} plan={edit.plan} disabled={inputsDisabled}
            target={{ length: values.lengthM, width: values.widthM, area,
              direction: layout.direction ?? 'along_length', cropRowSpacing: recommendedRowSpacing, cropPlantSpacing: recommendedPlantSpacing }}
            onApply={source => {
              onInputsBlur?.();
              onChange({ ...values, direction: source.direction, suggestDirection: undefined, marginM: undefined,
                rowSpacingM: source.pitch, inRowSpacingM: source.spacing,
                plantLimit: undefined, requestedRows: source.count }, { asEntered: true });
              onInputsBlur?.();
              commit();
            }} />}
          {!optionalRows && !hasPlacementOptions && <>
            <Button size="small" sx={{ minHeight: 44, alignSelf: 'flex-start' }} disabled={inputsDisabled} aria-haspopup="dialog"
              aria-expanded={Boolean(spacingAnchor)} aria-controls={spacingAnchor ? spacingId : undefined}
              onClick={event => setSpacingAnchor(event.currentTarget)}>{t('fields:graphical.cropLayout.spacing')}</Button>
            <Popover open={Boolean(spacingAnchor)} anchorEl={spacingAnchor} onClose={() => setSpacingAnchor(null)}
              anchorOrigin={{ vertical: 'bottom', horizontal: 'left' }} container={getGraphicalPortalContainer()}
              slotProps={{ paper: { role: 'dialog', id: spacingId, 'aria-label': t('fields:graphical.cropLayout.spacing'),
                ...{ 'data-crop-layout-fields': true }, sx: { p: 1.5, maxWidth: 'calc(100vw - 32px)' } } }}>
              <GraphicalRowSpacingFields values={{ inRowSpacingM: values.inRowSpacingM ?? null, rowSpacingM: values.rowSpacingM ?? null }}
                disabled={inputsDisabled} onChange={(field, value) => onChange({ ...values, [field]: value })}
                margin={{ value: values.marginM, onChange: marginM => onChange({ ...values, marginM }) }} />
            </Popover>
          </>}
        </>}
        {parts && summaries && <GraphicalCropLayoutParts parts={summaries.parts}
          active={edit.activePart ?? 0} disabled={inputsDisabled}
          onSelect={parts.onSelect} onRemove={index => {
            parts.onRemove(index);
            commit();
          }} />}
        {!rowSettingsOnly && (optionalRows ? <Disclosure label={t('plantingPlans:rows.positionDimensions')} expanded={dimensionsOpen}
          onExpandedChange={setDimensionsOpen} buttonProps={{ sx: { minHeight: 44 } }}>{metrics}</Disclosure> : metrics)}
        {embedded && hasPlacementOptions && recommendedPlantSpacing !== null && <Typography variant="body2" color="text.secondary">
          {t('fields:individualPlants.spacing', {
            distance: spacings.number(recommendedPlantSpacing, { maximumFractionDigits: 3 }), unit: spacings.unit,
          })}
        </Typography>}
        {!rowSettingsOnly && !embedded && (edit.plan.planting_date || hasPlacementOptions) && <Stack component="section" spacing={0.75}
          sx={{ width: '100%', minWidth: 0 }} aria-label={t('fields:individualPlants.planSection')}>
          <Typography component="h3" variant="subtitle2">{t('fields:individualPlants.planSection')}</Typography>
          {edit.plan.planting_date && <Typography variant="body2" color="text.secondary">
            {formatCalendarDate(edit.plan.planting_date)}
          </Typography>}
          {hasPlacementOptions && recommendedPlantSpacing !== null && <Typography variant="body2" color="text.secondary">
            {t('fields:individualPlants.spacing', {
            distance: spacings.number(recommendedPlantSpacing, { maximumFractionDigits: 3 }), unit: spacings.unit,
          })}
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
          <Disclosure label={t('fields:individualPlants.tools.options')} buttonProps={{ sx: { minHeight: 44 } }}
            expanded={optionsOpen} onExpandedChange={setOptionsOpen}>
            <Stack spacing={1.5}>
              <MeasurementField kind="length" size="small" label={t('fields:individualPlants.canopyDiameter', { unit: extents.unit })} disabled={inputsDisabled}
                value={values.plantDiameterM || null} error={values.plantDiameterM === null}
                helperText={values.plantDiameterM === null ? aboveZero : undefined}
                onValueChange={value => onChange({ ...values, plantDiameterM: value === null ? 0
                  : value >= MIN_CANOPY_M && value <= 99999.99
                    && (measurements.system !== 'metric' || Math.abs(value * 100 - Math.round(value * 100)) < 1e-8) ? value : null })}
                onInvalidValue={() => onChange({ ...values, plantDiameterM: null })} />
              <GraphicalPlacementOptions disabled={inputsDisabled}
                errorTexts={submitted ? { limit: t('fields:individualPlants.generation.count'), margin: marginError! } : undefined}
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
