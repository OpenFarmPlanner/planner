import { useState } from 'react';
import { Stack, TextField } from '@mui/material';
import { useTranslation } from '../i18n';
import { formatLocalizedNumberForInput, getActiveFormattingLocale, parseLocalizedNumber } from '../utils/numberLocalization';

export interface RowSpacingDraft {
  inRowSpacingM: number | null;
  rowSpacingM: number | null;
}

function SpacingField({ label, value, disabled, onChange }: {
  label: string;
  value: number | null;
  disabled?: boolean;
  onChange: (value: number | null) => void;
}) {
  const locale = getActiveFormattingLocale();
  const format = (number: number | null) => number === null ? ''
    : formatLocalizedNumberForInput(number, locale, { maximumFractionDigits: 3 });
  const parse = (input: string) => {
    const number = parseLocalizedNumber(input, locale);
    return number !== null && number >= 0.001 && number <= 999.999
      && Math.abs(number * 1000 - Math.round(number * 1000)) < 1e-8 ? number : null;
  };
  const [text, setText] = useState(() => format(value));
  const [shown, setShown] = useState(value);
  if (shown !== value) {
    setShown(value);
    if (parse(text) !== value) setText(format(value));
  }
  return <TextField size="small" label={label} disabled={disabled} required
    error={value === null && text !== ''} value={text} slotProps={{ htmlInput: { inputMode: 'decimal' } }}
    onChange={event => {
      setText(event.target.value);
      onChange(parse(event.target.value));
    }} />;
}

export function GraphicalRowSpacingFields({ values, disabled, onChange, onBlur }: {
  values: RowSpacingDraft;
  disabled?: boolean;
  onChange: (field: keyof RowSpacingDraft, value: number | null) => void;
  onBlur?: () => void;
}) {
  const { t } = useTranslation(['plantingPlans', 'fields']);
  const label = (name: 'rows.inRowSpacing' | 'rows.rowSpacing') => t('fields:graphical.cropLayout.spacingInMetres', { name: t(name) });
  return <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1} useFlexGap sx={{ py: 0.75 }} onBlur={onBlur}>
    <SpacingField label={label('rows.inRowSpacing')} value={values.inRowSpacingM} disabled={disabled}
      onChange={value => onChange('inRowSpacingM', value)} />
    <SpacingField label={label('rows.rowSpacing')} value={values.rowSpacingM} disabled={disabled}
      onChange={value => onChange('rowSpacingM', value)} />
  </Stack>;
}
