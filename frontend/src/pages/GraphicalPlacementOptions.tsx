import { Button, Stack } from '@mui/material';
import { LocalizedDecimalField } from '../components/inputs/LocalizedDecimalField';
import { SpacingField } from '../components/inputs/SpacingField';
import { useMetreDisplay } from '../hooks/useMetreDisplay';
import { useUnitSystem } from '../hooks/useUnitSystem';
import { useTranslation } from '../i18n';
import { positiveSpacingKey } from './graphicalMeasurementTexts';
import { GraphicalRowSpacingFields, type RowSpacingDraft } from './GraphicalRowSpacingFields';

type OptionalNumber = number | null | undefined;
interface EdgeMargins { marginWidth?: OptionalNumber; marginLength?: OptionalNumber }

const metres = { maximumFractionDigits: 3 };
const marginValue = (value: number | null): OptionalNumber => {
  if (value === null) return undefined;
  return value >= 0 && value <= 999.999 ? value : null;
};

export function GraphicalPlacementSpacing({ spacing, singleRow, disabled, onSpacingChange, onSpacingReset }: {
  spacing: RowSpacingDraft;
  singleRow: boolean;
  disabled: boolean;
  onSpacingChange: (field: keyof RowSpacingDraft, value: number | null) => void;
  onSpacingReset?: () => void;
}) {
  const { t } = useTranslation('fields');
  const system = useUnitSystem();
  const { unit } = useMetreDisplay('spacing');
  return <Stack sx={{ width: '100%', minWidth: 0 }}>
    <GraphicalRowSpacingFields compact singleRow={singleRow} requiredHint={t(positiveSpacingKey(system))}
      values={spacing} disabled={disabled} onChange={onSpacingChange}
      plantSpacingLabel={t('individualPlants.tools.plantSpacing', { unit })} />
    {onSpacingReset && <Button size="small" disabled={disabled} onClick={onSpacingReset}
      sx={{ alignSelf: 'flex-start', minHeight: 44 }}>
      {t('individualPlants.tools.resetSpacing')}
    </Button>}
  </Stack>;
}

/** A blank limit is unlimited, and a blank edge margin uses its automatic clearance. */
export function GraphicalPlacementOptions({
  disabled, limit, onLimitChange, margins, effectiveMargins, onMarginChange, onMarginsReset, errorTexts,
}: {
  disabled: boolean;
  limit: OptionalNumber;
  onLimitChange: (value: OptionalNumber) => void;
  margins: EdgeMargins;
  effectiveMargins: EdgeMargins;
  onMarginChange: (field: keyof EdgeMargins, value: OptionalNumber) => void;
  onMarginsReset: () => void;
  /** Shown under invalid entries once a save was rejected. */
  errorTexts?: { limit: string; margin: string };
}) {
  const { t } = useTranslation('fields');
  const { unit } = useMetreDisplay('spacing');
  return <Stack spacing={1.5}>
    <LocalizedDecimalField size="small" inputMode="numeric" label={t('individualPlants.tools.limit')}
      disabled={disabled} value={limit} error={limit === null}
      helperText={limit === null ? errorTexts?.limit : undefined}
      onValueChange={value => onLimitChange(value === null ? undefined
        : Number.isInteger(value) && value > 0 && value <= 2147483647 ? value : null)}
      onInvalidValue={() => onLimitChange(null)} />
    <Stack spacing={1}>
      {(['marginWidth', 'marginLength'] as const).map(field => (
        <SpacingField key={field} size="small" fullWidth disabled={disabled}
          label={t(`individualPlants.generation.${field}`, { unit })} value={effectiveMargins[field]}
          error={margins[field] === null} metricOptions={metres} metricDecimals={3}
          helperText={margins[field] === null ? errorTexts?.margin : undefined}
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
