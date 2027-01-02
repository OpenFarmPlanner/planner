import LockOutlinedIcon from '@mui/icons-material/LockOutlined';
import { useTranslation } from '../../i18n';

/** Marks an entered harvest date, which does not follow the planting date (#3371). */
export function FixedDateIcon() {
  const { t } = useTranslation('plantingPlans');
  return (
    <LockOutlinedIcon
      role="img"
      aria-hidden={false}
      aria-label={t('plannedHarvest.fixed')}
      sx={{ fontSize: 14, ml: 0.5, color: 'text.secondary', verticalAlign: 'text-bottom', flexShrink: 0 }}
    />
  );
}
