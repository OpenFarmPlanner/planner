import { useEffect, useId, useMemo, useRef, useState, type FormEvent, type ReactElement } from 'react';
import axios from 'axios';
import {
  Alert,
  Box,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControlLabel,
  Link,
  Radio,
  RadioGroup,
  TextField,
  Typography,
  useMediaQuery,
  useTheme,
} from '@mui/material';
import { layoutAPI } from '../../api/api';
import { extractApiErrorMessage, isAreaContainmentError, isAreaNameTakenError } from '../../api/errors';
import { SaveErrorAlert } from '../../deployAnnouncement/SaveErrorAlert';
import type { Bed, BedLayoutEntry, BulkBedCreatePayload, Field, Location } from '../../api/types';
import { useTranslation } from '../../i18n';
import { DEFAULT_GRAPHICAL_ROTATION, type GraphicalRotation } from '../../pages/graphicalLayoutUtils';
import { compactFieldSx, formRowSx, mediumFieldSx } from '../forms/formLayout';
import { MeasurementField } from '../inputs/MeasurementField';
import { DisabledActionTooltip } from '../DisabledActionTooltip';
import { focusFirstInvalidField } from '../../utils/formValidation';
import { useMeasurements } from '../../hooks/useMeasurements';
import { abbreviateNameList } from './utils/bedNaming';
import { bedDimensionInputFormat, type BedDimensions } from './utils/bedDimensions';
import { BulkBedLayoutPreview } from './BulkBedLayoutPreview';
import {
  buildBulkBedPreview,
  getBulkBedPreviewContext,
  getPrefilledBedCount,
  placeBulkBeds,
} from './utils/bulkBedPreview';
import { getLocationPathSpacing } from './utils/locationPathSpacing';
import {
  evaluateBulkBedForm,
  getBulkBedAreaOverflow,
  getInitialBulkBedFormValues,
  hasBothFieldSides,
  suggestBulkBedCount,
  type BedOrientation,
  type BulkBedFieldError,
  type BulkBedFormValues,
} from './utils/bulkBedCreatePlan';

interface BulkBedCreateDialogProps {
  open: boolean;
  field: Field | null;
  /**
   * Beds of `field` in their current table order. The last bed supplies
   * fallback dimensions and the next name. Mount the dialog per opening.
   */
  fieldBeds: readonly Bed[];
  layoutBeds?: readonly Bed[];
  location?: Location;
  rotation?: GraphicalRotation;
  bedDefaults?: BedDimensions;
  container?: () => HTMLElement;
  onClose: () => void;
  onCreate: (payload: BulkBedCreatePayload) => Promise<void>;
}

/** Three equal columns from `sm` up, stacked full width on phones. */
const dimensionsRowSx = {
  display: 'grid',
  gridTemplateColumns: { xs: '1fr', sm: 'repeat(3, minmax(0, 1fr))' },
  columnGap: 1,
} as const;

const readTakenNames = (error: unknown): string[] | null => {
  if (!axios.isAxiosError(error)) {
    return null;
  }
  const takenNames = (error.response?.data as { taken_names?: unknown } | undefined)?.taken_names;
  return Array.isArray(takenNames) ? takenNames.filter((name): name is string => typeof name === 'string') : null;
};

