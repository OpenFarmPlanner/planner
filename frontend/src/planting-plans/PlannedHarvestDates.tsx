import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Alert, Button, Stack, Typography } from '@mui/material';
import { plantingPlanAPI } from '../api/api';
import { extractApiErrorMessage } from '../api/errors';
import type { PlantingPlan } from '../api/types';
import { useSubmitFieldErrors } from '../hooks/useSubmitFieldErrors';
import { useTranslation } from '../i18n';
import { ActualPlanDateField } from './PlantingPlanExecutionDates';

interface PlannedHarvestDatesProps {
  plan: PlantingPlan & { id: number };
  sourceSeasonId?: number;
  onSaved: (plan: PlantingPlan) => void;
  onDirtyChange: (dirty: boolean) => void;
}

interface DraftDates {
  start: string;
  end: string;
}

export function PlannedHarvestDates({ plan, sourceSeasonId, onSaved, onDirtyChange }: PlannedHarvestDatesProps) {
  const { t } = useTranslation(['plantingPlans', 'common', 'fields']);
  const [draft, setDraft] = useState<DraftDates | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState('');
  const editButton = useRef<HTMLButtonElement>(null);
  const restoreFocus = useRef(false);
  useEffect(() => {
    if (draft === null && restoreFocus.current) {
      restoreFocus.current = false;
      editButton.current?.focus();
    }
  }, [draft]);

  const initial = {
    start: plan.harvest_date_is_explicit ? plan.harvest_date ?? '' : '',
    end: plan.harvest_end_date_is_explicit ? plan.harvest_end_date ?? '' : '',
  };
  const invalidStart = Boolean(draft?.start && plan.planting_date && draft.start < plan.planting_date);
  const invalidEnd = Boolean(draft?.start && draft.end && draft.end < draft.start);
  const fields = useSubmitFieldErrors({
    start: invalidStart ? t('plannedHarvest.invalidStart') : '',
    end: invalidEnd ? t('plannedHarvest.invalidEnd') : '',
  });
  const dirty = Boolean(draft && (draft.start !== initial.start || draft.end !== initial.end));
  const missingTiming = !plan.harvest_date ? t('tooltips.missingGrowthDuration')
    : !plan.harvest_end_date ? t('tooltips.missingHarvestDuration') : '';
  const changeDraft = (value: DraftDates | null) => {
    setDraft(value);
    setSaveError('');
    onDirtyChange(Boolean(value && (value.start !== initial.start || value.end !== initial.end)));
  };
  const close = () => {
    restoreFocus.current = true;
    changeDraft(null);
    fields.reset();
  };
  const save = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!draft || !dirty || saving || !fields.validate()) return;
    setSaving(true);
    setSaveError('');
    try {
      const { data } = await plantingPlanAPI.patch(plan.id, {
        ...(draft.start !== initial.start && { planned_harvest_start_date: draft.start || null }),
        ...(draft.end !== initial.end && { planned_harvest_end_date: draft.end || null }),
      }, sourceSeasonId);
      onSaved(data);
      close();
    } catch (error) {
      setSaveError(extractApiErrorMessage(error, t, t('plannedHarvest.saveFailed')));
    } finally {
      setSaving(false);
    }
  };

  if (!draft) return (
    <Stack spacing={1.25} sx={{ alignItems: 'flex-start' }}>
      {missingTiming && <Typography variant="body2" color="text.secondary">{missingTiming}</Typography>}
      <Button ref={editButton} onClick={() => changeDraft(initial)}>{t('plannedHarvest.edit')}</Button>
    </Stack>
  );

  return (
    <Stack component="form" noValidate aria-label={t('plannedHarvest.title')} spacing={1.25}
      onSubmit={event => { void save(event); }}
      onKeyDown={event => { if (event.key === 'Escape' && !saving) { event.stopPropagation(); close(); } }}>
      <Typography variant="body2" color="text.secondary">{t('plannedHarvest.automatic')}</Typography>
      <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1.5}>
        <ActualPlanDateField label={t('actualDates.activities.harvestStart')} value={draft.start}
          onChange={start => changeDraft({ ...draft, start })} disabled={saving} autoFocus allowClear
          error={Boolean(fields.messageFor('start'))} inputRef={fields.inputRefFor('start')}
          helperText={invalidStart ? t('plannedHarvest.invalidStart') : undefined} />
        <ActualPlanDateField label={t('actualDates.activities.harvestEnd')} value={draft.end}
          onChange={end => changeDraft({ ...draft, end })} disabled={saving} allowClear
          error={Boolean(fields.messageFor('end'))} inputRef={fields.inputRefFor('end')}
          helperText={invalidEnd ? t('plannedHarvest.invalidEnd') : undefined} />
      </Stack>
      {saveError && <Alert severity="error">{saveError}</Alert>}
      <Stack direction="row" spacing={1}>
        <Button onClick={close} disabled={saving}>{t('common:actions.cancel')}</Button>
        <Button type="submit" variant="contained" disabled={saving || !dirty}>
          {t('common:actions.save')}
        </Button>
      </Stack>
    </Stack>
  );
}
