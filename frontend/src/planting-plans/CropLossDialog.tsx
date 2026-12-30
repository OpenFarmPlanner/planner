import { useId, useState, type FormEvent } from 'react';
import {
  Alert, Box, Button, Dialog, DialogActions, DialogContent, DialogTitle, MenuItem,
  Stack, TextField, Typography, useMediaQuery, type DialogProps,
} from '@mui/material';
import { isAxiosError } from 'axios';
import { cropLossAPI } from '../api/api';
import type { CropLoss, CropLossCause, CropLossType, CropLossUnit } from '../api/types';
import { useMeasurements } from '../hooks/useMeasurements';
import { useTranslation } from '../i18n';
import { resolveSeasonDateLocale } from '../seasons/formatSeasonDate';
import { formatLocalizedNumberForInput, parseLocalizedNumber } from '../utils/numberLocalization';
import { ActualPlanDateField } from './PlantingPlanExecutionDates';
import type { CropLossPlanContext } from './planRecordContext';

const LOSS_TYPES = ['partial', 'total'] satisfies CropLossType[];
const LOSS_CAUSES = ['frost', 'drought', 'waterlogging', 'pests', 'disease', 'other'] satisfies CropLossCause[];
const LOSS_UNITS = ['percent', 'plants', 'sqm'] satisfies CropLossUnit[];

type FormError = 'date' | 'cause' | 'extent' | 'save';

interface CropLossDialogProps {
  planId: number;
  initialDate: string;
  planContext?: CropLossPlanContext;
  /** Optional selected plant count offered for explicit grower confirmation in Graphic. */
  suggestedAffectedPlants?: number;
  container?: DialogProps['container'];
  incident?: CropLoss;
  onClose: () => void;
  onSaved: () => void;
}

