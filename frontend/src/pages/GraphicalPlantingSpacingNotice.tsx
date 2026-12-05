import { Alert, Box, Stack, Typography } from '@mui/material';
import { Disclosure } from '../components/Disclosure';
import { useTranslation } from '../i18n';
import { formatLocalizedNumber, getActiveFormattingLocale } from '../utils/numberLocalization';
import { spacingComparisonPrecision, type SpacingComparison } from './plantingSpacingDiagnostics';

export function GraphicalPlantingSpacingNotice({ comparisons }: { comparisons: readonly SpacingComparison[] }) {
  const { t } = useTranslation('fields');
  if (!comparisons.length) return null;
  const overlap = comparisons.some(comparison => comparison.overlap);
  const shortfall = comparisons.some(comparison => comparison.shortfall);
  const tr = (key: string) => t(`individualPlants.diagnostics.${key}`);
  const locale = getActiveFormattingLocale();
  return <Alert severity="warning" role="status" data-testid="planting-spacing-notice"
    sx={{ py: 0, '& .MuiAlert-message': { minWidth: 0, py: 0.5 } }}>
    {tr(overlap ? shortfall ? 'both' : 'overlap' : 'shortfall')}
    <Disclosure label={tr('details')} buttonProps={{ color: 'inherit', sx: { minHeight: 44, px: 0, textAlign: 'start' } }}>
      <Stack spacing={1}>
        {comparisons.map((comparison, index) => {
          const digits = spacingComparisonPrecision(comparison, locale);
          const betweenRows = comparison.axis === 'betweenRows';
          const distances = [
            ['actual', comparison.actual],
            [betweenRows || comparison.rowRecommendation ? 'recommendedRows' : 'recommended', comparison.recommended],
            [betweenRows ? 'chosenRows' : 'chosen', comparison.chosen], ['overlapFree', comparison.overlapFree],
          ] as const;
          const label = comparison.axis ? tr(comparison.axis) : comparison.pair?.join(' · ');
          return <Box key={comparison.axis ?? index}>
            {label && <Typography variant="body2" sx={{ fontWeight: 600 }}>{label}</Typography>}
            <Box component="dl" sx={{ m: 0 }}>
              {distances.map(([label, value]) => value == null ? null : <Box key={label}
                sx={{ display: 'flex', flexWrap: 'wrap', columnGap: 0.75 }}>
                <Typography component="dt" variant="caption">{tr(label)}</Typography>
                <Typography component="dd" variant="caption" sx={{ m: 0, whiteSpace: 'nowrap' }}>
                  {t('individualPlants.diagnostics.metres', {
                    distance: formatLocalizedNumber(value, locale, { maximumFractionDigits: digits }),
                  })}
                </Typography>
              </Box>)}
            </Box>
          </Box>;
        })}
      </Stack>
    </Disclosure>
  </Alert>;
}
