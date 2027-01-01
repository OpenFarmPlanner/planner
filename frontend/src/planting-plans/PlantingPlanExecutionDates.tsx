import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode, type Ref } from 'react';
import { Alert, Box, Button, IconButton, InputAdornment, Stack, TextField, Typography } from '@mui/material';
import ClearIcon from '@mui/icons-material/Clear';
import { plantingPlanAPI } from '../api/api';
import { extractApiErrorMessage } from '../api/errors';
import type { HarvestActualOccurrence, PlantingPlan, PlantingPlanActualDates, Season } from '../api/types';
import { DetailSection } from '../components/layout/DetailPrimitives';
import { FixedDateIcon } from '../components/planting-plans/FixedDateIcon';
import { useTranslation } from '../i18n';
import { formatCalendarDate } from '../utils/dateFormat';
import {
  ACTUAL_DATE_FIELDS, getDetailHarvestDates, getPlanActivityDates, isFixedHarvestDate, isFutureActualDate,
  planDateDeviationLabel,
  type PlantingPlanDateComparison,
} from './plantingPlanActualDates';
import { useSubmitFieldErrors } from '../hooks/useSubmitFieldErrors';
import { formatDateToAPI } from '../utils/isoDate';

export function ActualPlanDateField({
  label, value, onChange, disabled, autoFocus, allowClear, helperText, error, inputRef, fieldRef,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
  autoFocus?: boolean;
  allowClear?: boolean;
  helperText?: string;
  error?: boolean;
  inputRef?: Ref<HTMLInputElement>;
  fieldRef?: Ref<HTMLDivElement>;
}) {
  const { t } = useTranslation('plantingPlans');
  const id = useId();
  return (
    <Stack ref={fieldRef} spacing={0.5} sx={{ minWidth: 0 }}>
      <Typography component="label" htmlFor={id} variant="body2">{label}</Typography>
      <TextField id={id} inputRef={inputRef} type="date" size="small" value={value} disabled={disabled} autoFocus={autoFocus}
        error={error} onChange={event => onChange(event.target.value)} helperText={helperText}
        slotProps={{
          formHelperText: helperText ? { 'aria-live': 'polite' } : undefined,
          input: allowClear && value ? { endAdornment: <InputAdornment position="end">
            <IconButton type="button" size="small" disabled={disabled} onClick={() => onChange('')}
              aria-label={`${t('actualDates.clear')} · ${label}`}><ClearIcon fontSize="small" /></IconButton>
          </InputAdornment> } : undefined,
        }} />
    </Stack>
  );
}

export function PlanDateComparisonText({ dates, omitMissing = false, fixedPlanned = false }: {
  dates: PlantingPlanDateComparison;
  omitMissing?: boolean;
  /** The planned date was entered and does not follow the planting date (#3371). */
  fixedPlanned?: boolean;
}) {
  const { t } = useTranslation('plantingPlans');
  const dateLabel = (value: string | null) => value ? formatCalendarDate(value) : t('actualDates.missing');
  const plannedLabel = dates.plannedDates?.length
    ? dates.plannedDates.map(dateLabel).join(' · ') : dateLabel(dates.planned);
  const difference = planDateDeviationLabel(dates, t);
  return (
    <Stack component="span" spacing={0.25}>
      <Typography component="span" variant="inherit" sx={{ fontWeight: 600 }}>
        {t(`actualDates.activities.${dates.activity}`)}
      </Typography>
      {(!omitMissing || dates.planned) && <Typography component="span" variant="inherit">{t('actualDates.modes.planned')}{' '}
        <Box component="span">{plannedLabel}</Box>
        {fixedPlanned && dates.planned && <FixedDateIcon />}
      </Typography>}
      {(!omitMissing || dates.actual) && <Typography component="span" variant="inherit">{t('actualDates.modes.actual')}{' '}
        <Box component="span">{dateLabel(dates.actual)}</Box>
      </Typography>}
      {dates.estimate && <Typography component="span" variant="inherit">{t('actualDates.modes.expected')}{' '}
        <Box component="span">{dateLabel(dates.estimate)}</Box>
      </Typography>}
      {difference && <Typography component="span" variant="inherit">{difference}</Typography>}
    </Stack>
  );
}

