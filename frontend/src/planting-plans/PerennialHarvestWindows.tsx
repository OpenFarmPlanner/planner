import { useEffect, useId, useRef, useState } from 'react';
import { Alert, Box, Button, CircularProgress, Stack, TextField, Typography } from '@mui/material';
import { isAxiosError } from 'axios';
import { plantingPlanAPI } from '../api/api';
import type { HarvestWindowPage, HarvestWindowUpdate, Season, SeasonalHarvestPeriod } from '../api/types';
import { DisabledActionTooltip } from '../components/DisabledActionTooltip';
import { DetailGrid, DetailRow, DetailSection } from '../components/layout/DetailPrimitives';
import { useTranslation } from '../i18n';
import { formatSeasonDate, formatSeasonPeriod, resolveSeasonDateLocale } from '../seasons/formatSeasonDate';
import { focusFirstInvalidField } from '../utils/formValidation';
import { ActualPlanDateField } from './PlantingPlanExecutionDates';

interface Props {
  sourceSeasonId?: number;
  planId: number;
  page: HarvestWindowPage;
  season: Season | null | undefined;
  editable: boolean;
  onSaved: (data: HarvestWindowUpdate, year: number) => void;
  onPageChange: (year: number) => void;
  onDirtyChange: (dirty: boolean) => void;
}

