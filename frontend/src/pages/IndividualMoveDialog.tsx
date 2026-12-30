import { Button, Dialog, DialogActions, DialogContent, DialogTitle, Link, Stack, Typography } from '@mui/material';
import { Link as RouterLink } from 'react-router';
import type { IndividualMoveAssessment, IndividualMoveFact } from '../api/types';
import { formatHarvestQuantity } from '../harvests/harvestDisplay';
import { useMeasurements } from '../hooks/useMeasurements';
import { useTranslation } from '../i18n';
import { formatCropLossExtent } from '../planting-plans/cropLossDisplay';
import { plantingPlanDetailPath } from '../planting-plans/plantingPlanDetailRoutes';
import { formatCalendarDate } from '../utils/dateFormat';
import { getActiveFormattingLocale } from '../utils/numberLocalization';
import { getGraphicalPortalContainer } from './useGraphicalStageSize';

const prefix = 'fields:individualPlants.reassignment';

/** Names the records that stopped a saved-plant move; nothing was changed (#2126). */
export function IndividualMoveDialog({ assessment, onClose }: {
  assessment: IndividualMoveAssessment; onClose: () => void;
}) {
  const { t } = useTranslation(['fields', 'common', 'plantingPlans', 'harvests']);
  const { t: harvests } = useTranslation('harvests');
  const { t: plans } = useTranslation('plantingPlans');
  const measurements = useMeasurements();
  const locale = getActiveFormattingLocale();
  const { records } = assessment;
  const describe = (row: IndividualMoveFact) => {
    const date = row.date && formatCalendarDate(row.date);
    if (row.kind === 'harvest') return [t('fields:graphical.cropLayout.corrections.harvest', {
      date, quantity: formatHarvestQuantity(row.quantity, row.unit, locale, harvests, measurements),
    }), row.area_sqm !== null && `${harvests('harvestedArea', { unit: measurements.unit('area') })} · ${measurements.number(Number(row.area_sqm), 'area')}`]
      .filter(Boolean).join(' · ');
    return [plans(`cropLosses.types.${row.loss_type}`), plans(`cropLosses.causes.${row.cause}`), date, formatCropLossExtent({
      extent_unit: row.unit, extent_value: row.quantity === null ? null : String(row.quantity),
    }, locale, plans, measurements)].filter(Boolean).join(' · ');
  };
  return <Dialog open aria-labelledby="individual-move-title" onClose={onClose} container={getGraphicalPortalContainer()}>
    <DialogTitle id="individual-move-title">{t(`${prefix}.title`)}</DialogTitle>
    <DialogContent dividers>
      <Stack spacing={1.5} sx={{ overflowWrap: 'anywhere' }}>
        <Typography>{t(`${prefix}.summary`, { crop: assessment.crop, moved: assessment.moved,
          total: assessment.total, source: assessment.source, target: assessment.destinations.join(', ') })}</Typography>
        {Array.from(new Set(records.map(row => row.action))).map(action => <Stack key={action} spacing={0.5}>
          <Typography variant="body2" sx={{ fontWeight: 'bold' }}>{t(`${prefix}.${action}`)}</Typography>
          {records.filter(row => row.action === action).map(row => (
            <Typography key={row.key} variant="body2">{describe(row)}</Typography>
          ))}
        </Stack>)}
        <Link component={RouterLink} to={plantingPlanDetailPath(assessment.plan)}>
          {t('fields:graphical.cropLayout.corrections.openPlan')}</Link>
      </Stack>
    </DialogContent>
    <DialogActions>
      <Button onClick={onClose} autoFocus>{t('common:actions.close')}</Button>
    </DialogActions>
  </Dialog>;
}
