import {
  Box,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableRow,
  Typography,
} from '@mui/material';
import type { ReactNode } from 'react';
import type { CultivationType, SeedRateUnit } from '../api/types';
import {
  formatNumber,
  formatSeedRateNumber,
  formatSeedUnitLabel,
  formatThousandKernelWeight,
} from './cropDetailFormatters';
import { varietySpecificValueHighlightSx } from './varietyValueAccent';
import { ValueWithLibraryPin } from './LibraryPinIndicator';
import { useMeasurements } from '../hooks/useMeasurements';

export interface CropSeedRateRow {
  method: CultivationType;
  value: number;
  unit: SeedRateUnit | string;
  /** Omitted where the safety margin is not part of the data set (public library). */
  safety?: number | null;
  valueSource?: ValueSource | null;
  safetySource?: ValueSource | null;
}

export type ValueSource = 'fromCrop' | 'ownValue';

interface CropSeedDetailsProps {
  activeCultivationTypes: CultivationType[];
  seedRateRows: CropSeedRateRow[];
  /**
   * The seed safety margin is a farm-specific planning decision, so views on
   * data that is not farm-specific (the public crop library) hide it entirely
   * instead of rendering an empty value.
   */
  showSeedSafetyMargin?: boolean;
  sowingSafetyPercent?: number | null;
  sowingSafetySource?: ValueSource | null;
  seedingRequirement?: number | null;
  seedingRequirementSource?: ValueSource | null;
  seedingRequirementType?: 'per_sqm' | 'per_plant' | '';
  seedingRequirementTypeSource?: ValueSource | null;
  thousandKernelWeightG?: number | null;
  thousandKernelWeightSource?: ValueSource | null;
  thousandKernelWeightPin?: ReactNode;
  seedRateEndAdornment?: ReactNode;
  seedingRequirementEndAdornment?: ReactNode;
  thousandKernelWeightEndAdornment?: ReactNode;
  locale: string;
  t: (key: string, options?: Record<string, unknown>) => string;
}

const seedDetailGridSx = {
  display: 'grid',
  gridTemplateColumns: {
    xs: '1fr',
    sm: 'repeat(2, minmax(180px, 1fr))',
    lg: 'repeat(3, minmax(180px, 1fr))',
  },
  gap: 2,
  justifyContent: 'start',
} as const;

// Four columns have to fit a phone in every language (#3299).
const seedRateTableSx = {
  '& .MuiTableCell-root': { px: { xs: 0.5, sm: 2 } },
} as const;

// The one long heading may break inside a word, which shrinks its column.
const safetyHeadingSx = {
  overflowWrap: { xs: 'anywhere', sm: 'normal' },
  hyphens: { xs: 'auto', sm: 'manual' },
} as const;

function getOwnValueSx(source?: ValueSource | null) {
  return source === 'ownValue' ? varietySpecificValueHighlightSx : undefined;
}

function ValueWithSource({
  children,
  source,
  pin,
  endAdornment,
}: {
  children: ReactNode;
  source?: ValueSource | null;
  pin?: ReactNode;
  endAdornment?: ReactNode;
}) {
  return (
    <ValueWithLibraryPin pin={pin} secondPin={endAdornment}>
      <Typography variant="body1" sx={getOwnValueSx(source)}>
        {children}
      </Typography>
    </ValueWithLibraryPin>
  );
}

