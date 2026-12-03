import { useState } from 'react';
import { Alert, Button, Checkbox, Dialog, DialogActions, DialogContent, DialogTitle, FormControlLabel, Link, Stack, Typography } from '@mui/material';
import { Link as RouterLink } from 'react-router';
import type { IndividualMoveAssessment, IndividualMoveFact, IndividualMoveResolution } from '../api/types';
import { taskDependencyPath } from '../components/tasks/taskDependencyRoutes';
import { formatHarvestQuantity } from '../harvests/harvestDisplay';
import { useTranslation } from '../i18n';
import { formatCropLossExtent } from '../planting-plans/cropLossDisplay';
import { plantingPlanDetailPath } from '../planting-plans/plantingPlanDetailRoutes';
import { formatSeasonDate } from '../seasons/formatSeasonDate';
import { formatLocalizedNumber, getActiveFormattingLocale } from '../utils/numberLocalization';
import { getGraphicalPortalContainer } from './useGraphicalStageSize';

const prefix = 'fields:individualPlants.reassignment';
const events = { propagation: 'propagation', sowing: 'sowing', transplanting: 'transplanting',
  harvest_start: 'harvestStart', harvest_end: 'harvestEnd' } as const;

export function IndividualMoveDialog({ assessment, refreshed, onConfirm, onCancel }: {
  assessment: IndividualMoveAssessment; refreshed: boolean;
  onConfirm: (resolution: IndividualMoveResolution) => void; onCancel: () => void;
}) {
  const { t } = useTranslation(['fields', 'common', 'plantingPlans', 'harvests', 'dashboard']);
  const { t: harvests } = useTranslation('harvests');
  const { t: plans } = useTranslation('plantingPlans');
  const locale = getActiveFormattingLocale();
  const [checked, setChecked] = useState<readonly string[]>([]);
  const { records, token } = assessment;
  const group = (row: IndividualMoveFact) => !token && (row.action === 'original' || row.action === 'correction')
    ? 'follows' : row.action;
  const decisions = records.filter(row => row.action === 'original' || row.action === 'correction');
  const describe = (row: IndividualMoveFact) => {
    const date = row.date && formatSeasonDate(row.date, locale);
    switch (row.kind) {
      case 'event': return [plans(`actualDates.actualLabels.${events[row.event]}`), date,
        row.year && plans('actualDates.harvestOccurrence', { year: row.year })].filter(Boolean).join(' · ');
      case 'harvest': return [t('fields:graphical.cropLayout.corrections.harvest', {
        date, quantity: formatHarvestQuantity(row.quantity, row.unit, locale, harvests),
      }), row.area_sqm !== null && `${harvests('harvestedArea')} · ${formatLocalizedNumber(Number(row.area_sqm), locale)}`]
        .filter(Boolean).join(' · ');
      case 'loss': return [plans(`cropLosses.types.${row.loss_type}`), plans(`cropLosses.causes.${row.cause}`), date, formatCropLossExtent({
        extent_unit: row.unit, extent_value: row.quantity === null ? null : String(row.quantity),
      }, locale, plans)].filter(Boolean).join(' · ');
      default: return [t(`${prefix}.${row.kind}`), row.name, date].filter(Boolean).join(' · ');
    }
  };
  return <Dialog open aria-labelledby="individual-move-title" onClose={onCancel} container={getGraphicalPortalContainer()}>
    <DialogTitle id="individual-move-title">{t(`${prefix}.title`)}</DialogTitle>
    <DialogContent dividers>
      <Stack spacing={1.5} sx={{ overflowWrap: 'anywhere' }}>
        {refreshed && <Alert severity="info">{t('fields:graphical.cropLayout.corrections.changed')}</Alert>}
        <Typography>{t(`${prefix}.summary`, { crop: assessment.crop, moved: assessment.moved,
          total: assessment.total, source: assessment.source, target: assessment.destinations.join(', ') })}</Typography>
        {Array.from(new Set(records.map(group))).map(action => <Stack key={action} spacing={0.5}>
          <Typography variant="body2" sx={{ fontWeight: 'bold' }}>{t(`${prefix}.${action}`)}</Typography>
          {records.filter(row => group(row) === action).map(row => {
            const name = describe(row);
            return <Stack key={row.key} sx={{ alignItems: 'flex-start' }}>
              {token && (action === 'original' || action === 'correction')
                ? <FormControlLabel label={name} control={<Checkbox checked={checked.includes(row.key)}
                  onChange={(_, selected) => setChecked(previous => selected ? [...previous, row.key]
                    : previous.filter(key => key !== row.key))} />} />
                : <Typography variant="body2">{name}</Typography>}
              {row.kind === 'task' && <Link component={RouterLink} to={taskDependencyPath(row)}>
                {t(`${prefix}.openTask`, { name: row.name })}</Link>}
            </Stack>;
          })}
        </Stack>)}
        <Link component={RouterLink} to={plantingPlanDetailPath(assessment.plan)}>
          {t('fields:graphical.cropLayout.corrections.openPlan')}</Link>
      </Stack>
    </DialogContent>
    <DialogActions sx={{ flexWrap: 'wrap' }}>
      <Button onClick={onCancel} autoFocus>{t('common:actions.cancel')}</Button>
      {token && <Button variant="contained" disabled={decisions.some(row => !checked.includes(row.key))}
        onClick={() => onConfirm({ token, records: decisions.map(row => row.key) })}>
        {t(`${prefix}.confirm`)}</Button>}
    </DialogActions>
  </Dialog>;
}
