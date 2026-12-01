import { Box, Link, Typography } from '@mui/material';
import { Link as RouterLink } from 'react-router';
import type { GeometryChangePreview } from '../../../api/types';
import { useTranslation } from '../../../i18n';
import { plantingPlanDetailPath } from '../../../planting-plans/plantingPlanDetailRoutes';
import { formatLocalizedNumber } from '../../../utils/numberLocalization';

export function AffectedPlanList({ plans, linked, locale }: {
  plans: GeometryChangePreview['affected_plans'];
  linked?: boolean;
  locale: string;
}) {
  const { t } = useTranslation('hierarchy');
  const visible = plans.results.slice(0, 5);
  const remaining = plans.count - visible.length;
  if (!visible.length) return null;
  return (
    <Box component="ul" sx={{ m: 0, pl: 2.5 }}>
      {visible.map(plan => (
        <Typography component="li" variant="body2" key={plan.id} sx={{ overflowWrap: 'anywhere' }}>
          {linked ? <Link component={RouterLink} to={plantingPlanDetailPath(plan.id)}
            target="_blank" rel="noopener noreferrer">{plan.label}</Link> : plan.label}
        </Typography>
      ))}
      {remaining > 0 && <Typography component="li" variant="body2">
        {t('removal.more', { count: remaining, formatted: formatLocalizedNumber(remaining, locale) })}
      </Typography>}
    </Box>
  );
}