export function PerennialHarvestWindows({ planId, page, season, editable, sourceSeasonId, onSaved, onPageChange, onDirtyChange }: Props) {
  const { t, i18n } = useTranslation(['plantingPlans', 'common']);
  const [year, setYear] = useState<number>();
  const [draft, setDraft] = useState<SeasonalHarvestPeriod | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<'invalidWindow' | 'saveFailed'>();
  const [startRequiredError, setStartRequiredError] = useState(false);
  const [endRequiredError, setEndRequiredError] = useState(false);
  const [invalidFocusRequest, setInvalidFocusRequest] = useState<{ seq: number; target: 'start' | 'end' } | null>(null);
  const selectId = useId();
  const selectRef = useRef<HTMLSelectElement>(null);
  const startFieldRef = useRef<HTMLDivElement>(null);
  const startInputRef = useRef<HTMLInputElement>(null);
  const endFieldRef = useRef<HTMLDivElement>(null);
  const endInputRef = useRef<HTMLInputElement>(null);
  const savingRef = useRef(false);
  const restoreFocus = useRef(false);
  const { occurrences, previous_year: previousYear, next_year: nextYear } = page;
  const selected = occurrences.find(item => item.year === year) ??
    (editable ? occurrences.find(item => item.conflict) : undefined) ??
    occurrences.find(item => {
      const period = item.conflict ? item.default : item.override ?? item.default;
      return season && period && period.start_date <= season.end_date && period.end_date >= season.start_date;
    }) ?? occurrences.find(item => item.default) ?? occurrences[0];

  useEffect(() => {
    if (!draft && !saving && restoreFocus.current) {
      restoreFocus.current = false;
      selectRef.current?.focus();
    }
  }, [draft, saving]);

  useEffect(() => {
    if (!invalidFocusRequest) return;
    focusFirstInvalidField([
      invalidFocusRequest.target === 'start' && { focusTarget: startInputRef.current, scrollTarget: startFieldRef.current },
      invalidFocusRequest.target === 'end' && { focusTarget: endInputRef.current, scrollTarget: endFieldRef.current },
    ]);
  }, [invalidFocusRequest]);

  const locale = resolveSeasonDateLocale(i18n);
  const formatPeriod = (period: SeasonalHarvestPeriod) => formatSeasonPeriod(period.start_date, period.end_date, locale);
  const currentPeriod = selected?.override ?? selected?.default;
  const hasChanged = (period: SeasonalHarvestPeriod) =>
    period.start_date !== currentPeriod?.start_date || period.end_date !== currentPeriod?.end_date;
  const unchanged = Boolean(draft && !hasChanged(draft));
  const invalidOrder = Boolean(draft && draft.start_date && draft.end_date && draft.start_date > draft.end_date);
  const showStartRequired = Boolean(draft && startRequiredError && !draft.start_date);
  const showEndRequired = Boolean(draft && endRequiredError && !draft.end_date);
  const startErrorText = showStartRequired ? t('harvestWindows.startRequired') : undefined;
  const endErrorText = showEndRequired
    ? t('harvestWindows.endRequired')
    : invalidOrder
      ? t('harvestWindows.invalidOrder')
      : undefined;

  const close = () => {
    restoreFocus.current = true;
    setDraft(null);
    setError(undefined);
    setStartRequiredError(false);
    setEndRequiredError(false);
    setInvalidFocusRequest(null);
    onDirtyChange(false);
  };
  const changeDates = (period: SeasonalHarvestPeriod) => {
    setDraft(period);
    setError(undefined);
    if (startRequiredError && period.start_date) setStartRequiredError(false);
    if (endRequiredError && period.end_date) setEndRequiredError(false);
    onDirtyChange(hasChanged(period));
  };
  const save = async (period: SeasonalHarvestPeriod | null) => {
    if (!selected || !editable || savingRef.current) return;
    if (period) {
      if (!hasChanged(period)) return;
      const missingStart = !period.start_date;
      const missingEnd = !period.end_date;
      const orderInvalid = Boolean(period.start_date && period.end_date && period.start_date > period.end_date);
      if (missingStart || missingEnd || orderInvalid) {
        setStartRequiredError(missingStart);
        setEndRequiredError(missingEnd);
        setInvalidFocusRequest(previous => ({
          seq: (previous?.seq ?? 0) + 1,
          target: missingStart ? 'start' : 'end',
        }));
        return;
      }
    }
    savingRef.current = true;
    setSaving(true);
    setError(undefined);
    try {
      const { data } = period ? await plantingPlanAPI.setHarvestWindow(planId, selected.year, period, sourceSeasonId)
        : await plantingPlanAPI.resetHarvestWindow(planId, selected.year, sourceSeasonId);
      onSaved(data, selected.year);
      close();
    } catch (failure: unknown) {
      setError(isAxiosError(failure) && failure.response?.data?.code === 'invalid_harvest_window'
        ? 'invalidWindow' : 'saveFailed');
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };
  const changePage = (next: number) => {
    setYear(next);
    setError(undefined);
    onPageChange(next);
  };

  const busyTooltip = saving ? t('common:disabledReasons.busy') : '';
  const saveTooltip = saving
    ? t('common:disabledReasons.busy')
    : unchanged
      ? t('common:disabledReasons.noChanges')
      : '';

  return (
    <DetailSection title={t('harvestWindows.title')} outlined>
      {selected ? <Stack spacing={1.25}>
        <TextField id={selectId} select size="small" label={t('harvestWindows.year')} value={selected.year}
          inputRef={selectRef} disabled={Boolean(draft) || saving} slotProps={{ select: { native: true } }}
          onChange={event => { setYear(Number(event.target.value)); setError(undefined); }}
          sx={{ alignSelf: 'flex-start', minWidth: 160, maxWidth: '100%' }}>
          {occurrences.map(item => <option key={item.year} value={item.year}>
            {item.conflict ? t('harvestWindows.yearWithConflict', { year: item.year }) : item.year}
          </option>)}
        </TextField>
        {(previousYear !== null || nextYear !== null) && <Stack direction="row" spacing={1} useFlexGap
          sx={{ flexWrap: 'wrap' }}>
          {previousYear !== null && <Button size="small" disabled={Boolean(draft) || saving}
            onClick={() => changePage(previousYear)}>{t('harvestWindows.previousYears')}</Button>}
          {nextYear !== null && <Button size="small" disabled={Boolean(draft) || saving}
            onClick={() => changePage(nextYear)}>{t('harvestWindows.nextYears')}</Button>}
        </Stack>}
        <DetailGrid>
          <DetailRow label={t('harvestWindows.default')} value={selected.default
            ? formatPeriod(selected.default) : t('actualDates.missing')} />
          {selected.override && <DetailRow label={t('harvestWindows.override')} value={formatPeriod(selected.override)} />}
          {selected.actual_start_date && <DetailRow label={t('actualDates.actualLabels.harvestStart')}
            value={formatSeasonDate(selected.actual_start_date, locale)} />}
          {selected.actual_end_date && <DetailRow label={t('actualDates.actualLabels.harvestEnd')}
            value={formatSeasonDate(selected.actual_end_date, locale)} />}
        </DetailGrid>
        {selected.conflict && <Alert severity="warning">{t('harvestWindows.conflict')}</Alert>}
        {error && <Alert severity="error">{t(`harvestWindows.${error}`)}</Alert>}
        {editable && (draft ? <Stack component="form" noValidate spacing={1.25}
          onSubmit={event => { event.preventDefault(); void save(draft); }}
          onKeyDown={event => { if (event.key === 'Escape' && !saving) { event.stopPropagation(); close(); } }}>
          <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', sm: 'repeat(2, minmax(0, 1fr))' }, gap: 1.5 }}>
            <ActualPlanDateField fieldRef={startFieldRef} inputRef={startInputRef}
              label={t('columns.harvestStartDate')} value={draft.start_date} disabled={saving}
              error={Boolean(startErrorText)} helperText={startErrorText}
              autoFocus onChange={start_date => changeDates({ ...draft, start_date })} />
            <ActualPlanDateField fieldRef={endFieldRef} inputRef={endInputRef}
              label={t('columns.harvestEndDate')} value={draft.end_date} disabled={saving}
              error={Boolean(endErrorText)} helperText={endErrorText}
              onChange={end_date => changeDates({ ...draft, end_date })} />
          </Box>
          <Stack direction="row" spacing={1}>
            <DisabledActionTooltip title={busyTooltip}>
              <Button type="button" onClick={close} disabled={saving}>{t('common:actions.cancel')}</Button>
            </DisabledActionTooltip>
            <DisabledActionTooltip title={saveTooltip}>
              <Button type="submit" variant="contained" disabled={saving || unchanged}
                startIcon={saving ? <CircularProgress size={16} color="inherit" /> : undefined}>
                <span>
                  {t('common:actions.save')}
                </span>
              </Button>
            </DisabledActionTooltip>
          </Stack>
        </Stack> : <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: 'wrap' }}>
          {selected.default && <Button type="button" disabled={saving} onClick={() => {
            setYear(selected.year);
            setDraft(selected.override ?? selected.default);
            setError(undefined);
            setStartRequiredError(false);
            setEndRequiredError(false);
            setInvalidFocusRequest(null);
          }}>{t('harvestWindows.edit')}</Button>}
          {selected.override && <Button type="button" disabled={saving} onClick={() => { setYear(selected.year); void save(null); }}>
            {t('harvestWindows.reset')}
          </Button>}
        </Stack>)}
      </Stack> : <Typography variant="body2" color="text.secondary">{t('harvestWindows.empty')}</Typography>}
    </DetailSection>
  );
}
