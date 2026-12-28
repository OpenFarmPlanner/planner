import HistoryOutlinedIcon from '@mui/icons-material/HistoryOutlined';
import { useTranslation } from '../../i18n';
import { PlanStatusIndicator } from './PlanStatusIndicator';

export function CarriedOverPlanIndicator({ season, early = false, canDocument = false, tabIndex = 0, compact = false }: {
  season?: string | null;
  early?: boolean;
  canDocument?: boolean;
  tabIndex?: number;
  compact?: boolean;
}) {
  const { t } = useTranslation('plantingPlans');
  const description = season
    ? t(
        early
          ? 'carriedOver.otherSeasonDescription'
          : canDocument
            ? 'carriedOver.descriptionWithDocs'
            : 'carriedOver.description',
        { season },
      )
    : t(canDocument ? 'carriedOver.unknownDescriptionWithDocs' : 'carriedOver.unknownDescription');
  return (
    <PlanStatusIndicator icon={<HistoryOutlinedIcon sx={{ fontSize: 18 }} />} description={description}
      tabIndex={tabIndex} compact={compact} />
  );
}
