import { useEffect, useState } from 'react';
import { TextField } from '@mui/material';
import useEventCallback from '@mui/utils/useEventCallback';
import { formatLocalizedNumberForInput, getActiveFormattingLocale, parseLocalizedNumber } from '../utils/numberLocalization';

/** Commit one precise metric edit on blur or Enter while keeping incomplete text local. */
export function GraphicalMetricField({ label, value, min = 0, max, disabled, onCommit, onValidityChange }: {
  label: string;
  value: number;
  min?: number;
  max: number;
  disabled?: boolean;
  onCommit: (value: number) => void;
  onValidityChange: (valid: boolean) => void;
}) {
  const locale = getActiveFormattingLocale();
  const format = (number: number) => formatLocalizedNumberForInput(number, locale, { maximumFractionDigits: 2 });
  const [text, setText] = useState(() => format(value));
  const [shown, setShown] = useState(value);
  const reportValidity = useEventCallback(onValidityChange);
  useEffect(() => { reportValidity(true); }, [reportValidity, value]);
  if (shown !== value) {
    setShown(value);
    setText(format(value));
  }
  const parse = (input: string) => {
    if (/[.,]$/.test(input.trim())) return null;
    const number = parseLocalizedNumber(input, locale);
    return number !== null && number >= min && number <= max + 1e-8
      && Math.abs(number * 100 - Math.round(number * 100)) < 1e-8 ? number : null;
  };
  const valid = parse(text) !== null;
  return <TextField fullWidth size="small" label={label} value={text} error={!valid}
    disabled={disabled} slotProps={{ htmlInput: { inputMode: 'decimal' } }}
    onChange={event => {
      setText(event.target.value);
      onValidityChange(parse(event.target.value) !== null);
    }}
    onBlur={() => {
      const metric = parse(text);
      if (metric === null) return;
      setText(format(metric));
      if (metric !== value) onCommit(metric);
    }}
    onKeyDown={event => {
      if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.target instanceof HTMLInputElement) event.target.blur();
    }} />;
}
