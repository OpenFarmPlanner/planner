import { useState, type MouseEvent } from 'react';
import { Link, Menu, MenuItem, Typography } from '@mui/material';
import { Link as RouterLink } from 'react-router';

import { useTranslation } from '../../i18n';
import type { OmittedPropagationPlan, PropagationOmissionReason } from '../../pages/ganttChartUtils';
import { PLANTING_PLANS_PATH } from '../../planting-plans/plantingPlanDetailRoutes';

const REASONS: PropagationOmissionReason[] = ['plantingDate', 'duration'];

interface Target {
  to: string;
  label: string;
}

/** Where the missing value of one left-out plan is entered. */
function getTarget({ plan, reason, cropLabel, cropId }: OmittedPropagationPlan): Target {
  if (reason === 'duration' && cropId !== undefined) {
    return { to: `/app/crops?cropId=${cropId}&action=edit&focus=propagation_duration_days`, label: cropLabel };
  }
  const area = plan.bed_name || plan.parcel_name || plan.site_name;
  return {
    to: `${PLANTING_PLANS_PATH}?planId=${plan.id}&edit=true`,
    label: area ? `${cropLabel} · ${area}` : cropLabel,
  };
}

/** One reason's part of the line: a link, or a menu when several places need a value. */
function ReasonLink({ text, targets }: { text: string; targets: Target[] }) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const linkSx = { font: 'inherit', verticalAlign: 'baseline', textAlign: 'left' } as const;

  if (targets.length === 1) {
    return <Link component={RouterLink} to={targets[0].to} sx={linkSx}>{text}</Link>;
  }

  return (
    <>
      <Link
        component="button"
        type="button"
        aria-haspopup="menu"
        aria-expanded={anchor ? 'true' : 'false'}
        onClick={(event: MouseEvent<HTMLElement>) => setAnchor(event.currentTarget)}
        sx={linkSx}
      >
        {text}
      </Link>
      <Menu anchorEl={anchor} open={anchor !== null} onClose={() => setAnchor(null)}>
        {targets.map((target) => (
          <MenuItem key={target.to} component={RouterLink} to={target.to} sx={{ whiteSpace: 'normal' }}>
            {target.label}
          </MenuItem>
        ))}
      </Menu>
    </>
  );
}

/** The line naming the home-raised transplants the propagation calendar leaves out (#3207). */
export function PropagationOmissionNotice({ omitted }: { omitted: OmittedPropagationPlan[] }) {
  const { t } = useTranslation('ganttChart');

  return (
    <Typography
      data-testid="propagation-omissions"
      variant="body2"
      color="text.secondary"
      sx={{ mt: 0.75, px: { xs: 1, md: 0 }, overflowWrap: 'anywhere' }}
    >
      {t('ganttChart:seedlings.omitted.summary', { count: omitted.length })}
      {REASONS.map((reason) => ({ reason, entries: omitted.filter((entry) => entry.reason === reason) }))
        .filter(({ entries }) => entries.length > 0)
        .map(({ reason, entries }, index) => (
          <span key={reason}>
            {index > 0 ? ', ' : ' '}
            <ReasonLink
              text={t(`ganttChart:seedlings.omitted.${reason}`, { count: entries.length })}
              // Several plans of one crop share the crop as the place to edit.
              targets={[...new Map(entries.map(getTarget).map((target) => [target.to, target])).values()]}
            />
          </span>
        ))}
    </Typography>
  );
}
