import WarningAmberOutlinedIcon from '@mui/icons-material/WarningAmberOutlined';
import type { PlantingPlan } from '../../api/types';
import { useTranslation } from '../../i18n';
import { formatSeasonDate, resolveSeasonDateLocale } from '../../seasons/formatSeasonDate';
import { PlanStatusIndicator } from './PlanStatusIndicator';

/**
 * Marks a perennial established before its season whose crop removal date needs
 * a revision before it counts as a continuing stand (#2700); the details edit it.
 */
export function ClearingDateReviewIndicator({ review, tabIndex = 0, compact = false }: {
  review: PlantingPlan['clearing_date_review'];
  tabIndex?: number;
  compact?: boolean;
}) {
  const { t, i18n } = useTranslation('plantingPlans');
  if (!review) return null;
  const description = review.standing_time_end
    ? t('perennial.standingTimeExpiredHint', {
      date: formatSeasonDate(review.standing_time_end, resolveSeasonDateLocale(i18n)),
    })
    : t('perennial.clearingDateBeforeSeasonHint');
  return (
    <PlanStatusIndicator icon={<WarningAmberOutlinedIcon sx={{ fontSize: 18 }} />} description={description}
      color="warning.main" tabIndex={tabIndex} compact={compact} />
  );
}