export function BulkBedCreateDialog({
  open,
  field,
  fieldBeds,
  layoutBeds = fieldBeds,
  location,
  rotation = DEFAULT_GRAPHICAL_ROTATION,
  bedDefaults,
  container,
  onClose,
  onCreate,
}: BulkBedCreateDialogProps): ReactElement {
  const { t } = useTranslation(['hierarchy', 'common']);
  const theme = useTheme();
  const fullScreen = useMediaQuery(theme.breakpoints.down('sm'));
  const measurements = useMeasurements();
  const titleId = useId();
  const takenNamesAlertId = useId();
  const recommendedGapM = location ? getLocationPathSpacing(location).bed_path_spacing_cm / 100 : null;
  const [values, setValues] = useState<BulkBedFormValues>(
    () => getInitialBulkBedFormValues(
      field, fieldBeds, t('dialogs.bulkCreateBeds.defaultFirstName'), bedDefaults, recommendedGapM,
    ),
  );
  // An untouched count follows the dimensions; `values.count` holds a typed one.
  const [countEdited, setCountEdited] = useState(false);
  const [missingFields, setMissingFields] = useState<{
    lengthM?: boolean;
    widthM?: boolean;
    count?: boolean;
    firstName?: boolean;
  }>({});
  const [overflowError, setOverflowError] = useState(false);
  const [submitError, setSubmitError] = useState('');
  const [serverTakenNames, setServerTakenNames] = useState<string[]>([]);
  const [isSaving, setIsSaving] = useState(false);
  const [invalidFocusRequest, setInvalidFocusRequest] = useState<{
    seq: number;
    target: 'lengthM' | 'widthM' | 'pathM' | 'count' | 'firstName';
  } | null>(null);
  const isSavingRef = useRef(false);
  const lengthFieldRef = useRef<HTMLDivElement | null>(null);
  const lengthInputRef = useRef<HTMLInputElement | null>(null);
  const widthFieldRef = useRef<HTMLDivElement | null>(null);
  const widthInputRef = useRef<HTMLInputElement | null>(null);
  const pathFieldRef = useRef<HTMLDivElement | null>(null);
  const pathInputRef = useRef<HTMLInputElement | null>(null);
  const countFieldRef = useRef<HTMLDivElement | null>(null);
  const countInputRef = useRef<HTMLInputElement | null>(null);
  const firstNameFieldRef = useRef<HTMLDivElement | null>(null);
  const firstNameInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!invalidFocusRequest) return;
    focusFirstInvalidField([
      invalidFocusRequest.target === 'lengthM' && { focusTarget: lengthInputRef.current, scrollTarget: lengthFieldRef.current },
      invalidFocusRequest.target === 'widthM' && { focusTarget: widthInputRef.current, scrollTarget: widthFieldRef.current },
      invalidFocusRequest.target === 'pathM' && { focusTarget: pathInputRef.current, scrollTarget: pathFieldRef.current },
      invalidFocusRequest.target === 'count' && { focusTarget: countInputRef.current, scrollTarget: countFieldRef.current },
      invalidFocusRequest.target === 'firstName' && { focusTarget: firstNameInputRef.current, scrollTarget: firstNameFieldRef.current },
    ]);
  }, [invalidFocusRequest]);

  const locationId = hasBothFieldSides(field) ? location?.id : undefined;
  const [layoutAttempt, setLayoutAttempt] = useState(0);
  const [layoutResult, setLayoutResult] = useState<{
    locationId: number;
    attempt: number;
    layouts: Record<number, BedLayoutEntry> | null;
  }>();
  useEffect(() => {
    if (!open || locationId === undefined) return;
    let active = true;
    void layoutAPI.listByLocation(locationId).then(({ data }) => {
      if (active) setLayoutResult({ locationId, attempt: layoutAttempt,
        layouts: Object.fromEntries(data.bed_layouts.map(layout => [layout.bed, layout])) });
    }).catch(() => {
      if (active) setLayoutResult({ locationId, attempt: layoutAttempt, layouts: null });
    });
    return () => { active = false; };
  }, [layoutAttempt, locationId, open]);
  const currentLayout = layoutResult?.locationId === locationId && layoutResult?.attempt === layoutAttempt
    ? layoutResult.layouts : undefined;
  const layoutContext = useMemo(() => field && currentLayout
    ? getBulkBedPreviewContext(field, layoutBeds.filter(bed => bed.field === field.id && (bed.id ?? 0) > 0), currentLayout)
    : null, [field, layoutBeds, currentLayout]);

  const existingNames = useMemo(() => fieldBeds.map((bed) => bed.name), [fieldBeds]);
  const { orientation, lengthM, widthM, pathM } = values;
  const proposal = useMemo(() => layoutContext
    ? placeBulkBeds(layoutContext, { orientation, lengthM, widthM, pathM }) : null,
  [layoutContext, orientation, lengthM, widthM, pathM]);
  const suggestion = useMemo(() => locationId === undefined
    ? suggestBulkBedCount(field, fieldBeds, { orientation, widthM, pathM }) : null,
  [field, fieldBeds, orientation, widthM, pathM, locationId]);
  const prefilledCount = layoutContext && proposal
    ? getPrefilledBedCount(proposal, layoutContext.existing.length > 0)
    : suggestion?.count ?? 0;
  const count = countEdited ? values.count : prefilledCount > 0 ? String(prefilledCount) : '';
  const plan = useMemo(() => evaluateBulkBedForm({ ...values, count }, existingNames), [count, existingNames, values]);
  const preview = useMemo(() => layoutContext
    ? buildBulkBedPreview(layoutContext, values, plan.names, recommendedGapM ?? 0, proposal) : null,
  [layoutContext, values, plan.names, recommendedGapM, proposal]);
  const takenNames = plan.takenNames.length > 0 ? plan.takenNames : serverTakenNames;
  const areaOverflow = field && locationId === undefined
    ? getBulkBedAreaOverflow(field, fieldBeds, plan.totalAreaSqm) : null;
  const layoutUnavailable = locationId !== undefined && !layoutContext;
  const submitDisabled = isSaving || layoutUnavailable;

  const formatNumber = (value: number, kind: 'length' | 'area'): string => (
    measurements.number(value, kind, { maximumFractionDigits: 2 })
  );
  const lengthUnit = measurements.unit('length');
  const areaUnit = measurements.unit('area');

  const updateValues = (patch: Partial<BulkBedFormValues>): void => {
    if ('count' in patch) {
      setCountEdited(true);
    } else if (values.count.trim() === ''
      && ('orientation' in patch || 'lengthM' in patch || 'widthM' in patch || 'pathM' in patch)) {
      // An emptied count follows again from the next change of the arrangement.
      setCountEdited(false);
    }
    setValues((previous) => ({ ...previous, ...patch }));
    setMissingFields((previous) => {
      const next = { ...previous };
      if ('lengthM' in patch && patch.lengthM !== null) next.lengthM = false;
      if ('widthM' in patch && patch.widthM !== null) next.widthM = false;
      if ('count' in patch && (patch.count ?? '').trim() !== '') next.count = false;
      if ('firstName' in patch && (patch.firstName ?? '').trim() !== '') next.firstName = false;
      return next;
    });
    if ('lengthM' in patch || 'widthM' in patch || 'pathM' in patch) {
      setOverflowError(false);
    }
    setSubmitError('');
    setServerTakenNames([]);
  };

  const describeError = (error: BulkBedFieldError | undefined): string | undefined => {
    if (!error) return undefined;
    if (error.key === 'wholeNumber') return t('dialogs.bulkCreateBeds.wholeNumber', { min: error.min });
    if (error.key === 'tooMany') return t('dialogs.bulkCreateBeds.tooMany', { max: error.max });
    if (error.key === 'nonNegativeNumber') return t('dialogs.bulkCreateBeds.nonNegativeNumber');
    return t('dialogs.bulkCreateBeds.positiveNumber');
  };

  const lengthErrorText = describeError(plan.errors.lengthM)
    ?? (missingFields.lengthM ? t('dialogs.bulkCreateBeds.lengthRequired') : overflowError ? t('common:validation.numberTooLarge') : undefined);
  const widthErrorText = describeError(plan.errors.widthM)
    ?? (missingFields.widthM ? t('dialogs.bulkCreateBeds.widthRequired') : undefined);
  const pathErrorText = describeError(plan.errors.pathM);
  const countErrorText = describeError(plan.errors.count)
    ?? (missingFields.count && count === '' ? t('dialogs.bulkCreateBeds.countRequired') : undefined);
  const firstNameErrorText = missingFields.firstName ? t('dialogs.bulkCreateBeds.firstNameRequired') : undefined;
  const firstNameHasTakenError = takenNames.length > 0;

  const describeSuggestion = (): string | null => {
    if (preview) return preview.insideCount > 0
      ? t('dialogs.bulkCreateBeds.layoutFits', { count: preview.insideCount })
      : t('dialogs.bulkCreateBeds.noSpaceLeft');
    if (!suggestion) return null;
    if (suggestion.count <= 0) return t('dialogs.bulkCreateBeds.noSpaceLeft');
    const params = {
      count: suggestion.count,
      path: formatNumber(values.pathM ?? 0, 'length'),
      side: formatNumber(suggestion.crossSideM, 'length'),
      unit: lengthUnit,
    };
    if (suggestion.existingBedCount === 0) {
      return t('dialogs.bulkCreateBeds.suggestion', params);
    }
    return t('dialogs.bulkCreateBeds.suggestionRemaining', {
      ...params,
      existing: t('dialogs.bulkCreateBeds.existingBeds', { count: suggestion.existingBedCount }),
    });
  };
  const suggestionText = describeSuggestion();
  const suggestedCount = preview?.insideCount ?? suggestion?.count ?? 0;
  const applicableCount = suggestedCount > 0 && String(suggestedCount) !== count.trim() ? suggestedCount : null;
  const applySuggestion = (suggested: number): void => {
    updateValues({ count: String(suggested) });
    if (suggested === prefilledCount) setCountEdited(false);
  };

  const handleClose = (): void => {
    if (!isSavingRef.current) {
      onClose();
    }
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (!field?.id || submitDisabled || isSavingRef.current) {
      return;
    }
    const missingLength = values.lengthM === null;
    const missingWidth = values.widthM === null;
    const missingCount = count.trim() === '';
    const missingFirstName = values.firstName.trim() === '';
    const hasLengthError = missingLength || Boolean(plan.errors.lengthM);
    const hasWidthError = missingWidth || Boolean(plan.errors.widthM);
    const hasPathError = Boolean(plan.errors.pathM);
    const hasCountError = missingCount || Boolean(plan.errors.count);
    const hasFirstNameError = missingFirstName || takenNames.length > 0;
    const hasPreviewOverflow = locationId !== undefined && !preview
      && !hasLengthError && !hasWidthError && !hasPathError;

    if (hasLengthError || hasWidthError || hasPathError || hasCountError || hasFirstNameError || hasPreviewOverflow) {
      setMissingFields({
        lengthM: missingLength,
        widthM: missingWidth,
        count: missingCount,
        firstName: missingFirstName,
      });
      setOverflowError(hasPreviewOverflow);
      const target = (hasLengthError || hasPreviewOverflow) ? 'lengthM'
        : hasWidthError ? 'widthM'
        : hasPathError ? 'pathM'
        : hasCountError ? 'count'
        : 'firstName';
      setInvalidFocusRequest((prev) => ({ seq: (prev?.seq ?? 0) + 1, target }));
      return;
    }

    isSavingRef.current = true;
    setIsSaving(true);
    setSubmitError('');
    try {
      await onCreate({
        field: field.id,
        beds: plan.names.map((name, index) => ({
          name, length_m: values.lengthM!, width_m: values.widthM!,
          ...(preview ? { layout: preview.placements[index] } : {}),
        })),
      });
    } catch (error) {
      console.error('Error creating beds', error);
      const serverTaken = readTakenNames(error);
      if (serverTaken && serverTaken.length > 0) {
        setServerTakenNames(serverTaken);
        setInvalidFocusRequest((prev) => ({ seq: (prev?.seq ?? 0) + 1, target: 'firstName' }));
      } else if (isAreaContainmentError(error) || isAreaNameTakenError(error)) {
        setSubmitError(extractApiErrorMessage(
          error, t, t('dialogs.bulkCreateBeds.saveError'), 'area_save',
        ));
      } else {
        setSubmitError(t('dialogs.bulkCreateBeds.saveError'));
      }
    } finally {
      isSavingRef.current = false;
      setIsSaving(false);
    }
  };

  const previewNames = abbreviateNameList(plan.names);
  const disabledReason = isSaving
    ? t('common:disabledReasons.busy')
    : locationId !== undefined && currentLayout === undefined
      ? t('dialogs.bulkCreateBeds.loadingLayout')
      : locationId !== undefined && currentLayout === null
        ? t('dialogs.bulkCreateBeds.loadLayoutError')
        : '';

  return (
    <Dialog
      open={open}
      container={container}
      onClose={handleClose}
      fullWidth
      maxWidth="sm"
      fullScreen={fullScreen}
      aria-labelledby={titleId}
    >
      <Box
        component="form"
        noValidate
        onSubmit={(event) => { void handleSubmit(event); }}
        sx={{ display: 'flex', flexDirection: 'column', minHeight: 0, flex: 1 }}
      >
        <DialogTitle id={titleId}>
          {t('dialogs.bulkCreateBeds.title', { field: field?.name ?? '' })}
        </DialogTitle>
        <DialogContent>
          <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2.5, mt: 0.5 }}>
            <Box component="section">
              <Typography variant="subtitle2" component="h3" sx={{ mb: 1 }}>
                {t('dialogs.bulkCreateBeds.dimensionsSection')}
              </Typography>
              {hasBothFieldSides(field) ? (
                <RadioGroup
                  row
                  aria-label={t('dialogs.bulkCreateBeds.orientation')}
                  value={values.orientation}
                  onChange={(event) => updateValues({ orientation: event.target.value as BedOrientation })}
                >
                  <FormControlLabel
                    value="length"
                    control={<Radio size="small" />}
                    label={t('dialogs.bulkCreateBeds.orientationLength')}
                    disabled={isSaving}
                    slotProps={{ typography: { variant: 'body2' } }}
                  />
                  <FormControlLabel
                    value="width"
                    control={<Radio size="small" />}
                    label={t('dialogs.bulkCreateBeds.orientationWidth')}
                    disabled={isSaving}
                    slotProps={{ typography: { variant: 'body2' } }}
                  />
                </RadioGroup>
              ) : null}
              <Box sx={dimensionsRowSx}>
                <MeasurementField
                  kind="length"
                  ref={lengthFieldRef}
                  inputRef={lengthInputRef}
                  autoFocus
                  label={t('dialogs.bulkCreateBeds.length', { unit: lengthUnit })}
                  margin="dense"
                  required
                  value={values.lengthM}
                  metricOptions={bedDimensionInputFormat}
                  disabled={isSaving}
                  error={Boolean(lengthErrorText)}
                  helperText={lengthErrorText}
                  onValueChange={(lengthM) => updateValues({ lengthM })}
                  onInvalidValue={() => updateValues({ lengthM: Number.NaN })}
                />
                <MeasurementField
                  kind="length"
                  ref={widthFieldRef}
                  inputRef={widthInputRef}
                  label={t('dialogs.bulkCreateBeds.width', { unit: lengthUnit })}
                  margin="dense"
                  required
                  value={values.widthM}
                  metricOptions={bedDimensionInputFormat}
                  disabled={isSaving}
                  error={Boolean(widthErrorText)}
                  helperText={widthErrorText}
                  onValueChange={(widthM) => updateValues({ widthM })}
                  onInvalidValue={() => updateValues({ widthM: Number.NaN })}
                />
                <MeasurementField
                  kind="length"
                  ref={pathFieldRef}
                  inputRef={pathInputRef}
                  label={t('dialogs.bulkCreateBeds.pathWidth', { unit: lengthUnit })}
                  margin="dense"
                  value={values.pathM}
                  metricOptions={bedDimensionInputFormat}
                  disabled={isSaving}
                  error={Boolean(pathErrorText)}
                  helperText={pathErrorText}
                  onValueChange={(pathM) => updateValues({ pathM })}
                  onInvalidValue={() => updateValues({ pathM: Number.NaN })}
                />
              </Box>
            </Box>

            <Box component="section">
              <Typography variant="subtitle2" component="h3" sx={{ mb: 1 }}>
                {t('dialogs.bulkCreateBeds.countSection')}
              </Typography>
              <Box sx={formRowSx}>
                <TextField
                  ref={countFieldRef}
                  inputRef={countInputRef}
                  label={t('dialogs.bulkCreateBeds.count')}
                  type="number"
                  margin="dense"
                  sx={compactFieldSx}
                  value={count}
                  required
                  disabled={isSaving}
                  error={Boolean(countErrorText)}
                  helperText={countErrorText}
                  onChange={(event) => updateValues({ count: event.target.value })}
                  slotProps={{ htmlInput: { min: 1, step: 1, inputMode: 'numeric' } }}
                />
              </Box>
              {suggestionText ? (
                <Box
                  sx={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 2 }}
                  aria-live="polite"
                >
                  <Typography variant="body2" color="text.secondary">
                    {suggestionText}
                  </Typography>
                  {applicableCount !== null ? (
                    <Link
                      component="button"
                      type="button"
                      variant="body2"
                      disabled={isSaving}
                      sx={{ flexShrink: 0 }}
                      onClick={() => applySuggestion(applicableCount)}
                    >
                      {t('dialogs.bulkCreateBeds.applySuggestion', { count: applicableCount })}
                    </Link>
                  ) : null}
                </Box>
              ) : null}
            </Box>

            <Box component="section">
              <Typography variant="subtitle2" component="h3" sx={{ mb: 1 }}>
                {t('dialogs.bulkCreateBeds.namingSection')}
              </Typography>
              <Box sx={formRowSx}>
                <TextField
                  ref={firstNameFieldRef}
                  inputRef={firstNameInputRef}
                  label={t('dialogs.bulkCreateBeds.firstName')}
                  margin="dense"
                  sx={mediumFieldSx}
                  required
                  value={values.firstName}
                  disabled={isSaving}
                  error={Boolean(firstNameErrorText) || firstNameHasTakenError}
                  helperText={firstNameErrorText}
                  onChange={(event) => updateValues({ firstName: event.target.value })}
                  slotProps={{
                    htmlInput: {
                      maxLength: 200,
                      ...(firstNameHasTakenError && !firstNameErrorText ? { 'aria-describedby': takenNamesAlertId } : {}),
                    },
                  }}
                />
              </Box>
            </Box>

            <Box component="section" aria-live="polite">
              <Typography variant="subtitle2" component="h3" sx={{ mb: 1 }}>
                {t('dialogs.bulkCreateBeds.previewSection')}
              </Typography>
              {plan.names.length > 0 ? (
                <>
                  <Box
                    component="ul"
                    aria-label={t('dialogs.bulkCreateBeds.previewList')}
                    // Names contain spaces ("E 1 1"), so a comma separates them.
                    sx={{
                      display: 'flex',
                      flexWrap: 'wrap',
                      columnGap: 0.5,
                      listStyle: 'none',
                      p: 0,
                      m: 0,
                      '& > li:not(:last-of-type)::after': { content: '","' },
                    }}
                  >
                    {previewNames.map((name, index) => (
                      <Typography key={`${name}-${index}`} component="li" variant="body2">
                        {name}
                      </Typography>
                    ))}
                  </Box>
                  {plan.areaPerBedSqm !== null && plan.totalAreaSqm !== null ? (
                    <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>
                      {t('dialogs.bulkCreateBeds.summary', {
                        count: plan.names.length,
                        area: formatNumber(plan.areaPerBedSqm, 'area'),
                        total: formatNumber(plan.totalAreaSqm, 'area'),
                        unit: areaUnit,
                      })}
                    </Typography>
                  ) : null}
                </>
              ) : (
                <Typography variant="body2" color="text.secondary">
                  {t('dialogs.bulkCreateBeds.previewEmpty')}
                </Typography>
              )}
              {takenNames.length > 0 ? (
                <Alert id={takenNamesAlertId} severity="error" sx={{ mt: 1.5 }}>
                  {t('dialogs.bulkCreateBeds.namesTaken', {
                    count: takenNames.length,
                    names: abbreviateNameList(takenNames).join(', '),
                  })}
                </Alert>
              ) : null}
              {areaOverflow ? (
                <Alert severity="warning" sx={{ mt: 1.5 }}>
                  {t('dialogs.bulkCreateBeds.areaWarning', {
                    newArea: formatNumber(areaOverflow.newArea, 'area'),
                    existingArea: formatNumber(areaOverflow.existingArea, 'area'),
                    fieldArea: formatNumber(areaOverflow.fieldArea, 'area'),
                    unit: areaUnit,
                  })}
                </Alert>
              ) : null}
              {preview && plan.isComplete ? (
                <BulkBedLayoutPreview preview={preview} rotation={rotation} />
              ) : null}
              {locationId !== undefined && currentLayout === undefined ? (
                <Typography variant="body2" role="status" sx={{ mt: 1 }}>
                  {t('dialogs.bulkCreateBeds.loadingLayout')}
                </Typography>
              ) : null}
              {currentLayout === null ? (
                <Alert severity="error" sx={{ mt: 1 }} action={
                  <Button type="button" color="inherit" onClick={() => setLayoutAttempt(attempt => attempt + 1)}>
                    {t('common:runtime.retryAction')}
                  </Button>
                }>{t('dialogs.bulkCreateBeds.loadLayoutError')}</Alert>
              ) : null}
              {location && locationId === undefined ? (
                <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>
                  {t('dialogs.bulkCreateBeds.missingParcelDimensions')}
                </Typography>
              ) : null}
            </Box>
            {submitError ? <SaveErrorAlert>{submitError}</SaveErrorAlert> : null}
          </Box>
        </DialogContent>
        <DialogActions>
          <DisabledActionTooltip title={isSaving ? t('common:disabledReasons.busy') : ''}>
            <Button type="button" onClick={handleClose} disabled={isSaving}>
              {t('common:actions.cancel')}
            </Button>
          </DisabledActionTooltip>
          <DisabledActionTooltip title={disabledReason}>
            <Button
              type="submit"
              variant="contained"
              disabled={submitDisabled}
              loading={isSaving}
              loadingPosition="start"
            >
              <span>
                {plan.names.length > 0
                  ? t('dialogs.bulkCreateBeds.submitCount', { count: plan.names.length })
                  : t('dialogs.bulkCreateBeds.submit')}
              </span>
            </Button>
          </DisabledActionTooltip>
        </DialogActions>
      </Box>
    </Dialog>
  );
}
