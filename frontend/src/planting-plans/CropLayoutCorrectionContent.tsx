import { Link, Stack, Typography } from '@mui/material';
import { Link as RouterLink } from 'react-router';
import type { CropLayoutPlacementPreview } from '../api/types';
import { formatHarvestQuantity } from '../harvests/harvestDisplay';
import { useMeasurements } from '../hooks/useMeasurements';
import { useMetreDisplay } from '../hooks/useMetreDisplay';
import { useTranslation } from '../i18n';
import { formatCalendarDate } from '../utils/dateFormat';
import { formatLocalizedNumber } from '../utils/numberLocalization';
import { formatCropLossExtent } from './cropLossDisplay';

const prefix = 'fields:graphical.cropLayout';

const events = {
  propagation: 'propagation', sowing: 'sowing', transplanting: 'transplanting',
  harvest_start: 'harvestStart', harvest_end: 'harvestEnd',
} as const;

export function CropLayoutCorrectionContent({ preview, planId }: {
  preview: CropLayoutPlacementPreview;
  planId: number;
}) {
  const { t } = useTranslation(['fields', 'plantingPlans', 'harvests']);
  const { t: tHarvests } = useTranslation('harvests');
  const { t: tPlans } = useTranslation('plantingPlans');
  const measurements = useMeasurements();
  const { locale } = measurements;
  const spacings = useMetreDisplay('spacing');
  const digits = { maximumFractionDigits: 3 };
  const count = (value: number) => formatLocalizedNumber(value, locale, digits);
  const metres = (value: number) => measurements.number(value, 'length', digits);
  const area = (value: number) => measurements.number(value, 'area', digits);
  const before = preview.before_details ?? preview.before;
  const after = preview.after_details ?? preview.after;
  const change = (a: number | string | null, b: number | string | null, format: (value: number) => string) => (
    [a, b].map(value => value === null ? '—' : format(Number(value))).join(' → '));
  const spacing = preview.before_details && preview.after_details
    ? [
      ['rows.inRowSpacing', preview.before_details.in_row_spacing_m, preview.after_details.in_row_spacing_m],
      ['rows.rowSpacing', preview.before_details.row_spacing_m, preview.after_details.row_spacing_m],
    ] as const : [];
  const work = preview.recorded_work;
  const beforeRowLength = preview.before_details?.row_length_m ?? null;
  const afterRowLength = preview.after_details?.row_length_m ?? null;
  const remaining = work ? [work.events, work.harvests, work.losses]
    .reduce((sum, item) => sum + item.count - item.items.length, 0) : 0;
  const date = (value: string) => formatCalendarDate(value);
  return <Stack spacing={1}>
    {before.area_sqm !== after.area_sqm && <Typography>
      {t(`${prefix}.allocationArea`, { value: change(before.area_sqm, after.area_sqm, area),
        unit: measurements.unit('area') })}
    </Typography>}
    {before.row_count !== after.row_count && <Typography>{t(`${prefix}.corrections.rowCount`, {
      value: change(before.row_count, after.row_count, count),
    })}</Typography>}
    {before.row_metres !== after.row_metres && <Typography>{t(`${prefix}.corrections.${measurements.system === 'metric' ? 'rowMetres' : 'rowFeet'}`, {
      value: change(before.row_metres, after.row_metres, metres), unit: measurements.unit('length'),
    })}</Typography>}
    {beforeRowLength !== afterRowLength && <Typography>{t(`${prefix}.corrections.rowLength`, {
      value: change(beforeRowLength, afterRowLength, metres), unit: measurements.unit('length'),
    })}</Typography>}
    {before.plants !== after.plants && <Typography>
      {t(`${prefix}.allocationPlants`, { value: change(before.plants, after.plants, count) })}
    </Typography>}
    {spacing.map(([key, old, updated]) => old !== updated && <Typography key={key}>
      {t(`${prefix}.corrections.spacing`, { name: t(`plantingPlans:${key}`), 
        value: change(old, updated, value => spacings.number(value, digits)), unit: spacings.unit })}
    </Typography>)}
    {work && <>
      <Typography variant="body2">{t(`${prefix}.corrections.outcome`)}</Typography>
      <Stack component="ul" spacing={0.5} sx={{ mt: 0, pl: 2.5 }}>
        {work.events.items.map(event => <Typography component="li" key={`${event.kind}-${event.date}-${event.year}`} variant="body2">
          {t(`${prefix}.corrections.fact`, {
            name: [
              t(`plantingPlans:actualDates.actualLabels.${events[event.kind]}`),
              event.year && t('plantingPlans:actualDates.harvestOccurrence', { year: event.year }),
            ].filter(Boolean).join(' · '),
            date: date(event.date),
          })}
        </Typography>)}
        {work.harvests.items.map(harvest => <Typography component="li" key={`harvest-${harvest.id}`} variant="body2">
          {t(`${prefix}.corrections.harvest`, {
            date: date(harvest.date), quantity: formatHarvestQuantity(harvest.quantity, harvest.unit, locale, tHarvests, measurements),
          })}
        </Typography>)}
        {work.losses.items.map(loss => <Typography component="li" key={`loss-${loss.id}`} variant="body2">
          {t(`${prefix}.corrections.fact`, {
            date: date(loss.date), name: [
              t(`plantingPlans:cropLosses.types.${loss.loss_type}`),
              formatCropLossExtent({
                extent_unit: loss.extent_unit, extent_value: loss.extent_value === null ? null : String(loss.extent_value),
              }, locale, tPlans, measurements),
            ].filter(Boolean).join(' · '),
          })}
        </Typography>)}
      </Stack>
      {remaining > 0 && <Typography variant="body2">
        {t(`${prefix}.corrections.more`, { count: remaining })}{' '}
        <Link component={RouterLink} to={`/app/planting-plans/${planId}`}>{t(`${prefix}.corrections.openPlan`)}</Link>
      </Typography>}
    </>}
  </Stack>;
}
