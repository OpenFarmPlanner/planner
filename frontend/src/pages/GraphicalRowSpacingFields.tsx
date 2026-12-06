import { useState } from 'react';
import { Stack, TextField } from '@mui/material';
import { useTranslation } from '../i18n';
import { formatLocalizedNumberForInput, getActiveFormattingLocale, parseLocalizedNumber } from '../utils/numberLocalization';

export interface RowSpacingDraft {
  inRowSpacingM: number | null;
  rowSpacingM: number | null;
}

function SpacingField({ label, value, disabled, automatic = false, minimumFractionDigits, requiredHint, onChange }: {
  label: string;
  value: number | null | undefined;
  disabled?: boolean;
  automatic?: boolean;
  requiredHint?: string;
  minimumFractionDigits?: number;
  onChange: (value: number | null | undefined) => void;
}) {
  const locale = getActiveFormattingLocale();
  const format = (number: number | null | undefined) => number == null ? ''
    : formatLocalizedNumberForInput(number, locale, { minimumFractionDigits, maximumFractionDigits: 3 });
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
    helperText={value == null ? requiredHint : undefined}
    error={value == null && (Boolean(requiredHint) || text !== '')} value={text} slotProps={{ htmlInput: { inputMode: 'decimal' } }}
    onChange={event => {
      setText(event.target.value);
      onChange(parse(event.target.value));
    }} />;
}

export function GraphicalRowSpacingFields({ values, disabled, onChange, onBlur, margin, plantSpacingLabel, compact, singleRow, requiredHint }: {
  values: RowSpacingDraft;
  disabled?: boolean;
  onChange: (field: keyof RowSpacingDraft, value: number | null) => void;
  onBlur?: () => void;
  plantSpacingLabel?: string;
  compact?: boolean;
  singleRow?: boolean;
  requiredHint?: string;
  margin?: { value: number | null | undefined; onChange: (value: number | null | undefined) => void };
}) {
  const { t } = useTranslation(['plantingPlans', 'fields']);
  const label = (name: 'rows.inRowSpacing' | 'rows.rowSpacing') => t('fields:graphical.cropLayout.spacingInMetres', { name: t(name) });
  const minimumFractionDigits = plantSpacingLabel ? 2 : undefined;
  return <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1} useFlexGap sx={{ py: 0.75, ...(compact && { width: '100%', display: 'grid',
    gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 212px), 1fr))' }) }} onBlur={onBlur}>
    <SpacingField label={plantSpacingLabel ?? label('rows.inRowSpacing')} value={values.inRowSpacingM} disabled={disabled}
      minimumFractionDigits={minimumFractionDigits} requiredHint={requiredHint}
      onChange={value => onChange('inRowSpacingM', value ?? null)} />
    {!singleRow && <SpacingField label={label('rows.rowSpacing')} value={values.rowSpacingM} disabled={disabled}
      minimumFractionDigits={minimumFractionDigits} requiredHint={requiredHint}
      onChange={value => onChange('rowSpacingM', value ?? null)} />}
    {margin && <SpacingField label={t('fields:graphical.cropLayout.margin')} value={margin.value} disabled={disabled}
      automatic onChange={margin.onChange} />}
  </Stack>;
}
