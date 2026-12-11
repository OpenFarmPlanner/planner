import { Chip } from '@mui/material';
import type { ContributorTrustLevel } from '../../api/types';
import { useTranslation } from '../../i18n';

const TRUST_CHIP_COLOR: Record<ContributorTrustLevel, 'default' | 'success' | 'warning' | 'error'> = {
  new: 'default',
  established: 'success',
  review_required: 'warning',
  contributions_disabled: 'error',
};

/** A contributor's trust level (#2419); the default level shows no chip unless asked. */
export function ContributorTrustChip({
  level,
  showDefault = false,
}: {
  level: ContributorTrustLevel | null;
  showDefault?: boolean;
}) {
  const { t } = useTranslation('crops');
  if (!level || (level === 'new' && !showDefault)) return null;
  return (
    <Chip
      size="small"
      variant="outlined"
      color={TRUST_CHIP_COLOR[level]}
      label={t(`library.moderation.trust.levels.${level}`)}
    />
  );
}
