import { useState } from 'react';
import { Stack, TextField } from '@mui/material';
import { useTranslation } from '../i18n';
import { formatLocalizedNumberForInput, getActiveFormattingLocale, parseLocalizedNumber } from '../utils/numberLocalization';

export interface RowSpacingDraft {
  inRowSpacingM: number | null;
  rowSpacingM: number | null;
}

function SpacingField({ label, value, disabled, automatic = false, onChange }: {
  label: string;
  value: number | null | undefined;
  disabled?: boolean;
  automatic?: boolean;
  onChange: (value: number | null | undefined) => void;
}) {
  const locale = getActiveFormattingLocale();
  const format = (number: number | null | undefined) => number == null ? ''
    : formatLocalizedNumberForInput(number, locale, { maximumFractionDigits: 3 });
  const parse = (input: string) => {
    if (automatic && !input.trim()) return undefined;
    const number = parseLocalizedNumber(input, locale);
    return number !== null && number >= (automatic ? 0 : 0.001) && number <= 999.999
      && Math.abs(number * 1000 - Math.round(number * 1000)) < 1e-8 ? number : null;
  };
  const [text, setText] = useState(() => format(value));
  const [shown, setShown] = useState(value);
  if (shown !== value) {
    setShown(value);
    if (parse(text) !== value) setText(format(value));
  }
  return <TextField size="small" label={label} disabled={disabled} required={!automatic}
    error={value === null && text !== ''} value={text} slotProps={{ htmlInput: { inputMode: 'decimal' } }}
    onChange={event => {
      setText(event.target.value);
      onChange(parse(event.target.value));
    }} />;
}

export function GraphicalRowSpacingFields({ values, disabled, onChange, onBlur, margin }: {
  values: RowSpacingDraft;
  disabled?: boolean;
  onChange: (field: keyof RowSpacingDraft, value: number | null) => void;
  onBlur?: () => void;
  margin?: { value: number | null | undefined; onChange: (value: number | null | undefined) => void };
}) {
  const { t } = useTranslation(['plantingPlans', 'fields']);
  const label = (name: 'rows.inRowSpacing' | 'rows.rowSpacing') => t('fields:graphical.cropLayout.spacingInMetres', { name: t(name) });
  return <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1} useFlexGap sx={{ py: 0.75 }} onBlur={onBlur}>
    <SpacingField label={label('rows.inRowSpacing')} value={values.inRowSpacingM} disabled={disabled}
      onChange={value => onChange('inRowSpacingM', value ?? null)} />
    <SpacingField label={label('rows.rowSpacing')} value={values.rowSpacingM} disabled={disabled}
      onChange={value => onChange('rowSpacingM', value ?? null)} />
    {margin && <SpacingField label={t('fields:graphical.cropLayout.margin')} value={margin.value} disabled={disabled}
      automatic onChange={margin.onChange} />}
  </Stack>;
}
