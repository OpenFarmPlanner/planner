import { useId, useRef, useState, type FormEvent } from 'react';
import { flushSync } from 'react-dom';
import {
  Alert, Box, Button, Dialog, DialogActions, DialogContent, DialogTitle, FormControl, FormHelperText, InputLabel,
  MenuItem, Select, TextField, Typography, useMediaQuery, useTheme,
} from '@mui/material';

import { cropAPI } from '../api/api';
import type { Crop, CropGrowingMethod, CultivationType, TimingWindowKind } from '../api/types';
import { ConfirmationDialog } from '../components/feedback/ConfirmationDialog';
import { formGridFieldSx, formGridFullRowSx, formTwoColumnGridSx } from '../components/forms/formLayout';
import { useTranslation } from '../i18n';
import { findFirstInvalidControl, focusFirstInvalidField } from '../utils/formValidation';
import { growingMethodServerErrors } from './growingMethodServerErrors';
import {
  CULTIVATION_TYPE_LABEL_KEYS,
  GROWING_METHODS_FIELD,
  MAX_GROWING_METHOD_NAME_LENGTH,
  applyGrowingMethodChange,
  growingMethodChanged,
  growingMethodErrors,
  growingMethodWindowKinds,
  methodCultivationTypes,
  toGrowingMethodPayload,
  validateGrowingMethods,
  withCultivationType,
} from './growingMethods';
import { TimingWindowsSection } from './sections/TimingWindowsSection';
import { formatTimingWindows, windowsOfKind } from './timingWindows';
import { cropGrowthDuration } from './growthDurations';
import { getEffectiveCropValue } from './varietyValueSource';
import { useMeasurements } from '../hooks/useMeasurements';
import { SpacingField } from './SpacingField';

const FIELD_LABEL_KEYS = {
  growth_duration_days: 'crops:form.growthDurationDays',
  harvest_duration_days: 'crops:form.harvestDurationDays',
  propagation_duration_days: 'crops:form.propagationDurationDays',
} as const;
const SPACING_LABEL_KEYS = {
  distance_within_row_cm: 'crops:form.distanceWithinRowCm',
  row_spacing_cm: 'crops:form.rowSpacingCm',
} as const;
type NumberField = keyof typeof FIELD_LABEL_KEYS;
type SpacingFieldName = keyof typeof SPACING_LABEL_KEYS;

interface GrowingMethodDialogProps {
  crop: Crop;
  /** The stored method, or a new one without an id. */
  method: CropGrowingMethod;
  onClose: () => void;
  onSaved: (crop: Crop) => void;
}

