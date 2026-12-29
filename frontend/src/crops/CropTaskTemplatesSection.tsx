import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from 'react';
import AddIcon from '@mui/icons-material/Add';
import InfoOutlinedIcon from '@mui/icons-material/InfoOutlined';
import { Alert, Box, Button, CircularProgress, Dialog, DialogActions, DialogContent, DialogTitle, MenuItem, Stack, TextField, Typography, useMediaQuery, useTheme } from '@mui/material';
import { AppTooltip } from '../components/AppTooltip';
import { cropTaskTemplateAPI } from '../api/api';
import type { CropTaskTemplate, CropTaskTemplateWrite, TaskReferenceEvent } from '../api/types';
import type { PlanningType } from './siteHealth';
import { useTranslation } from '../i18n';
import { useSubmitFieldErrors } from '../hooks/useSubmitFieldErrors';
import { exceedsFreeTextLimit, MAX_FREE_TEXT_LENGTH } from '../utils/formValidation';
import { createMonthDayFormat, parseMonthDay } from '../utils/monthDay';
import { resolveLocaleFromLanguage } from '../utils/numberLocalization';
import { ConfirmationDialog } from '../components/feedback/ConfirmationDialog';
import { YearlessDateField } from '../components/inputs/YearlessDateField';
import LoadRetryButton from '../components/LoadRetryButton';
import { formGridSx, formGridFieldSx, formGridFullRowSx } from '../components/forms/formLayout';
import { CropDetailList, CropDetailListRow } from './CropDetailList';

const EVENTS: TaskReferenceEvent[] = ['propagation_start', 'sowing', 'planting', 'harvest_start', 'harvest_end'];
/** Long enough to read the hint after a tap. */
const HINT_TOUCH_DURATION = 8000;
type RepeatMode = 'once' | 'yearly' | 'interval';

function repeatModeOf(template: CropTaskTemplate | null, defaultPlanningType?: PlanningType): RepeatMode {
  if (template) {
    if (template.repeat_yearly) return 'yearly';
    if (template.repeat_interval_days) return 'interval';
    return 'once';
  }
  return defaultPlanningType === 'perennial' ? 'yearly' : 'once';
}

