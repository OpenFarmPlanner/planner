import type { Ref } from 'react';
import { Checkbox, FormControlLabel, Stack, TextField, Typography } from '@mui/material';
import { useTranslation } from '../i18n';
import { formatSeasonDate } from './formatSeasonDate';
import { isValidStartYear, type ManualSeasonStart } from './seasonManualStart';
import { SeasonStartMonthField } from './SeasonStartMonthField';

const GAP = 'navigation:seasonSwitcher.suggestion.gap';

/**
 * Year and month for a transition season's start (#1728), with an exact date
 * as a compact exception for a start that is not the first of a month.
 */
export function SeasonManualStartField({
  value,
  onChange,
  disabled,
  lastSeasonEnd,
  seamlessDate,
  locale,
  showExactDateError = false,
  fieldRef,
  inputRef,
}: {
  value: ManualSeasonStart;
  onChange: (value: ManualSeasonStart) => void;
  disabled?: boolean;
  lastSeasonEnd: string;
  /** The day after the last season; shown as the exact seamless start when it falls inside a month. */
  seamlessDate: string;
  locale: string;
  showExactDateError?: boolean;
  fieldRef?: Ref<HTMLDivElement>;
  inputRef?: Ref<HTMLInputElement>;
}) {
  const { t } = useTranslation(['navigation']);
  const validYear = isValidStartYear(value.year);
  const exactDateError = showExactDateError && !value.exactDate;
  return (
    <Stack spacing={1}>
      {value.exact ? (
        <TextField ref={fieldRef} inputRef={inputRef} type="date" size="small" disabled={disabled}
          label={t(`${GAP}.manualStartLabel`)} value={value.exactDate}
          onChange={event => onChange({ ...value, exactDate: event.target.value })}
          error={exactDateError} helperText={exactDateError ? t(`${GAP}.manualStartRequired`) : undefined}
          slotProps={{ inputLabel: { shrink: true } }} />
      ) : (
        <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1.5}>
          <TextField ref={fieldRef} inputRef={inputRef} size="small" fullWidth disabled={disabled} label={t('navigation:firstSeason.year')}
            value={value.year} onChange={event => onChange({ ...value, year: event.target.value })}
            error={!validYear} helperText={validYear ? undefined : t('navigation:firstSeason.yearRange')}
            slotProps={{ htmlInput: { inputMode: 'numeric', maxLength: 4 } }} />
          <SeasonStartMonthField size="small" disabled={disabled} label={t(`${GAP}.manualMonthLabel`)}
            month={value.month} onChange={month => onChange({ ...value, month })} />
        </Stack>
      )}
      <FormControlLabel sx={{ mr: 0 }} disabled={disabled}
        control={<Checkbox size="small" checked={value.exact}
          onChange={event => onChange({ ...value, exact: event.target.checked })} />}
        label={<Typography variant="body2">{t(`${GAP}.manualExact`)}</Typography>} />
      {value.exact && value.exactDate === seamlessDate && !seamlessDate.endsWith('-01') && (
        <Typography variant="caption" color="text.secondary">
          {t(`${GAP}.manualSeamlessExact`, { date: formatSeasonDate(lastSeasonEnd, locale) })}
        </Typography>
      )}
    </Stack>
  );
}
