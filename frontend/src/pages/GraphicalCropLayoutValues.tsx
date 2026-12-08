import { Stack, Typography } from '@mui/material';
import { useTranslation } from '../i18n';
import { formatLocalizedNumber, getActiveFormattingLocale } from '../utils/numberLocalization';
import type { CropLayoutPlantingValues } from './cropLayoutPlantingValues';

const LINES = [
  { key: 'areaSqm', label: 'graphical.cropLayout.allocationArea', digits: 2 },
  { key: 'rowCount', label: 'graphical.cropLayout.corrections.rowCount', digits: 0 },
  { key: 'rowLengthM', label: 'graphical.cropLayout.corrections.rowLength', digits: 2 },
  { key: 'rowMetres', label: 'graphical.cropLayout.corrections.rowMetres', digits: 2 },
  { key: 'plants', label: 'graphical.cropLayout.allocationPlants', digits: 0 },
] as const;

/**
 * The planting values of the selected layout while it is edited (#2348): each changed value as
 * saved → proposed, so a resize shows its consequences before Save instead of in a dialog after it.
 */
export function GraphicalCropLayoutValues({ current, saved }: {
  current: CropLayoutPlantingValues;
  /** The plan's saved values, when the draft changes them. */
  saved: CropLayoutPlantingValues | null;
}) {
  const { t } = useTranslation('fields');
  const locale = getActiveFormattingLocale();
  const number = (value: number, digits: number) => formatLocalizedNumber(value, locale, { maximumFractionDigits: digits });
  // One row's length repeats the total of a single row.
  const singleRow = current.rowCount === 1 && (saved?.rowCount ?? 1) === 1;
  const lines = LINES.flatMap(({ key, label, digits }) => {
    const value = current[key];
    if (value === null || (key === 'rowLengthM' && singleRow)) return [];
    const before = saved?.[key] ?? null;
    const changed = before !== null && number(before, digits) !== number(value, digits);
    return [{ key, label, changed, text: changed ? `${number(before, digits)} → ${number(value, digits)}` : number(value, digits) }];
  });
  if (!lines.length) return null;
  return <Stack component="section" spacing={0.25} aria-label={t('graphical.cropLayout.values')}
    data-testid="crop-layout-values" sx={{ width: '100%', minWidth: 0 }}>
    <Typography component="h3" variant="subtitle2">{t('graphical.cropLayout.values')}</Typography>
    {lines.map(line => <Typography key={line.key} variant="body2" data-changed={line.changed || undefined}
      sx={{ overflowWrap: 'anywhere', fontWeight: line.changed ? 600 : undefined }}>
      {t(line.label, { value: line.text })}
    </Typography>)}
  </Stack>;
}
