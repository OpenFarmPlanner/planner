import { useEffect, useId, useRef, useState } from 'react';
import { Button, Dialog, DialogActions, DialogContent, DialogTitle, Stack, TextField, Typography } from '@mui/material';
import { extractApiErrorMessage } from '../api/errors';
import { SaveErrorAlert } from '../deployAnnouncement/SaveErrorAlert';
import { DisabledActionTooltip } from '../components/DisabledActionTooltip';
import { useTranslation } from '../i18n';
import { focusFirstInvalidField } from '../utils/formValidation';
import { computeSeasonLabel, formatSeasonPeriod } from './formatSeasonDate';
import { computeFirstSeasonPeriod, suggestFirstSeasonYear } from './seasonPeriodMath';
import { LegacySeasonPatternNote, SeasonStartMonthField } from './SeasonStartMonthField';

export function FirstSeasonDialog({ defaultMonth, existingDay, onCreate, onClose }: {
  defaultMonth: number;
  existingDay: number;
  onCreate: (year: number, month: number) => Promise<void>;
  onClose: () => void;
}) {
  const { t } = useTranslation(['navigation', 'common']);
  const titleId = useId();
  const [month, setMonth] = useState(defaultMonth);
  const [today] = useState(() => new Date());
  // Until the user types a year, the suggestion follows the chosen start month.
  const [typedYear, setYear] = useState<string | null>(null);
  const year = typedYear ?? String(suggestFirstSeasonYear(today, month));
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [invalidFocusSeq, setInvalidFocusSeq] = useState(0);
  const saving = useRef(false);
  const yearFieldRef = useRef<HTMLDivElement | null>(null);
  const yearInputRef = useRef<HTMLInputElement | null>(null);
  const validYear = /^\d{1,4}$/.test(year) && Number(year) >= 1 && Number(year) <= 9998;
  const preview = validYear ? computeFirstSeasonPeriod(Number(year), month) : null;

  useEffect(() => {
    if (invalidFocusSeq === 0) return;
    focusFirstInvalidField([{ focusTarget: yearInputRef.current, scrollTarget: yearFieldRef.current }]);
  }, [invalidFocusSeq]);

  const submit = async () => {
    if (saving.current) return;
    if (!validYear) {
      setInvalidFocusSeq(seq => seq + 1);
      return;
    }
    saving.current = true;
    setSubmitting(true);
    setError(null);
    try {
      await onCreate(Number(year), month);
    } catch (cause) {
      setError(extractApiErrorMessage(cause, t, t('navigation:seasonSwitcher.suggestion.createError')));
    } finally {
      saving.current = false;
      setSubmitting(false);
    }
  };

  const busyTooltip = submitting ? t('common:disabledReasons.busy') : '';

  return (
    <Dialog open onClose={submitting ? undefined : onClose} maxWidth="xs" fullWidth aria-labelledby={titleId}>
      <Stack component="form" noValidate onSubmit={event => { event.preventDefault(); void submit(); }}>
        <DialogTitle id={titleId}>{t('navigation:firstSeason.title')}</DialogTitle>
        <DialogContent>
          <Stack spacing={2} sx={{ pt: 0.75 }}>
            <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1.5}>
              <TextField ref={yearFieldRef} inputRef={yearInputRef} autoFocus fullWidth label={t('navigation:firstSeason.year')}
                value={year} onChange={event => setYear(event.target.value)} disabled={submitting}
                error={!validYear} helperText={!validYear ? t('navigation:firstSeason.yearRange') : undefined}
                slotProps={{ htmlInput: { inputMode: 'numeric', maxLength: 4 } }} />
              <SeasonStartMonthField month={month} onChange={setMonth} disabled={submitting} />
            </Stack>
            {preview && <Typography aria-live="polite" sx={{ fontWeight: 600 }}>
              {computeSeasonLabel(preview.start_date, preview.end_date)}
              {' · '}
              {formatSeasonPeriod(preview.start_date, preview.end_date)}
            </Typography>}
            <Typography variant="body2" color="text.secondary">{t('navigation:firstSeason.recurs')}</Typography>
            <LegacySeasonPatternNote day={existingDay} month={defaultMonth} />
            {error && <SaveErrorAlert>{error}</SaveErrorAlert>}
          </Stack>
        </DialogContent>
        <DialogActions>
          <DisabledActionTooltip title={busyTooltip}>
            <Button type="button" onClick={onClose} disabled={submitting}>{t('common:actions.cancel')}</Button>
          </DisabledActionTooltip>
          <DisabledActionTooltip title={busyTooltip}>
            <Button type="submit" variant="contained" disabled={submitting}>
              {t('navigation:seasonSwitcher.suggestion.create')}
            </Button>
          </DisabledActionTooltip>
        </DialogActions>
      </Stack>
    </Dialog>
  );
}
