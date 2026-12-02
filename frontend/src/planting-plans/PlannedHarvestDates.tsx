import { useState, type FormEvent } from 'react';
import { Alert, Button, Stack, Typography } from '@mui/material';
import { plantingPlanAPI } from '../api/api';
import { extractApiErrorMessage } from '../api/errors';
import type { PlantingPlan } from '../api/types';
import { DetailGrid, DetailRow, DetailSection } from '../components/layout/DetailPrimitives';
import { useTranslation } from '../i18n';
import { formatSeasonDate, resolveSeasonDateLocale } from '../seasons/formatSeasonDate';
import { ActualPlanDateField } from './PlantingPlanExecutionDates';

interface PlannedHarvestDatesProps {
  plan: PlantingPlan & { id: number };
  editable: boolean;
  onSaved: (plan: PlantingPlan) => void;
  onDirtyChange: (dirty: boolean) => void;
}

interface DraftDates {
  start: string;
  end: string;
}

export function PlannedHarvestDates({ plan, editable, onSaved, onDirtyChange }: PlannedHarvestDatesProps) {
  const { t, i18n } = useTranslation(['plantingPlans', 'common', 'fields']);
  const [draft, setDraft] = useState<DraftDates | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState('');
  if (!plan.crop || !plan.planting_date || plan.crop_life_cycle === 'perennial') return null;

  const locale = resolveSeasonDateLocale(i18n);
  const initial = {
    start: plan.harvest_date_is_explicit ? plan.harvest_date ?? '' : '',
    end: plan.harvest_end_date_is_explicit ? plan.harvest_end_date ?? '' : '',
  };
  const invalidStart = Boolean(draft?.start && draft.start < plan.planting_date);
  const invalidEnd = Boolean(draft?.start && draft.end && draft.end < draft.start);
  const dirty = Boolean(draft && (draft.start !== initial.start || draft.end !== initial.end));
  const missingTiming = !plan.harvest_date ? t('tooltips.missingGrowthDuration')
    : !plan.harvest_end_date ? t('tooltips.missingHarvestDuration') : '';
  const changeDraft = (value: DraftDates | null) => {
    setDraft(value);
    setSaveError('');
    onDirtyChange(Boolean(value && (value.start !== initial.start || value.end !== initial.end)));
  };
  const save = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!draft || !dirty || invalidStart || invalidEnd || saving) return;
    setSaving(true);
    setSaveError('');
    try {
      const { data } = await plantingPlanAPI.patch(plan.id, {
        ...(draft.start !== initial.start && { planned_harvest_start_date: draft.start || null }),
        ...(draft.end !== initial.end && { planned_harvest_end_date: draft.end || null }),
      });
      onSaved(data);
      changeDraft(null);
    } catch (error) {
      setSaveError(extractApiErrorMessage(error, t, t('plannedHarvest.saveFailed')));
    } finally {
      setSaving(false);
    }
  };

  return (
    <DetailSection title={t('plannedHarvest.title')} outlined>
      {draft ? (
        <Stack component="form" spacing={1.25} onSubmit={event => { void save(event); }}>
          <Typography variant="body2" color="text.secondary">{t('plannedHarvest.automatic')}</Typography>
          <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1.5}>
            <ActualPlanDateField label={t('actualDates.activities.harvestStart')} value={draft.start}
              onChange={start => changeDraft({ ...draft, start })} disabled={saving} autoFocus allowClear
              helperText={invalidStart ? t('plannedHarvest.invalidStart') : undefined} />
            <ActualPlanDateField label={t('actualDates.activities.harvestEnd')} value={draft.end}
              onChange={end => changeDraft({ ...draft, end })} disabled={saving} allowClear
              helperText={invalidEnd ? t('plannedHarvest.invalidEnd') : undefined} />
          </Stack>
          {saveError && <Alert severity="error">{saveError}</Alert>}
          <Stack direction="row" spacing={1}>
            <Button onClick={() => changeDraft(null)} disabled={saving}>{t('common:actions.cancel')}</Button>
            <Button type="submit" variant="contained" disabled={saving || !dirty || invalidStart || invalidEnd}>
              {t('common:actions.save')}
            </Button>
          </Stack>
        </Stack>
      ) : (
        <Stack spacing={1.25} sx={{ alignItems: 'flex-start' }}>
          <DetailGrid>
            <DetailRow label={t('actualDates.activities.harvestStart')} value={plan.harvest_date
              ? formatSeasonDate(plan.harvest_date, locale) : t('actualDates.missing')} />
            <DetailRow label={t('actualDates.activities.harvestEnd')} value={plan.harvest_end_date
              ? formatSeasonDate(plan.harvest_end_date, locale) : t('actualDates.missing')} />
          </DetailGrid>
          {missingTiming && (
            <Typography variant="body2" color="text.secondary">{missingTiming}</Typography>
          )}
          {editable && <Button onClick={() => changeDraft(initial)}>{t('plannedHarvest.edit')}</Button>}
        </Stack>
      )}
    </DetailSection>
  );
}