export function CropTaskTemplatesSection({
  cropId,
  defaultPlanningType = 'single_cycle',
  supportsPerennial = false,
}: {
  cropId: number;
  defaultPlanningType?: PlanningType;
  supportsPerennial?: boolean;
}) {
  const { t, i18n } = useTranslation(['crops', 'dashboard', 'common']);
  const dateLocale = resolveLocaleFromLanguage(i18n.resolvedLanguage ?? i18n.language);
  const monthDayFormat = useMemo(() => createMonthDayFormat(dateLocale), [dateLocale]);
  const [rows, setRows] = useState<CropTaskTemplate[]>([]);
  const [failed, setFailed] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [retry, setRetry] = useState(0);
  const [editing, setEditing] = useState<CropTaskTemplate | null | undefined>();
  const [deleting, setDeleting] = useState<CropTaskTemplate | null>(null);
  const [busy, setBusy] = useState(false);
  const [deleteError, setDeleteError] = useState(false);
  const lock = useRef(false);
  const titleId = useId();
  useEffect(() => {
    let cancelled = false;
    setLoaded(false);
    setFailed(false);
    cropTaskTemplateAPI.list(cropId).then((response) => {
      if (!cancelled) { setRows(response.results); setLoaded(true); }
    }).catch(() => { if (!cancelled) setFailed(true); });
    return () => { cancelled = true; };
  }, [cropId, retry]);
  const remove = async () => {
    if (!deleting || lock.current) return;
    lock.current = true;
    setBusy(true);
    setDeleteError(false);
    try {
      await cropTaskTemplateAPI.delete(deleting.id);
      setRows((previous) => previous.filter((row) => row.id !== deleting.id));
      setDeleting(null);
    } catch { setDeleteError(true); }
    finally { lock.current = false; setBusy(false); }
  };
  const recurrenceSummary = (row: CropTaskTemplate) => {
    if (row.repeat_yearly) return t('crops:taskTemplates.repeatModes.yearly');
    if (!row.repeat_interval_days) return t('crops:taskTemplates.once');
    const interval = t('crops:taskTemplates.repeatEvery', { count: row.repeat_interval_days });
    const end = row.repeat_until === 'count'
      ? t('crops:taskTemplates.occurrences', { count: row.repeat_count ?? 0 })
      : row.repeat_until === 'harvest_start' || row.repeat_until === 'harvest_end'
        ? t('crops:taskTemplates.repeatUntilEvent', { event: t(`dashboard:events.${row.repeat_until}`) })
        : null;
    return [interval, end].filter(Boolean).join(' · ');
  };
  const formatCalendarDate = (value?: string) => {
    const parsed = value ? parseMonthDay(value) : null;
    return parsed ? monthDayFormat.format(...parsed) : value ?? '';
  };
  return <Box component="section" aria-labelledby={titleId}
    sx={{ mb: 3, p: { xs: 1.25, sm: 2 }, border: '1px solid', borderColor: 'surface.surfaceBorder', borderRadius: 2, minWidth: 0 }}>
    <Stack direction="row" sx={{ flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 1, mb: 1 }}>
      <Stack direction="row" spacing={0.5} sx={{ alignItems: 'center' }}>
        <Typography id={titleId} variant="h6">{t('crops:taskTemplates.title')}</Typography>
        <AppTooltip title={t('crops:taskTemplates.hint')} enterTouchDelay={0} leaveTouchDelay={HINT_TOUCH_DURATION}>
          <Box component="span" tabIndex={0} sx={{ display: 'inline-flex', color: 'text.secondary' }}>
            <InfoOutlinedIcon fontSize="small" />
          </Box>
        </AppTooltip>
      </Stack>
      <Button variant="outlined" startIcon={<AddIcon />} disabled={!loaded}
        onClick={() => setEditing(null)}>{t('crops:taskTemplates.add')}</Button>
    </Stack>
    {!loaded && !failed && <CircularProgress size={20} aria-label={t('common:messages.loading')} />}
    {failed && <Alert severity="error" action={<LoadRetryButton onClick={() => setRetry((value) => value + 1)} />}>{t('crops:taskTemplates.loadError')}</Alert>}
    {loaded && rows.length === 0 && <Typography variant="body2" color="text.secondary">{t('crops:taskTemplates.empty')}</Typography>}
    {loaded && rows.length > 0 && <CropDetailList>
      {rows.map((row) => <CropDetailListRow
        key={row.id}
        name={row.title}
        description={row.description}
        metadata={<>
          <Typography variant="body2" color="text.secondary">{t(`dashboard:events.${row.reference_event}`)}</Typography>
          {row.reference_event === 'calendar_date'
            ? <Typography variant="body2" color="text.secondary">{formatCalendarDate(row.calendar_month_day)}</Typography>
            : <Typography variant="body2" color="text.secondary">{t('crops:taskTemplates.offsetValue', { days: row.day_offset })}</Typography>}
          <Typography variant="body2" color="text.secondary">{recurrenceSummary(row)}</Typography>
        </>}
        editLabel={t('crops:taskTemplates.editNamed', { title: row.title })}
        deleteLabel={t('crops:taskTemplates.deleteNamed', { title: row.title })}
        onEdit={() => setEditing(row)}
        onDelete={() => { setDeleteError(false); setDeleting(row); }}
      />)}
    </CropDetailList>}
    {editing !== undefined && <TemplateEditor
      key={editing?.id ?? 'new'}
      template={editing}
      cropId={cropId}
      defaultPlanningType={defaultPlanningType}
      supportsPerennial={supportsPerennial}
      dateLocale={dateLocale}
      onClose={() => setEditing(undefined)}
      onSaved={(saved) => {
        setRows((previous) => editing ? previous.map((row) => row.id === saved.id ? saved : row) : [...previous, saved]);
        setEditing(undefined);
      }}
    />}
    <ConfirmationDialog open={Boolean(deleting)} title={t('crops:taskTemplates.delete')}
      message={<>{t('crops:taskTemplates.deleteConfirm', { title: deleting?.title })}{deleteError && <Alert severity="error">{t('crops:taskTemplates.saveError')}</Alert>}</>}
      messageTypographyProps={{ component: 'div' }} cancelLabel={t('common:actions.cancel')} confirmLabel={t('common:actions.delete')}
      onCancel={() => { if (!busy) setDeleting(null); }} onConfirm={() => { void remove(); }}
      cancelButtonProps={{ disabled: busy }} confirmButtonProps={{ disabled: busy, color: 'error' }} />
  </Box>;
}

