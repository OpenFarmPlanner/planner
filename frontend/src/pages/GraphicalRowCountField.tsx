import { useTranslation } from '../i18n';
import { LocalizedDecimalField } from '../components/inputs/LocalizedDecimalField';
import { useCalculatedMarker } from './useCalculatedMarker';

/** The number of rows of a pattern (#2662): fixed when entered, otherwise calculated and marked "auto". */
export function GraphicalRowCountField({ value, calculated, error, errorText, disabled, onChange }: {
  value: number | null | undefined;
  calculated: boolean;
  error: boolean;
  errorText?: string;
  disabled: boolean;
  /** A valid count, null for an emptied field, 'invalid' for any other entry. */
  onChange: (count: number | null | 'invalid') => void;
}) {
  const { t } = useTranslation('plantingPlans');
  const marker = useCalculatedMarker(calculated);
  return <LocalizedDecimalField size="small" fullWidth inputMode="numeric" sx={{ minWidth: 0 }}
    label={t('rows.fields.rowCount')} disabled={disabled} value={value} error={error}
    helperText={error ? errorText : undefined}
    slotProps={{ htmlInput: marker.describedBy ? { 'aria-describedby': marker.describedBy } : undefined,
      input: { endAdornment: marker.endAdornment } }}
    onValueChange={onChange} onInvalidValue={() => onChange('invalid')} />;
}