/** Adds or edits exactly one growing method of a crop (#3096). */
export function GrowingMethodDialog({ crop, method, onClose, onSaved }: GrowingMethodDialogProps) {
  const { t } = useTranslation(['crops', 'common', 'hierarchy']);
  const measurements = useMeasurements();
  const isMetric = measurements.system === 'metric';
  const titleId = useId();
  const typeId = useId();
  const fullscreen = useMediaQuery(useTheme().breakpoints.down('md'));
  const form = useRef<HTMLElement | null>(null);
  const [draft, setDraft] = useState(method);
  const [submitted, setSubmitted] = useState(false);
  const [serverErrors, setServerErrors] = useState<Record<string, string>>({});
  const [saveError, setSaveError] = useState('');
  const [busy, setBusy] = useState(false);
  const [discard, setDiscard] = useState(false);
  const lock = useRef(false);

  const cultivationTypes = methodCultivationTypes(crop);
  const typeOptions = cultivationTypes.includes(draft.cultivation_type)
    ? cultivationTypes : [...cultivationTypes, draft.cultivation_type];
  // The draft goes last, so a name used twice is reported at the draft.
  const validate = (mode: 'change' | 'submit'): Record<string, string> => {
    const others = (crop.growing_methods ?? []).filter((other) => draft.id == null || other.id !== draft.id);
    return growingMethodErrors(validateGrowingMethods([...others, draft], cultivationTypes, t, mode), others.length);
  };
  const errors = { ...serverErrors, ...validate(submitted ? 'submit' : 'change') };

  const update = (next: CropGrowingMethod): void => {
    setDraft(next);
    setServerErrors({});
    setSaveError('');
  };
  const focusFirstError = (): void => {
    focusFirstInvalidField([findFirstInvalidControl(form.current)]);
  };
  const close = (): void => {
    if (lock.current) return;
    if (growingMethodChanged(method, draft)) setDiscard(true);
    else onClose();
  };

  const save = async (event: FormEvent<HTMLElement>): Promise<void> => {
    event.preventDefault();
    form.current = event.currentTarget;
    if (lock.current || crop.id === undefined) return;
    // Rendered first, so the error texts exist when the first one gets the focus.
    flushSync(() => setSubmitted(true));
    if (Object.keys(validate('submit')).length > 0) {
      focusFirstError();
      return;
    }
    lock.current = true;
    setBusy(true);
    setSaveError('');
    let index = 0;
    try {
      const latest = (await cropAPI.get(crop.id)).data;
      const next = applyGrowingMethodChange(latest.growing_methods ?? [], { type: 'save', method: draft });
      if (!next) {
        setSaveError(t('crops:growingMethods.errors.unknown'));
        return;
      }
      index = next.index;
      const response = await cropAPI.updateGrowingMethods(crop.id, next.methods.map((entry) => toGrowingMethodPayload(entry)));
      onSaved(response.data);
    } catch (error) {
      const { fields } = growingMethodServerErrors(error, t);
      const own = growingMethodErrors(fields, index);
      flushSync(() => {
        setServerErrors(own);
        setBusy(false);
        setSaveError(fields[GROWING_METHODS_FIELD]
          ?? (Object.keys(own).length > 0 ? '' : t('crops:growingMethods.saveError')));
      });
      if (Object.keys(own).length > 0) focusFirstError();
    } finally {
      lock.current = false;
      setBusy(false);
    }
  };

  const numberField = (field: NumberField) => {
    const cropValue = field === 'growth_duration_days'
      ? cropGrowthDuration(crop, draft.cultivation_type).days
      : getEffectiveCropValue(crop, field);
    return (
      <TextField
        key={field}
        sx={formGridFieldSx}
        type="number"
        label={t(FIELD_LABEL_KEYS[field])}
        placeholder={cropValue == null ? undefined : t('crops:growingMethods.cropValue', { value: cropValue })}
        value={draft[field] ?? ''}
        disabled={busy}
        onChange={(event) => update({ ...draft, [field]: event.target.value === '' ? null : Number(event.target.value) })}
        error={Boolean(errors[field])}
        helperText={errors[field]}
        slotProps={{ htmlInput: { min: 0, step: 1, inputMode: 'numeric' }, inputLabel: { shrink: true } }}
      />
    );
  };
  const spacingField = (field: SpacingFieldName) => {
    const cropValue = getEffectiveCropValue(crop, field);
    return (
      <SpacingField
        key={field}
        sx={formGridFieldSx}
        label={t(SPACING_LABEL_KEYS[field], { unit: measurements.unit('smallLength') })}
        placeholder={cropValue == null ? undefined : t('crops:growingMethods.cropValue', {
          value: isMetric ? cropValue : measurements.input(cropValue, 'smallLength'),
        })}
        value={draft[field]}
        disabled={busy}
        onValueChange={(value) => update({ ...draft, [field]: value })}
        error={Boolean(errors[field])}
        helperText={errors[field]}
        slotProps={{ inputLabel: { shrink: true } }}
      />
    );
  };
  const cropWindows = (kind: TimingWindowKind): string | undefined => {
    const text = formatTimingWindows(windowsOfKind(crop.effective_timing_windows ?? crop.timing_windows ?? [], kind), t);
    return text ? t('crops:growingMethods.cropWindows', { windows: text }) : undefined;
  };

  // noValidate keeps the browser's validation bubble from replacing the field errors.
  const paperForm = { component: 'form' as const, onSubmit: save, noValidate: true };
  return (
    <>
      <Dialog open fullWidth maxWidth="sm" fullScreen={fullscreen} aria-labelledby={titleId}
        onClose={(_event, reason) => { if (reason !== 'backdropClick') close(); }}
        slotProps={{ paper: paperForm }}>
        <DialogTitle id={titleId}>
          {t(draft.id == null ? 'crops:growingMethods.add' : 'crops:growingMethods.editTitle')}
        </DialogTitle>
        <DialogContent dividers>
          {saveError ? <Alert severity="error" sx={{ mb: 2 }}>{saveError}</Alert> : null}
          <Box sx={formTwoColumnGridSx}>
            <TextField
              autoFocus
              required
              sx={formGridFullRowSx}
              label={t('crops:form.name')}
              placeholder={t('crops:growingMethods.namePlaceholder')}
              value={draft.name}
              disabled={busy}
              onChange={(event) => update({ ...draft, name: event.target.value })}
              error={Boolean(errors.name)}
              helperText={errors.name}
              slotProps={{ htmlInput: { maxLength: MAX_GROWING_METHOD_NAME_LENGTH } }}
            />
            <FormControl sx={formGridFieldSx} error={Boolean(errors.cultivation_type)} disabled={busy}>
              <InputLabel id={`${typeId}-label`}>{t('crops:form.cultivationType')}</InputLabel>
              <Select
                labelId={`${typeId}-label`}
                label={t('crops:form.cultivationType')}
                value={draft.cultivation_type}
                aria-describedby={errors.cultivation_type ? `${typeId}-error` : undefined}
                onChange={(event) => update(withCultivationType(draft, event.target.value as CultivationType))}
              >
                {typeOptions.map((type) => (
                  <MenuItem key={type} value={type}>{t(CULTIVATION_TYPE_LABEL_KEYS[type])}</MenuItem>
                ))}
              </Select>
              {errors.cultivation_type ? (
                <FormHelperText id={`${typeId}-error`}>{errors.cultivation_type}</FormHelperText>
              ) : null}
            </FormControl>
          </Box>
          <Typography variant="h6" sx={{ mt: 2, mb: 1 }}>{t('crops:form.sectionTiming')}</Typography>
          <Box sx={formTwoColumnGridSx}>
            {numberField('growth_duration_days')}
            {numberField('harvest_duration_days')}
            {draft.cultivation_type === 'pre_cultivation' ? numberField('propagation_duration_days') : null}
          </Box>
          <Typography variant="h6" sx={{ mt: 2, mb: 1 }}>{t('crops:form.sectionPlanting')}</Typography>
          <Box sx={formTwoColumnGridSx}>
            {spacingField('distance_within_row_cm')}
            {spacingField('row_spacing_cm')}
          </Box>
          <Typography variant="h6" sx={{ mt: 2 }}>{t('crops:timingWindows.sectionTitle')}</Typography>
          <TimingWindowsSection
            windows={draft.timing_windows}
            errors={errors}
            onChange={(windows) => update({ ...draft, timing_windows: windows })}
            t={t}
            kinds={growingMethodWindowKinds(draft.cultivation_type)}
            showTitle={false}
            getKindFallback={cropWindows}
          />
        </DialogContent>
        <DialogActions>
          <Button onClick={close} disabled={busy}>{t('common:actions.cancel')}</Button>
          <Button type="submit" variant="contained" disabled={busy}>{t('common:actions.save')}</Button>
        </DialogActions>
      </Dialog>
      <ConfirmationDialog open={discard} title={t('crops:form.discardChangesTitle')}
        message={t('crops:form.discardChangesMessage')} cancelLabel={t('crops:form.discardCancel')}
        confirmLabel={t('crops:form.discardConfirm')} onCancel={() => setDiscard(false)} onConfirm={onClose} />
    </>
  );
}
