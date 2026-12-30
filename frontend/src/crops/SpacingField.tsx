import { TextField, type TextFieldProps } from '@mui/material';

import { MeasurementField } from '../components/inputs/MeasurementField';
import { useMeasurements } from '../hooks/useMeasurements';

type SpacingFieldProps = Omit<TextFieldProps, 'type' | 'value' | 'onChange' | 'defaultValue' | 'inputMode'> & {
  /** Centimetres; shown and entered in the units of the project. */
  value: number | null | undefined;
  onValueChange: (value: number | null) => void;
};

/** A plant or row spacing: whole centimetres, or inches with their fractions. */
export function SpacingField({ value, onValueChange, slotProps, ...fieldProps }: SpacingFieldProps) {
  const { system } = useMeasurements();
  if (system !== 'metric') {
    return (
      <MeasurementField {...fieldProps} slotProps={slotProps} kind="smallLength" value={value} onValueChange={onValueChange} />
    );
  }
  return (
    <TextField
      {...fieldProps}
      type="number"
      value={value ?? ''}
      onChange={(event) => onValueChange(event.target.value === '' ? null : Number(event.target.value))}
      slotProps={{ ...slotProps, htmlInput: { min: 0, step: 1, inputMode: 'numeric' } }}
    />
  );
}