export function CropLossDialog({
  planId, initialDate, planContext, suggestedAffectedPlants, container, incident, onClose, onSaved,
}: CropLossDialogProps) {
  const { t, i18n } = useTranslation(['plantingPlans', 'common']);
  const locale = resolveSeasonDateLocale(i18n);
  const measurements = useMeasurements();
  const titleId = useId();
  const small = useMediaQuery(theme => theme.breakpoints.down('sm'));
  const [date, setDate] = useState(incident?.date ?? initialDate);
  const [lossType, setLossType] = useState<CropLossType>(incident?.loss_type ?? 'partial');
  const [cause, setCause] = useState<CropLossCause | ''>(incident?.cause ?? '');
  const [unit, setUnit] = useState<CropLossUnit>(incident?.extent_unit || 'percent');
  const [storedExtent] = useState(() => {
    if (incident?.extent_value == null) return null;
    const { extent_value: value, extent_unit: storedUnit } = incident;
    return { value, unit: storedUnit, text: storedUnit === 'sqm'
      ? measurements.input(Number(value), 'area') : formatLocalizedNumberForInput(Number(value), locale) };
  });
  const [extent, setExtent] = useState(storedExtent?.text ?? '');
  const [note, setNote] = useState(incident?.note ?? '');
  const [error, setError] = useState<FormError>();
  const [saving, setSaving] = useState(false);
  const partial = lossType === 'partial';
  const selectMenuProps = container ? { select: { MenuProps: { container } } } : undefined;
  const canApplySuggestedPlants = Boolean(
    !incident && partial && suggestedAffectedPlants != null
    && Number.isInteger(suggestedAffectedPlants) && suggestedAffectedPlants > 0,
  );
  const suggestedPlantsApplied = canApplySuggestedPlants && unit === 'plants'
    && parseLocalizedNumber(extent, locale) === suggestedAffectedPlants;

  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (saving) return;
    if (!date) { setError('date'); return; }
    if (!cause) { setError('cause'); return; }
    const raw = partial ? extent.trim() : '';
    const amount = raw ? parseLocalizedNumber(raw, locale) : null;
    // The stored value can be finer than its text and than an entry.
    const unchanged = storedExtent?.unit === unit && storedExtent.text === raw;
    if (raw && (amount === null || amount < 0 || amount >= 1_000_000_000
      || (!unchanged && Math.round(amount * 1_000) / 1_000 !== amount)
      || (unit === 'percent' && amount > 100) || (unit === 'plants' && !Number.isInteger(amount)))) {
      setError('extent');
      return;
    }
    // Areas in ft² have the two decimals they are shown with.
    const area = (value: number) => measurements.toMetric(
      measurements.system === 'metric' ? value : Number(value.toFixed(2)), 'area',
    );
    const extentValue = amount === null ? null
      : unchanged && storedExtent ? storedExtent.value
        : String(unit === 'sqm' ? area(amount) : amount);
    const data = {
      date, loss_type: lossType, cause, note,
      extent_value: extentValue,
      extent_unit: amount === null ? '' as const : unit,
    };
    setSaving(true);
    setError(undefined);
    try {
      if (incident) await cropLossAPI.patch(incident.id, data);
      else await cropLossAPI.create({ ...data, planting_plan: planId });
      onSaved();
    } catch (err) {
      const response = isAxiosError<Record<string, unknown>>(err) ? err.response?.data : undefined;
      if (response?.date) setError('date');
      else if (response?.cause) setError('cause');
      else if (partial && (response?.extent_unit || response?.extent_value)) setError('extent');
      else setError('save');
    } finally {
      setSaving(false);
    }
  };

  return <Dialog open fullWidth maxWidth="xs" fullScreen={small} container={container} aria-labelledby={titleId}
    onClose={saving ? undefined : onClose} slotProps={{ paper: { component: 'form', onSubmit: save } }}>
    <DialogTitle id={titleId}>{t(incident ? 'cropLosses.edit' : 'cropLosses.add')}</DialogTitle>
    <DialogContent>
      <Stack spacing={2} sx={{ pt: 0.5 }}>
        {planContext && (
          <Box
            data-testid="crop-loss-plan-context"
            sx={{ px: 1.5, py: 1, borderRadius: 1, bgcolor: 'action.hover', border: 1, borderColor: 'divider' }}
          >
            <Typography variant="subtitle2" sx={{ overflowWrap: 'anywhere' }}>
              {planContext.cropLabel}
            </Typography>
            {planContext.details && (
              <Typography variant="body2" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>
                {planContext.details}
              </Typography>
            )}
          </Box>
        )}
        <ActualPlanDateField label={t('cropLosses.date')} value={date} disabled={saving}
          helperText={error === 'date' ? t('cropLosses.errors.date') : undefined} onChange={value => {
            setDate(value);
            if (error === 'date') setError(undefined);
          }} />
        <TextField select label={t('cropLosses.type')} value={lossType} disabled={saving} slotProps={selectMenuProps}
          onChange={event => { setLossType(event.target.value as CropLossType); setError(undefined); }}>
          {LOSS_TYPES.map(value => <MenuItem key={value} value={value}>{t(`cropLosses.types.${value}`)}</MenuItem>)}
        </TextField>
        <TextField select label={t('cropLosses.cause')} value={cause} disabled={saving} error={error === 'cause'}
          slotProps={selectMenuProps}
          helperText={error === 'cause' ? t('cropLosses.errors.cause') : undefined}
          onChange={event => {
            setCause(event.target.value as CropLossCause);
            if (error === 'cause') setError(undefined);
          }}>
          {LOSS_CAUSES.map(value => <MenuItem key={value} value={value}>{t(`cropLosses.causes.${value}`)}</MenuItem>)}
        </TextField>
        {partial && <Stack spacing={1}>
          <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1.5}>
            <TextField fullWidth label={t('cropLosses.extent')} value={extent} disabled={saving}
              error={error === 'extent'} helperText={error === 'extent' ? t(`cropLosses.errors.${unit}`) : undefined}
              slotProps={{ htmlInput: { inputMode: unit === 'plants' ? 'numeric' : 'decimal' } }}
              onChange={event => {
                setExtent(event.target.value);
                if (error === 'extent') setError(undefined);
              }} />
            <TextField fullWidth select label={t('cropLosses.unit')} value={unit} disabled={saving}
              slotProps={selectMenuProps}
              onChange={event => { setUnit(event.target.value as CropLossUnit); }}>
              {LOSS_UNITS.map(value => <MenuItem key={value} value={value}>{t(`cropLosses.units.${value}`, { unit: measurements.unit('area') })}</MenuItem>)}
            </TextField>
          </Stack>
          {canApplySuggestedPlants && suggestedAffectedPlants != null && (
            <Button
              type="button"
              size="small"
              variant="outlined"
              disabled={saving || suggestedPlantsApplied}
              sx={{ alignSelf: 'flex-start', textAlign: 'left', minHeight: 36 }}
              onClick={() => {
                setUnit('plants');
                setExtent(formatLocalizedNumberForInput(suggestedAffectedPlants, locale));
                if (error === 'extent') setError(undefined);
              }}
            >
              {t('cropLosses.applySelectedPlants', { count: suggestedAffectedPlants })}
            </Button>
          )}
        </Stack>}
        <TextField multiline minRows={2} label={t('cropLosses.note')} value={note} disabled={saving}
          onChange={event => setNote(event.target.value)} slotProps={{ htmlInput: { maxLength: 4000 } }} />
        {error === 'save' && <Alert severity="error">{t('cropLosses.errors.save')}</Alert>}
      </Stack>
    </DialogContent>
    <DialogActions>
      <Button onClick={onClose} disabled={saving}>{t('common:actions.cancel')}</Button>
      <Button variant="contained" type="submit" disabled={saving}>{t('common:actions.save')}</Button>
    </DialogActions>
  </Dialog>;
}