interface PlantingPlanExecutionDatesProps {
  plan: PlantingPlan & { id: number };
  group: 'planting' | 'harvest';
  sourceSeasonId?: number;
  season?: Season;
  occurrence?: HarvestActualOccurrence;
  showOccurrenceYear?: boolean;
  observedFirstHarvest?: string | null;
  /** What to know about the planned dates, shown below them. */
  note?: string;
  children?: ReactNode;
  editable: boolean;
  onSaved: (dates: PlantingPlanActualDates & Pick<PlantingPlan, 'seasonal_harvest' | 'harvest_actual_occurrences'>) => void;
  onDirtyChange: (dirty: boolean) => void;
}

export function PlantingPlanExecutionDates({
  plan, group, sourceSeasonId, season, occurrence, showOccurrenceYear, observedFirstHarvest, note, children, editable, onSaved, onDirtyChange,
}: PlantingPlanExecutionDatesProps) {
  const { t } = useTranslation(['plantingPlans', 'common']);
  const [draft, setDraft] = useState<PlantingPlanActualDates | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState('');
  const editButton = useRef<HTMLButtonElement>(null);
  const restoreFocus = useRef(false);
  const isHarvest = group === 'harvest';
  const dates = isHarvest ? getDetailHarvestDates(plan, season, occurrence)
    : getPlanActivityDates(plan).filter(({ activity }) => activity !== 'harvestStart' && activity !== 'harvestEnd');
  const saved: PlantingPlanActualDates = occurrence ? {
    actual_harvest_start_date: occurrence.actual_start_date,
    recorded_harvest_end_date: occurrence.actual_end_date,
  } : plan;
  const visibleDates = dates.filter(date => date.planned !== null || date.actual !== null);
  const firstEditActivity = (visibleDates[0] ?? dates[0]).activity;
  const showObserved = isHarvest && observedFirstHarvest && !dates.find(date => date.activity === 'harvestStart')?.actual;
  const hasChanges = (values: PlantingPlanActualDates) => Object.entries(values).some(([field, value]) =>
    value !== (saved[field as keyof PlantingPlanActualDates] ?? null),
  );

  // Only a changed date is checked, so a stored one never blocks its neighbours (#3205).
  const today = formatDateToAPI(new Date());
  const fieldErrors = useSubmitFieldErrors(Object.fromEntries(dates.map(({ activity }) => {
    const field = ACTUAL_DATE_FIELDS[activity];
    const value = draft?.[field];
    const refused = value !== saved[field] && isFutureActualDate(value, today);
    return [field, refused ? t('actualDates.futureDate') : ''];
  })) as Record<keyof PlantingPlanActualDates, string>);

  useEffect(() => {
    if (draft === null && restoreFocus.current) {
      restoreFocus.current = false;
      editButton.current?.focus();
    }
  }, [draft]);

  const close = () => {
    restoreFocus.current = true;
    setDraft(null);
    setSaveError('');
    fieldErrors.reset();
    onDirtyChange(false);
  };

  const updateDate = (field: keyof PlantingPlanActualDates, value: string | null) => {
    const next = { ...draft, [field]: value };
    setDraft(next);
    onDirtyChange(hasChanges(next));
  };

  const save = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!draft || saving) return;
    const changes: PlantingPlanActualDates = Object.fromEntries(Object.entries(draft).filter(([field, value]) =>
      (saved[field as keyof PlantingPlanActualDates] ?? null) !== value,
    ));
    if (!Object.keys(changes).length) {
      close();
      return;
    }
    if (!fieldErrors.validate()) return;
    setSaving(true);
    setSaveError('');
    try {
      if (occurrence && season) {
        const { data } = await plantingPlanAPI.saveHarvestActualDates(plan.id, season.id, {
          year: occurrence.year,
          start_date: changes.actual_harvest_start_date,
          end_date: changes.recorded_harvest_end_date,
        }, sourceSeasonId);
        onSaved(data);
      } else {
        const { data } = await plantingPlanAPI.patch(plan.id, changes, sourceSeasonId);
        onSaved({
          ...Object.fromEntries(Object.keys(changes).map(field => [field, data[field as keyof PlantingPlanActualDates]])),
          seasonal_harvest: data.seasonal_harvest,
          harvest_actual_occurrences: data.harvest_actual_occurrences,
        });
      }
      close();
    } catch (failure) {
      setSaveError(extractApiErrorMessage(failure, t, t('actualDates.saveError')));
    } finally {
      setSaving(false);
    }
  };

  if (!isHarvest && !editable && !visibleDates.length) return null;
  return (
    <DetailSection title={showOccurrenceYear && occurrence?.year != null
      ? t('actualDates.harvestOccurrence', { year: occurrence.year })
      : t(isHarvest ? 'details.harvestDates' : 'details.plantingDates')} outlined={!isHarvest}>
      {draft ? (
        <Stack component="form" spacing={1.5} onSubmit={event => { void save(event); }}
          onKeyDown={event => { if (event.key === 'Escape' && !saving) { event.stopPropagation(); close(); } }}>
          <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', sm: 'repeat(2, minmax(0, 1fr))' }, gap: 1.5 }}>
            {dates.map(date => {
              const field = ACTUAL_DATE_FIELDS[date.activity];
              return (
                <ActualPlanDateField
                  key={field}
                  label={t(`actualDates.actualLabels.${date.activity}`)}
                  value={(field in draft ? draft[field] : saved[field]) ?? ''}
                  onChange={value => updateDate(field, value || null)}
                  disabled={saving}
                  autoFocus={date.activity === firstEditActivity}
                  allowClear
                  inputRef={fieldErrors.inputRefFor(field)}
                  error={Boolean(fieldErrors.messageFor(field))}
                  helperText={fieldErrors.messageFor(field) || (date.planned
                    ? `${t('actualDates.modes.planned')} ${formatCalendarDate(date.planned)}` : undefined)}
                />
              );
            })}
          </Box>
          {saveError && <Alert severity="error">{saveError}</Alert>}
          <Stack direction="row" spacing={1.5}>
            <Button onClick={close} disabled={saving}>{t('common:actions.cancel')}</Button>
            <Button type="submit" variant="contained" disabled={saving || !hasChanges(draft)}>{t('common:actions.save')}</Button>
          </Stack>
        </Stack>
      ) : (
        <Stack spacing={1.25} sx={{ alignItems: 'flex-start' }}>
          {visibleDates.length > 0 && <Box component="ul" sx={{
            display: 'grid', gridTemplateColumns: { xs: '1fr', sm: 'repeat(3, minmax(0, 1fr))' },
            gap: { xs: 1, sm: 1.5 }, pl: 0, m: 0, listStyle: 'none', width: '100%',
          }}>
            {visibleDates.map(date => (
              <Box key={date.activity} component="li">
                <PlanDateComparisonText dates={date} omitMissing fixedPlanned={isHarvest && isFixedHarvestDate(
                  plan, date.activity === 'harvestStart' ? 'harvest_date' : 'harvest_end_date',
                )} />
              </Box>
            ))}
          </Box>}
          {isHarvest && (!children || plan.harvest_date) && !dates.some(date => date.planned) && (
            <Typography variant="body2" color="text.secondary">{t('details.noPlannedHarvest')}</Typography>
          )}
          {note && <Typography variant="body2" color="text.secondary">{note}</Typography>}
          {showObserved && <Typography variant="body2">
            {t('details.observedFirstHarvest', { date: formatCalendarDate(observedFirstHarvest) })}
          </Typography>}
          {editable && <Button ref={editButton} onClick={() => setDraft({})}>{t('actualDates.edit')}</Button>}
        </Stack>
      )}
      {children}
    </DetailSection>
  );
}