function TemplateEditor({
  template,
  cropId,
  defaultPlanningType,
  supportsPerennial,
  dateLocale,
  onClose,
  onSaved,
}: {
  template: CropTaskTemplate | null;
  cropId: number;
  defaultPlanningType: PlanningType;
  supportsPerennial: boolean;
  dateLocale: string;
  onClose: () => void;
  onSaved: (saved: CropTaskTemplate) => void;
}) {
  const { t } = useTranslation(['crops', 'dashboard', 'common']);
  const canOfferYearly = supportsPerennial || defaultPlanningType === 'perennial' || Boolean(template?.repeat_yearly);
  const initialMode = repeatModeOf(template, defaultPlanningType);
  const [draft, setDraft] = useState<CropTaskTemplateWrite>(template ?? {
    crop: cropId,
    title: '',
    description: '',
    reference_event: 'planting',
    day_offset: 0,
    repeat_yearly: initialMode === 'yearly',
    calendar_month_day: '',
  });
  const [repeatMode, setRepeatMode] = useState<RepeatMode>(initialMode);
  const [calendarMonthDay, setCalendarMonthDay] = useState<string | null>(template?.calendar_month_day ?? '');
  const [invalidDateText, setInvalidDateText] = useState('');
  const [offset, setOffset] = useState(String(draft.day_offset));
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const lock = useRef(false);
  const titleId = useId();
  const fullscreen = useMediaQuery(useTheme().breakpoints.down('md'));
  const isYearly = repeatMode === 'yearly';
  const isInterval = repeatMode === 'interval';
  const isCalendarDate = isYearly && draft.reference_event === 'calendar_date';
  const availableEvents: TaskReferenceEvent[] = isYearly ? [...EVENTS, 'calendar_date'] : EVENTS;
  const validOffset = isCalendarDate || (offset.trim() !== '' && Number.isInteger(Number(offset)) && Math.abs(Number(offset)) <= 3650);
  const validCalendarDate = !isCalendarDate || (calendarMonthDay !== null && calendarMonthDay !== '' && parseMonthDay(calendarMonthDay) !== null);
  const validInterval = !isInterval || (Number.isInteger(draft.repeat_interval_days)
    && (draft.repeat_interval_days ?? 0) >= 1 && (draft.repeat_interval_days ?? 0) <= 3650);
  const validCount = !isInterval || draft.repeat_until !== 'count'
    || (Number.isInteger(draft.repeat_count) && (draft.repeat_count ?? 0) >= 1 && (draft.repeat_count ?? 0) <= 1000);
  const offsetError = validOffset ? '' : t('crops:taskTemplates.offsetInvalid');
  const calendarDateError = !isCalendarDate || validCalendarDate
    ? ''
    : calendarMonthDay === null
      ? t('crops:annualHarvest.invalidDate')
      : t('crops:taskTemplates.calendarDateRequired');
  const fields = useSubmitFieldErrors({
    title: draft.title.trim() ? '' : t('dashboard:form.titleRequired'),
    calendarDate: calendarDateError,
    offset: offsetError,
    interval: validInterval ? '' : t('crops:taskTemplates.intervalInvalid'),
    count: validCount ? '' : t('crops:taskTemplates.countInvalid'),
    description: exceedsFreeTextLimit(draft.description)
      ? t('auth:error.messages.maxLength', { count: MAX_FREE_TEXT_LENGTH }) : '',
  });
  const handleRepeatModeChange = (next: RepeatMode) => {
    setRepeatMode(next);
    if (next === 'interval') {
      setDraft((prev) => ({
        ...prev,
        reference_event: prev.reference_event === 'calendar_date' ? 'planting' : prev.reference_event,
        repeat_yearly: false,
        calendar_month_day: '',
        repeat_interval_days: prev.repeat_interval_days ?? 7,
        repeat_until: prev.repeat_until || 'count',
        repeat_count: prev.repeat_count ?? 3,
      }));
      setCalendarMonthDay('');
      setInvalidDateText('');
    } else if (next === 'yearly') {
      setDraft((prev) => ({
        ...prev,
        repeat_yearly: true,
        repeat_interval_days: null,
        repeat_until: '',
        repeat_count: null,
      }));
    } else {
      setDraft((prev) => ({
        ...prev,
        reference_event: prev.reference_event === 'calendar_date' ? 'planting' : prev.reference_event,
        repeat_yearly: false,
        calendar_month_day: '',
        repeat_interval_days: null,
        repeat_until: '',
        repeat_count: null,
      }));
      setCalendarMonthDay('');
      setInvalidDateText('');
    }
  };
  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (lock.current || !fields.validate()) return;
    lock.current = true; setBusy(true); setFailed(false);
    try {
      const payload: CropTaskTemplateWrite = {
        ...draft,
        title: draft.title.trim(),
        day_offset: isCalendarDate ? 0 : Number(offset),
        repeat_yearly: isYearly,
        calendar_month_day: isCalendarDate ? (calendarMonthDay ?? '') : '',
        repeat_interval_days: isInterval ? draft.repeat_interval_days : null,
        repeat_until: isInterval ? draft.repeat_until : '' as const,
        repeat_count: isInterval && draft.repeat_until === 'count' ? draft.repeat_count : null,
      };
      const response = template ? await cropTaskTemplateAPI.update(template.id, payload) : await cropTaskTemplateAPI.create(payload);
      onSaved(response.data);
    } catch { setFailed(true); }
    finally { lock.current = false; setBusy(false); }
  };
  const close = () => { if (!lock.current) onClose(); };
  // noValidate keeps the browser's validation bubble from replacing the field errors.
  const paperForm = { component: 'form' as const, onSubmit: save, noValidate: true };
  return <Dialog open onClose={close} fullWidth maxWidth="sm" fullScreen={fullscreen} aria-labelledby={titleId}
    slotProps={{ paper: paperForm }}>
    <DialogTitle id={titleId}>{t(template ? 'crops:taskTemplates.edit' : 'crops:taskTemplates.add')}</DialogTitle>
    <DialogContent dividers>
      {failed && <Alert severity="error">{t('crops:taskTemplates.saveError')}</Alert>}
      <Box sx={formGridSx}>
        <TextField autoFocus required label={t('dashboard:form.title')} value={draft.title} disabled={busy} sx={formGridFullRowSx}
          inputRef={fields.inputRefFor('title')} error={Boolean(fields.messageFor('title'))} helperText={fields.messageFor('title') || undefined}
          slotProps={{ htmlInput: { maxLength: 200 } }} onChange={(event) => setDraft({ ...draft, title: event.target.value })} />
        <TextField multiline minRows={2} label={t('dashboard:form.description')} value={draft.description} disabled={busy} sx={formGridFullRowSx}
          inputRef={fields.inputRefFor('description')} error={Boolean(fields.messageFor('description'))}
          helperText={fields.messageFor('description') || undefined}
          onChange={(event) => setDraft({ ...draft, description: event.target.value })} />
        <TextField select label={t('crops:taskTemplates.recurring')} value={repeatMode} disabled={busy} sx={formGridFullRowSx}
          onChange={(event) => handleRepeatModeChange(event.target.value as RepeatMode)}>
          <MenuItem value="once">{t('crops:taskTemplates.repeatModes.once')}</MenuItem>
          {canOfferYearly && <MenuItem value="yearly">{t('crops:taskTemplates.repeatModes.yearly')}</MenuItem>}
          <MenuItem value="interval">{t('crops:taskTemplates.repeatModes.interval')}</MenuItem>
        </TextField>
        <TextField select label={t('crops:taskTemplates.reference')} value={draft.reference_event} disabled={busy} sx={formGridFieldSx}
          onChange={(event) => setDraft({ ...draft, reference_event: event.target.value as TaskReferenceEvent })}>
          {availableEvents.map((event) => <MenuItem key={event} value={event}>{t(`dashboard:events.${event}`)}</MenuItem>)}
        </TextField>
        {isCalendarDate ? (
          <YearlessDateField
            sx={formGridFieldSx}
            required
            disabled={busy}
            locale={dateLocale}
            label={t('crops:taskTemplates.calendarDate')}
            pickerLabel={t('crops:taskTemplates.openCalendarDatePicker')}
            monthLabel={t('crops:annualHarvest.pickerMonth')}
            daysLabel={t('crops:annualHarvest.pickerDays')}
            value={calendarMonthDay}
            invalidText={calendarMonthDay === null ? invalidDateText : undefined}
            inputRef={fields.inputRefFor('calendarDate')}
            error={fields.messageFor('calendarDate') || undefined}
            onChange={(value, rawText) => {
              setCalendarMonthDay(value);
              setInvalidDateText(value === null ? (rawText ?? '') : '');
            }}
          />
        ) : (
          <TextField type="number" required label={t('crops:taskTemplates.offset')} value={offset} disabled={busy} sx={formGridFieldSx}
            inputRef={fields.inputRefFor('offset')} error={!validOffset}
            helperText={<>
              {offsetError && <Box component="span" sx={{ display: 'block' }}>{offsetError}</Box>}
              <Box component="span" sx={{ display: 'block', color: 'text.secondary' }}>{t('crops:taskTemplates.offsetHint')}</Box>
            </>} slotProps={{ htmlInput: { min: -3650, max: 3650, step: 1 } }}
            onChange={(event) => setOffset(event.target.value)} />
        )}
        {isInterval && <>
          <TextField type="number" required label={t('crops:taskTemplates.interval')} value={draft.repeat_interval_days ?? ''} disabled={busy} sx={formGridFieldSx}
            inputRef={fields.inputRefFor('interval')} error={Boolean(fields.messageFor('interval'))} helperText={fields.messageFor('interval') || undefined}
            slotProps={{ htmlInput: { min: 1, max: 3650, step: 1 } }}
            onChange={(event) => setDraft({ ...draft, repeat_interval_days: event.target.value === '' ? null : Number(event.target.value) })} />
          <TextField select label={t('crops:taskTemplates.until')} value={draft.repeat_until || 'count'} disabled={busy} sx={formGridFieldSx}
            onChange={(event) => setDraft({ ...draft, repeat_until: event.target.value as CropTaskTemplateWrite['repeat_until'] })}>
            <MenuItem value="count">{t('crops:taskTemplates.count')}</MenuItem>
            <MenuItem value="harvest_start">{t('dashboard:events.harvest_start')}</MenuItem>
            <MenuItem value="harvest_end">{t('dashboard:events.harvest_end')}</MenuItem>
          </TextField>
          {draft.repeat_until === 'count' && <TextField type="number" required label={t('crops:taskTemplates.count')} value={draft.repeat_count ?? ''} disabled={busy} sx={formGridFieldSx}
            inputRef={fields.inputRefFor('count')} error={Boolean(fields.messageFor('count'))} helperText={fields.messageFor('count') || undefined}
            slotProps={{ htmlInput: { min: 1, max: 1000, step: 1 } }}
            onChange={(event) => setDraft({ ...draft, repeat_count: event.target.value === '' ? null : Number(event.target.value) })} />}
          <Typography variant="body2" color="text.secondary" sx={formGridFullRowSx}>{t('crops:taskTemplates.repeatHint')}</Typography>
        </>}
      </Box>
    </DialogContent>
    <DialogActions><Button disabled={busy} onClick={close}>{t('common:actions.cancel')}</Button>
      <Button type="submit" variant="contained" loading={busy} loadingPosition="start">{t('common:actions.save')}</Button></DialogActions>
  </Dialog>;
}
