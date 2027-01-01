import { Box, Button, Stack, Typography } from '@mui/material';
import type { GeometryPlanShortening, GeometryPlanValueChange, GeometryShortenedPlan } from '../../../api/types';
import { useMeasurements } from '../../../hooks/useMeasurements';
import { useTranslation } from '../../../i18n';
import { formatCalendarDate } from '../../../utils/dateFormat';
import { formatLocalizedNumber } from '../../../utils/numberLocalization';
import { AffectedPlanLabel } from './AffectedPlanList';

const VISIBLE_PLANS = 5;

/** Offers to save a shorter bed or parcel with the listed plans; the server calculated every value (#3357, #3358). */
export function PlanShorteningOffer({ offer, withParcel = false, disabled, onAccept }: {
  offer: GeometryPlanShortening;
  withParcel?: boolean;
  disabled: boolean;
  onAccept: () => void;
}) {
  const { t } = useTranslation('hierarchy');
  const measurements = useMeasurements();
  const { locale } = measurements;
  const count = offer.plans.length;
  const visible = offer.plans.slice(0, VISIBLE_PLANS);
  const hidden = offer.plans.slice(VISIBLE_PLANS);

  const nameOf = (plan: GeometryShortenedPlan): string => (
    plan.start && offer.plans.some(other => other.id !== plan.id && other.label === plan.label)
      ? `${plan.label} · ${formatCalendarDate(plan.start)}` : plan.label
  );
  const change = (value: GeometryPlanValueChange, format: (part: number) => string) => value && t(
    'geometryChange.shortenPlans.change', { from: format(value.old), to: format(value.new) },
  );
  const changes = (plan: GeometryShortenedPlan): string => {
    const area = change(plan.area_sqm, value => measurements.number(value, 'area', { maximumFractionDigits: 2 }));
    const rowLength = change(plan.row_length_m, value => (
      measurements.number(value, 'length', { maximumFractionDigits: 3 })
    ));
    const rowCount = change(plan.row_count, value => formatLocalizedNumber(value, locale));
    const plantCount = change(plan.plant_count, value => formatLocalizedNumber(value, locale));
    return [
      area && t('geometryChange.shortenPlans.area', { change: area, unit: measurements.unit('area') }),
      rowLength && t('geometryChange.shortenPlans.rowLength', {
        change: rowLength, unit: measurements.unit('length'),
      }),
      rowCount && t('geometryChange.shortenPlans.rowCount', { change: rowCount }),
      plantCount && t('geometryChange.shortenPlans.plantCount', { change: plantCount }),
    ].filter(Boolean).join(' · ');
  };
  const renderPlan = (plan: GeometryShortenedPlan) => (
    <Typography component="li" variant="body2" key={plan.id} sx={{ overflowWrap: 'anywhere' }}>
      <AffectedPlanLabel plan={plan} label={nameOf(plan)} linked />{`: ${changes(plan)}`}
    </Typography>
  );

  return (
    <Stack spacing={1} sx={{ p: 1.5, borderRadius: 1, border: 1, borderColor: 'divider' }}>
      <Typography variant="body2">{t(withParcel ? 'geometryChange.shortenPlans.parcelHint' : 'geometryChange.shortenPlans.hint', { count })}</Typography>
      <Box component="ul" sx={{ m: 0, pl: 2.5 }}>
        {visible.map(renderPlan)}
        {hidden.length > 0 && <Typography component="li" variant="body2">
          <details>
            <summary>{t('removal.more', {
              count: hidden.length, formatted: formatLocalizedNumber(hidden.length, locale),
            })}</summary>
            <Box component="ul" sx={{ m: 0, pl: 2.5 }}>{hidden.map(renderPlan)}</Box>
          </details>
        </Typography>}
      </Box>
      <Button variant="outlined" size="small" sx={{ alignSelf: 'flex-start' }} disabled={disabled} onClick={onAccept}>
        {withParcel ? t('geometryChange.shortenPlans.parcelAction') : t('geometryChange.shortenPlans.action', { count })}
      </Button>
    </Stack>
  );
}
