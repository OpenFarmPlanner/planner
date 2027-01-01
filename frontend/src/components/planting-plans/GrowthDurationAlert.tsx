import { Alert } from '@mui/material';

import type { CultivationType } from '../../api/types';
import { useTranslation } from '../../i18n';

/** The plan dialog's and expanded card's note on a harvest start from the other type's growth duration (#3500). */
export function GrowthDurationAlert({ missingType }: { missingType: CultivationType | null }) {
  const { t } = useTranslation('plantingPlans');
  if (!missingType) return null;
  return (
    <Alert severity="info" sx={{ boxShadow: 'none' }} data-testid="growth-duration-alert">
      {t(`plantingPlans:growthDurationNote.${missingType}`)}
    </Alert>
  );
}
