import { useContext, type ReactNode } from 'react';
import { TableExportAction } from '../../export/TableExportAction';
import type { Bed, Field, GrowingAreaPlanSummary, Location } from '../../api/types';
import { useTranslation } from '../../i18n';
import { seasonHierarchy } from './hooks/useHierarchyData';
import type { GrowingAreaSearchControls } from './hooks/useGrowingAreaSearch';
import { searchGrowingAreas } from './utils/growingAreaSearch';
import { buildHierarchyIndex, createHierarchyRowsProjector, DEFAULT_HIERARCHY_SORT_CONFIG, type HierarchySortConfig } from './utils/hierarchyUtils';
import { indexPlantingPlanHierarchy, projectPlantingPlanHierarchyRows } from './utils/plantingPlanHierarchyRows';
import { INHERITED_SITE_CONDITION_FIELDS } from './utils/siteConditions';
import { getSiteConditionFieldLabel, getSiteConditionValueLabel } from './siteConditionLabels';
import { formatParcelRotationMembership, ParcelRotationContext } from './rotation/parcelRotationContext';

interface Props {
  projectId: number | null;
  search: GrowingAreaSearchControls;
  sort?: HierarchySortConfig;
  renderTrigger?: (open: () => void) => ReactNode;
}

export function GrowingAreaExportAction({ projectId, search, sort = DEFAULT_HIERARCHY_SORT_CONFIG, renderTrigger }: Props) {
  const { t } = useTranslation(['hierarchy', 'fields', 'locations', 'plantingPlans']);
  const rotation = useContext(ParcelRotationContext);
  return <TableExportAction projectId={projectId} title={t('title')} renderTrigger={renderTrigger}
    load={async ({ scope, list, season }) => {
      const [locations, fields, beds, plants] = await Promise.all([
        list<Location>('/locations/'), list<Field>('/fields/'), list<Bed>('/beds/'),
        season ? list<GrowingAreaPlanSummary>('/planting-plans/?growing_area_hierarchy=true') : [],
      ]);
      const visible = seasonHierarchy(locations, fields, beds, false);
      const index = buildHierarchyIndex(visible.locations, visible.fields, visible.beds, sort);
      const plans = indexPlantingPlanHierarchy(plants, visible.locations, visible.fields, visible.beds);
      const expanded = new Set([
        ...visible.locations.map(row => 'location-' + row.id), ...visible.fields.map(row => 'field-' + row.id),
        ...visible.beds.flatMap(row => row.id ?? []),
      ]);
      const areaRows = createHierarchyRowsProjector(index)(expanded);
      const conditionsByArea = new Map(areaRows.map(row => [row.id, row.effectiveSiteConditions]));
      const rows = projectPlantingPlanHierarchyRows(areaRows, plans, expanded, sort);
      const matches = scope === 'view' ? searchGrowingAreas({ ...visible, plantingPlanRows: plans.rows }, search.query, search.filters) : null;
      const locationById = new Map(visible.locations.map(row => [row.id, row]));
      const fieldById = new Map(visible.fields.map(row => [row.id, row]));
      const bedById = new Map(visible.beds.map(row => [row.id, row]));
      if (rotation.status !== 'ready') throw new Error('Rotation groups are unavailable.');
      return [[t('columns.location'), t('columns.field'), t('columns.bed'), t('plantingPlans:columns.crop'),
        t('columns.area'), t('columns.length'), t('columns.width'), t('plantingPlans:columns.plantsCount'),
        t('parcelRotation.group'), ...INHERITED_SITE_CONDITION_FIELDS.map(field => getSiteConditionFieldLabel(t, field)), t('columns.notes')],
      ...rows.filter(row => !matches?.isActive || matches.visibleRowKeys.has(row.id)).map(row => {
        const membership = row.type === 'field' && row.fieldId ? rotation.memberships.get(row.fieldId) : undefined;
        const bed = row.type === 'plantingPlan' && typeof row.parentId === 'number' ? bedById.get(row.parentId) : bedById.get(row.bedId);
        const conditions = row.type === 'plantingPlan' && row.parentId != null
          ? conditionsByArea.get(row.parentId) : row.effectiveSiteConditions;
        return [locationById.get(row.locationId)?.name ?? null, fieldById.get(row.fieldId)?.name ?? null, bed?.name ?? null,
          row.type === 'plantingPlan' ? row.name ?? null : null,
          row.type === 'location' ? locationById.get(row.locationId)?.area_sqm ?? null : row.area_sqm ?? null, row.length_m ?? null,
          row.width_m ?? null, row.plannedPlantCount?.hasUnknown ? null : row.plannedPlantCount?.quantity ?? null,
          membership ? formatParcelRotationMembership(membership) : null,
          ...INHERITED_SITE_CONDITION_FIELDS.map(field => {
            const value = conditions?.[field].value;
            return value ? getSiteConditionValueLabel(t, field, value) : null;
          }), row.notes ?? null];
      })];
    }} />;
}
