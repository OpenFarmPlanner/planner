import { Box, Typography, type SxProps, type Theme } from '@mui/material';
import type { TFunction } from 'i18next';
import type { ReactNode } from 'react';
import { formatCropDetailRange } from './cropDetailFormatters';
import { formatGerminationValue, type GerminationDetailField, type getGerminationDetailRows } from './germination';
import type { ValueSource } from './CropSeedDetails';
import { ValueWithLibraryPin } from './LibraryPinIndicator';
import { varietySpecificValueHighlightSx } from './varietyValueAccent';
import { useMeasurements } from '../hooks/useMeasurements';

export function CropGerminationDetails({ rows, source, pin, valueEndAdornment, gridSx, t, locale }: {
  rows: ReturnType<typeof getGerminationDetailRows>;
  source: (field: GerminationDetailField) => ValueSource | null;
  pin?: (field: GerminationDetailField) => ReactNode;
  valueEndAdornment?: (field: GerminationDetailField, label: string) => ReactNode;
  gridSx?: SxProps<Theme>;
  t: TFunction<'crops'>;
  locale: string;
}) {
  const measurements = useMeasurements();
  return (
    <Box component="section" aria-label={t('germination.title')}>
      <Typography variant="h6" gutterBottom>{t('germination.title')}</Typography>
      <Box sx={gridSx ?? { display: 'grid', gridTemplateColumns: { xs: '1fr', sm: 'repeat(3, minmax(0, 1fr))' }, gap: 2 }}>
        {rows.map(({ row, lower, upper }) => {
          const ownValue = source(row.field) === 'ownValue' || (row.upper && source(row.upper) === 'ownValue');
          const lowerPin = pin?.(row.field);
          const upperPin = row.upper ? pin?.(row.upper) : null;
          const labelText = t(row.label);
          const endAdornment = valueEndAdornment?.(row.field, labelText);
          return (
            <Box key={row.field} sx={{ minWidth: 0 }}>
              <Typography variant="body2" color="text.secondary">{labelText}</Typography>
              <ValueWithLibraryPin pin={lowerPin ?? endAdornment} secondPin={lowerPin ? (upperPin ?? endAdornment) : upperPin}>
                <Typography sx={[ownValue ? varietySpecificValueHighlightSx : {}, { whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }]}>
                  {row.unit ? formatCropDetailRange(lower, upper, row.unit, t, measurements)
                    : formatGerminationValue(row.field, lower, t, locale)}
                </Typography>
              </ValueWithLibraryPin>
            </Box>
          );
        })}
      </Box>
    </Box>
  );
}
