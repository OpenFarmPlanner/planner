import { useState } from 'react';
import { Stack, TextField } from '@mui/material';
import { useTranslation } from '../i18n';
import { useCalculatedMarker } from './useCalculatedMarker';
import { useMetreDisplay } from '../hooks/useMetreDisplay';

export interface RowSpacingDraft {
  inRowSpacingM: number | null;
  rowSpacingM: number | null;
}

function SpacingField({ label, value, disabled, automatic = false, calculated = false, minimumFractionDigits, requiredHint, fullRow = false, onChange }: {
  label: string;
  value: number | null | undefined;
  disabled?: boolean;
  automatic?: boolean;
  /** The value follows from the other one (#2662) and carries the auto marker. */
  calculated?: boolean;
  requiredHint?: string;
  minimumFractionDigits?: number;
  fullRow?: boolean;
  onChange: (value: number | null | undefined) => void;
}) {
  const metres = useMetreDisplay('spacing');
  // Typing the shown number again restores the value the field was entered with.
  const [opened, setOpened] = useState(value);
  const format = (number: number | null | undefined) => number == null ? ''
    : metres.input(number, { minimumFractionDigits, maximumFractionDigits: 3 });
  const parse = (input: string) => {
    if (automatic && !input.trim()) return undefined;
    const number = metres.parse(input, 3, [opened]);
    return number !== null && (automatic ? number >= 0 : metres.toDisplay(number) >= 0.001) && number <= 999.999 ? number : null;
  };
  const marker = useCalculatedMarker(calculated);
  const [text, setText] = useState(() => format(value));
  const [shown, setShown] = useState(value);
  if (shown !== value) {
    setShown(value);
    if (parse(text) !== value) setText(format(value));
  }
  return <TextField size="small" fullWidth label={label} disabled={disabled} required={!automatic}
    helperText={value == null ? requiredHint : undefined}
    error={value == null && (Boolean(requiredHint) || text !== '')} value={text}
    slotProps={{ htmlInput: { inputMode: 'decimal', ...(marker.describedBy && { 'aria-describedby': marker.describedBy }) },
      input: { endAdornment: marker.endAdornment }, inputLabel: { title: label } }}
    sx={{ minWidth: 0, ...(fullRow && { gridColumn: '1 / -1' }) }}
    onFocus={() => setOpened(value)}
    onChange={event => {
      setText(event.target.value);
      onChange(parse(event.target.value));
    }} />;
}

export function GraphicalRowSpacingFields({ values, disabled, onChange, onBlur, margin, plantSpacingLabel, compact, singleRow, requiredHint, rowSpacingCalculated }: {
  values: RowSpacingDraft;
  disabled?: boolean;
  onChange: (field: keyof RowSpacingDraft, value: number | null) => void;
  onBlur?: () => void;
  plantSpacingLabel?: string;
  compact?: boolean;
  singleRow?: boolean;
  requiredHint?: string;
  /** The row spacing is spread from a fixed row count (#2662). */
  rowSpacingCalculated?: boolean;
  margin?: { value: number | null | undefined; onChange: (value: number | null | undefined) => void };
}) {
  const { t } = useTranslation(['plantingPlans', 'fields']);
  const { unit } = useMetreDisplay('spacing');
  const label = (name: 'rows.inRowSpacing' | 'rows.rowSpacing') => t('fields:graphical.cropLayout.spacingLabel', { name: t(name), unit });
  const minimumFractionDigits = plantSpacingLabel ? 2 : undefined;
  const inRowLabel = plantSpacingLabel ?? label('rows.inRowSpacing');
  const rowLabel = label('rows.rowSpacing');
  // Pair in-row and row spacing side by side when the container and localized labels fit; stack cleanly otherwise (#2485).
  const longestLabel = singleRow ? 0 : Math.max(inRowLabel.length, rowLabel.length);
  const pairMinWidth = longestLabel > 25 ? 204 : longestLabel > 20 ? 164 : 128;
  return <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1} useFlexGap sx={{
    ...(compact ? {
      width: '100%',
      display: 'grid',
      gap: 1,
      alignItems: 'start',
      gridTemplateColumns: singleRow ? 'minmax(0, 1fr)' : `repeat(auto-fit, minmax(min(100%, ${pairMinWidth}px), 1fr))`,
    } : { py: 0.75 }),
  }} onBlur={onBlur}>
    <SpacingField label={inRowLabel} value={values.inRowSpacingM} disabled={disabled}
      minimumFractionDigits={minimumFractionDigits} requiredHint={requiredHint}
      onChange={value => onChange('inRowSpacingM', value ?? null)} />
    {!singleRow && <SpacingField label={rowLabel} value={values.rowSpacingM} disabled={disabled} calculated={rowSpacingCalculated}
      minimumFractionDigits={minimumFractionDigits} requiredHint={requiredHint}
      onChange={value => onChange('rowSpacingM', value ?? null)} />}
    {margin && <SpacingField label={t('fields:graphical.cropLayout.margin', { unit })} value={margin.value} disabled={disabled}
      automatic fullRow={compact} onChange={margin.onChange} />}
  </Stack>;
}
