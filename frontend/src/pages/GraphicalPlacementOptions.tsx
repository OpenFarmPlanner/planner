import { Button, Stack } from '@mui/material';
import { LocalizedDecimalField } from '../components/inputs/LocalizedDecimalField';
import { useTranslation } from '../i18n';
import { GraphicalRowSpacingFields, type RowSpacingDraft } from './GraphicalRowSpacingFields';

type OptionalNumber = number | null | undefined;
interface EdgeMargins { marginWidth?: OptionalNumber; marginLength?: OptionalNumber }

const metres = { maximumFractionDigits: 3 };
const marginValue = (value: number | null): OptionalNumber => {
  if (value === null) return undefined;
  return value >= 0 && value <= 999.999
    && Math.abs(value * 1000 - Math.round(value * 1000)) < 1e-8 ? value : null;
};

/** A blank limit is unlimited, and a blank edge margin uses its automatic clearance. */
export function GraphicalPlacementOptions({
  spacing, disabled, onSpacingChange, onSpacingReset, limit, onLimitChange,
  margins, effectiveMargins, onMarginChange, onMarginsReset,
}: {
  spacing: RowSpacingDraft;
  disabled: boolean;
  onSpacingChange: (field: keyof RowSpacingDraft, value: number | null) => void;
  onSpacingReset?: () => void;
  limit: OptionalNumber;
  onLimitChange: (value: OptionalNumber) => void;
  margins: EdgeMargins;
  effectiveMargins: EdgeMargins;
  onMarginChange: (field: keyof EdgeMargins, value: OptionalNumber) => void;
  onMarginsReset: () => void;
}) {
  const { t } = useTranslation('fields');
  return <Stack spacing={1.5}>
    <GraphicalRowSpacingFields values={spacing} disabled={disabled} onChange={onSpacingChange}
      plantSpacingLabel={t('individualPlants.tools.plantSpacing')} />
    {onSpacingReset && <Button size="small" disabled={disabled} onClick={onSpacingReset}
      sx={{ alignSelf: 'flex-start', minHeight: 44 }}>
      {t('individualPlants.tools.resetSpacing')}
    </Button>}
    <LocalizedDecimalField size="small" inputMode="numeric" label={t('individualPlants.tools.limit')}
      disabled={disabled} value={limit} error={limit === null}
      onValueChange={value => onLimitChange(value === null ? undefined
        : Number.isInteger(value) && value > 0 && value <= 2147483647 ? value : null)}
      onInvalidValue={() => onLimitChange(null)} />
    <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1}>
      {(['marginWidth', 'marginLength'] as const).map(field => (
        <LocalizedDecimalField key={field} size="small" fullWidth disabled={disabled}
          label={t(`individualPlants.generation.${field}`)} value={effectiveMargins[field]}
          error={margins[field] === null} formatOptions={metres}
          onValueChange={value => onMarginChange(field, marginValue(value))}
          onInvalidValue={() => onMarginChange(field, null)} />
      ))}
    </Stack>
    {(margins.marginWidth !== undefined || margins.marginLength !== undefined) &&
      <Button size="small" disabled={disabled} onClick={onMarginsReset} sx={{ alignSelf: 'flex-start', minHeight: 44 }}>
        {t('individualPlants.tools.resetMargins')}
      </Button>}
  </Stack>;
}