/** The seed values of a crop detail read view; only filled-in values are shown. */
export function CropSeedDetails({
  activeCultivationTypes,
  seedRateRows,
  showSeedSafetyMargin = true,
  sowingSafetyPercent,
  sowingSafetySource = null,
  seedingRequirement,
  seedingRequirementSource = null,
  seedingRequirementType,
  seedingRequirementTypeSource = null,
  thousandKernelWeightG,
  thousandKernelWeightSource = null,
  thousandKernelWeightPin,
  seedRateEndAdornment,
  seedingRequirementEndAdornment,
  thousandKernelWeightEndAdornment,
  locale,
  t,
}: CropSeedDetailsProps) {
  const measurements = useMeasurements();
  const hasThousandKernelWeight = thousandKernelWeightG !== null && thousandKernelWeightG !== undefined;
  const hasSeedingRequirement = seedingRequirement !== undefined && seedingRequirement !== null;
  const hasGeneralSafety = sowingSafetyPercent !== undefined && sowingSafetyPercent !== null;
  const singleSafety = seedRateRows[0]?.safety;
  const hasSingleSafety = singleSafety !== null && singleSafety !== undefined;
  const hasSingleSeedRate = seedRateRows.length > 0 && activeCultivationTypes.length <= 1;
  const hasMethodSeedRates = seedRateRows.length > 0 && activeCultivationTypes.length > 1;

  return (
    <Box sx={seedDetailGridSx}>
      {hasSingleSeedRate && (
        <Box>
          <Typography variant="body2" color="text.secondary">
            {t('form.seedAmountLabel')}
          </Typography>
          <ValueWithSource source={seedRateRows[0].valueSource} endAdornment={seedRateEndAdornment}>
            {formatSeedRateNumber(seedRateRows[0].value, seedRateRows[0].unit, t, measurements)}{' '}
            {formatSeedUnitLabel(seedRateRows[0].unit, t, measurements)}
          </ValueWithSource>
        </Box>
      )}
      {hasSingleSeedRate && showSeedSafetyMargin && hasSingleSafety && (
        <Box>
          <Typography
            variant="body2"
            color="text.secondary"
            sx={{ mt: 1 }}
          >
            {t('detail.fields.seedSafetyMargin')}
          </Typography>
          <ValueWithSource source={seedRateRows[0].safetySource}>
            {`${formatNumber(singleSafety, t, locale)} ${t('detail.units.percent')}`}
          </ValueWithSource>
        </Box>
      )}
      {hasMethodSeedRates && (
        <Box sx={{ gridColumn: '1 / -1' }}>
          {seedRateEndAdornment ? (
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5, flexWrap: 'wrap' }}>
              <Typography variant="body2" color="text.secondary">{t('detail.fields.seedRateByCultivation')}</Typography>
              {seedRateEndAdornment}
            </Box>
          ) : (
            <Typography variant="body2" color="text.secondary">{t('detail.fields.seedRateByCultivation')}</Typography>
          )}
          <Table size="small" sx={seedRateTableSx}>
            <TableHead>
              <TableRow>
                <TableCell>{t('detail.fields.method')}</TableCell>
                <TableCell>{t('form.seedAmountLabel')}</TableCell>
                <TableCell>{t('form.seedUnitLabel')}</TableCell>
                {showSeedSafetyMargin && (
                  <TableCell sx={safetyHeadingSx}>{t('detail.fields.seedSafetyMarginPercent')}</TableCell>
                )}
              </TableRow>
            </TableHead>
            <TableBody>
              {seedRateRows.map((row) => (
                <TableRow key={`${row.method}-${row.unit}-${row.value}`}>
                  <TableCell>{row.method === 'pre_cultivation' ? t('form.cultivationTypePreCultivation') : t('form.cultivationTypeDirectSowing')}</TableCell>
                  <TableCell>
                    <Box component="span" sx={getOwnValueSx(row.valueSource)}>
                      {formatSeedRateNumber(row.value, row.unit, t, measurements)}
                    </Box>
                  </TableCell>
                  <TableCell>
                    {formatSeedUnitLabel(row.unit, t, measurements)}
                  </TableCell>
                  {showSeedSafetyMargin && (
                    <TableCell>
                      <Box component="span" sx={getOwnValueSx(row.safetySource)}>
                        {row.safety !== null && row.safety !== undefined
                          ? `${formatNumber(row.safety, t, locale)} ${t('detail.units.percent')}`
                          : '-'}
                      </Box>
                    </TableCell>
                  )}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Box>
      )}
      {seedRateRows.length === 0 && showSeedSafetyMargin && hasGeneralSafety && (
        <Box>
          <Typography variant="body2" color="text.secondary">
            {t('detail.fields.seedSafetyMargin')}
          </Typography>
          <ValueWithSource source={sowingSafetySource}>
            {`${formatNumber(sowingSafetyPercent, t, locale)} ${t('detail.units.percent')}`}
          </ValueWithSource>
        </Box>
      )}
      {hasSeedingRequirement && (
        <Box>
          <Typography
            variant="body2"
            color="text.secondary"
          >
            {t('detail.fields.seedingRequirement')}
          </Typography>
          <ValueWithSource
            source={seedingRequirementSource ?? seedingRequirementTypeSource}
            endAdornment={seedingRequirementEndAdornment}
          >
            {formatSeedRateNumber(seedingRequirement, seedingRequirementType, t, measurements)}
            {seedingRequirementType === 'per_sqm'
              ? ` ${t('detail.seedingRequirementTypes.perSqm', { area: measurements.unit('area') })}`
              : seedingRequirementType === 'per_plant'
                ? ` ${t('detail.seedingRequirementTypes.perPlant')}`
                : ''}
          </ValueWithSource>
        </Box>
      )}
      {hasThousandKernelWeight && (
        <Box>
          <Typography variant="body2" color="text.secondary">
            {t('form.thousandKernelWeightLabel')}
          </Typography>
          <ValueWithSource
            source={thousandKernelWeightSource}
            pin={thousandKernelWeightPin}
            endAdornment={thousandKernelWeightEndAdornment}
          >
            {formatThousandKernelWeight(thousandKernelWeightG, t, locale)}
          </ValueWithSource>
        </Box>
      )}
    </Box>
  );
}
