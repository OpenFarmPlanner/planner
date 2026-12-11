import { ResponsiveFilterSheet } from '../../filters/ResponsiveFilterSheet';
import { useTranslation } from '../../../i18n';
import { DEFAULT_PLANTING_PLAN_SORT } from '../../../pages/plantingPlanSearch';
import type { PlantingPlanSearchControls } from '../../../pages/usePlantingPlanSearch';
import { PlantingPlanFilterFields } from './PlantingPlanFilterFields';

interface PlantingPlanFilterSheetProps {
  id: string;
  open: boolean;
  onClose: () => void;
  search: PlantingPlanSearchControls;
}

/**
 * Mobile bottom sheet with the sort order and the same filter fields as the
 * desktop panel. Filters apply live; the full-width button only closes the
 * sheet and shows the live hit count. Browser Back closes it too.
 */
export function PlantingPlanFilterSheet({ id, open, onClose, search }: PlantingPlanFilterSheetProps) {
  const { t } = useTranslation('plantingPlans');

  const canReset = search.hasFilters || search.sortKey !== DEFAULT_PLANTING_PLAN_SORT;
  const handleReset = (): void => {
    search.resetFilters();
    search.setSortKey(DEFAULT_PLANTING_PLAN_SORT);
  };

  return (
    <ResponsiveFilterSheet
      id={id}
      open={open}
      onClose={onClose}
      title={t('search.sheetTitle')}
      historyKey="plantingPlanFilterSheet"
      onReset={handleReset}
      resetLabel={t('search.reset')}
      canReset={canReset}
      doneLabel={t('search.showResults', { count: search.shownCount })}
    >
      <PlantingPlanFilterFields search={search} showSort />
    </ResponsiveFilterSheet>
  );
}
