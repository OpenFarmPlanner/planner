import { Box, Link, Typography } from '@mui/material';
import { Link as RouterLink } from 'react-router';
import type { GeometryChangePreview } from '../../../api/types';
import { useTranslation } from '../../../i18n';
import { plantingPlanDependencyPath } from '../../../planting-plans/plantingPlanDetailRoutes';
import { formatSeasonDate } from '../../../seasons/formatSeasonDate';
import { formatLocalizedNumber } from '../../../utils/numberLocalization';

export function AffectedPlanList({ plans, linked, locale, onFollow }: {
  plans: GeometryChangePreview['affected_plans'];
  linked?: boolean;
  locale: string;
  onFollow?: () => void;
}) {
  const { t } = useTranslation('hierarchy');
  const visible = plans.results.slice(0, 5);
  const remaining = (linked ? plans.results.length : plans.count) - visible.length;
  if (!visible.length) return null;
  const renderPlan = (plan: typeof visible[number]) => {
    const sameName = linked ? plans.results.filter(other => other.id !== plan.id
      && other.label === plan.label && other.season?.id === plan.season?.id) : [];
    const started = sameName.length && plan.start ? formatSeasonDate(plan.start, locale) : null;
    const id = sameName.some(other => other.start === plan.start) ? `#${plan.id}` : null;
    const label = [plan.label, linked ? plan.season?.label : null, started, id].filter(Boolean).join(' · ');
    return (
      <Typography component="li" variant="body2" key={plan.id} sx={{ overflowWrap: 'anywhere' }}>
        {linked && plan.linkable !== false && Number.isSafeInteger(plan.id) && plan.id > 0 ? (
          <Link component={RouterLink} to={plantingPlanDependencyPath(plan.id, plan.season?.id)}
            target="_blank" rel="noopener noreferrer" onClick={onFollow} onAuxClick={onFollow}>{label}</Link>
        ) : label}
      </Typography>
    );
  };
  return (
    <Box component="ul" sx={{ m: 0, pl: 2.5 }}>
      {visible.map(renderPlan)}
      {remaining > 0 && <Typography component="li" variant="body2">
        {linked && plans.results.length > visible.length ? (
          <details>
            <summary>{t('removal.more', { count: remaining, formatted: formatLocalizedNumber(remaining, locale) })}</summary>
            <Box component="ul" sx={{ pl: 2.5 }}>{plans.results.slice(visible.length).map(renderPlan)}</Box>
          </details>
        ) : t('removal.more', { count: remaining, formatted: formatLocalizedNumber(remaining, locale) })}
      </Typography>}
    </Box>
  );
}
