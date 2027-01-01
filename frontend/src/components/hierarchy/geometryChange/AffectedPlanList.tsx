import { Box, Link, Typography } from '@mui/material';
import { Link as RouterLink } from 'react-router';
import type { GeometryChangePreview, GeometryDependency, HarvestUnit } from '../../../api/types';
import { formatHarvestQuantity, harvestUnitKind, harvestUnitLabel } from '../../../harvests/harvestDisplay';
import { useTranslation } from '../../../i18n';
import { plantingPlanDependencyPath } from '../../../planting-plans/plantingPlanDetailRoutes';
import { formatCalendarDate } from '../../../utils/dateFormat';
import { useMeasurements } from '../../../hooks/useMeasurements';
import { formatLocalizedNumber } from '../../../utils/numberLocalization';

/** A planting plan's name, as a link that keeps the dialog open where the plan can be opened. */
export function AffectedPlanLabel({ plan, label = plan.label, linked, onFollow }: {
  plan: GeometryDependency & { label: string };
  label?: string;
  linked?: boolean;
  onFollow?: () => void;
}) {
  if (!linked || plan.linkable === false || !Number.isSafeInteger(plan.id) || plan.id <= 0) return label;
  return (
    <Link component={RouterLink} to={plantingPlanDependencyPath(plan.id, plan.season?.id)}
      target="_blank" rel="noopener noreferrer" onClick={onFollow} onAuxClick={onFollow}>{label}</Link>
  );
}

export function AffectedPlanList({ plans, linked, locale, removal = false, deleting = false, onFollow }: {
  plans: GeometryChangePreview['affected_plans'];
  linked?: boolean;
  locale: string;
  removal?: boolean;
  deleting?: boolean;
  onFollow?: () => void;
}) {
  const { t } = useTranslation(['hierarchy', 'plantingPlans', 'fields', 'harvests']);
  const measurements = useMeasurements();
  // Weights read as in the harvest list; counted units keep the unit's name.
  const harvestAmount = (quantity: number, unit: HarvestUnit) => harvestUnitKind(unit)
    ? formatHarvestQuantity(quantity, unit, locale, t, measurements)
    : `${formatLocalizedNumber(quantity, locale)} ${harvestUnitLabel(unit, t)}`;
  const visible = plans.results.slice(0, 5);
  const remaining = (removal ? plans.results.length : plans.count) - visible.length;
  if (!visible.length) return null;
  const renderPlan = (plan: typeof visible[number]) => {
    const started = removal && plan.show_planting_date && plan.start ? formatCalendarDate(plan.start) : null;
    const id = removal && plan.show_plan_id ? `#${plan.id}` : null;
    const label = [plan.label, removal ? plan.season?.label : null, started, id].filter(Boolean).join(' · ');
    return (
      <Typography component="li" variant="body2" key={plan.id} sx={{ overflowWrap: 'anywhere' }}>
        <AffectedPlanLabel plan={plan} label={label} linked={linked} onFollow={onFollow} />
        {plan.requires_move && !deleting && <span>{` · ${t('removal.moveFirst')}`}</span>}
        {deleting && Boolean(plan.facts?.length) && <Box component="ul" sx={{ pl: 2 }}>
          {plan.facts?.map((fact, index) => {
            const when = fact.date ? formatCalendarDate(fact.date) : '';
            const names = {
              loss: 'plantingPlans:cropLosses.historyType', attachment: 'fields:individualPlants.reassignment.attachment',
              propagation: 'plantingPlans:actualDates.activities.propagation', sowing: 'plantingPlans:actualDates.activities.sowing',
              transplanting: 'plantingPlans:actualDates.activities.transplanting',
              harvest_start: 'plantingPlans:actualDates.activities.harvestStart', harvest_end: 'plantingPlans:actualDates.activities.harvestEnd',
            };
            const text = fact.kind === 'harvest' ? t('fields:graphical.cropLayout.corrections.harvest', {
              date: when, quantity: harvestAmount(Number(fact.quantity), fact.unit as HarvestUnit),
            }) : [t(names[fact.kind]), when, fact.name].filter(Boolean).join(' · ');
            return <li key={index}>{text}{fact.id ? ` (#${fact.id})` : ''}</li>;
          })}
        </Box>}
      </Typography>
    );
  };
  return (
    <Box component="ul" sx={{ m: 0, pl: 2.5 }}>
      {visible.map(renderPlan)}
      {remaining > 0 && <Typography component="li" variant="body2">
        {removal && plans.results.length > visible.length ? (
          <details>
            <summary>{t('removal.more', { count: remaining, formatted: formatLocalizedNumber(remaining, locale) })}</summary>
            <Box component="ul" sx={{ pl: 2.5 }}>{plans.results.slice(visible.length).map(renderPlan)}</Box>
          </details>
        ) : t('removal.more', { count: remaining, formatted: formatLocalizedNumber(remaining, locale) })}
      </Typography>}
    </Box>
  );
}
