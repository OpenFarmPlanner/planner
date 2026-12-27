import { useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { IconButton } from '@mui/material';
import FileDownloadOutlinedIcon from '@mui/icons-material/FileDownloadOutlined';
import { useOutletContext } from 'react-router';
import { AppTooltip } from '../AppTooltip';
import { ExportDialog } from '../../export/ExportDialog';
import { resolveExportSeasonId } from '../../export/exportSeason';
import { readExportFormat, saveExportFormat } from '../../export/tabularFormats';
import { fetchAllPaginated, layoutAPI } from '../../api/api';
import { assertActiveProject } from '../../api/projectRequestScope';
import type {
  Bed,
  BedLayoutEntry,
  Field,
  FieldLayoutEntry,
  GrowingAreaPlanSummary,
  Location,
} from '../../api/types';
import { downloadJsonFile } from '../../crops/exportUtils';
import { useTranslation } from '../../i18n';
import type { RootLayoutOutletContext } from '../../navigation/topbarTypes';
import { getStoredActiveSeasonId } from '../../seasons/activeSeasonStorage';
import { buildProjectDownloadFilename } from '../../utils/downloadFilename';
import { seasonHierarchy } from './hooks/useHierarchyData';
import type { GrowingAreaSearchControls } from './hooks/useGrowingAreaSearch';
import { searchGrowingAreas } from './utils/growingAreaSearch';
import {
  buildHierarchyIndex,
  createHierarchyRowsProjector,
  DEFAULT_HIERARCHY_SORT_CONFIG,
  type HierarchySortConfig,
} from './utils/hierarchyUtils';
import { indexPlantingPlanHierarchy, projectPlantingPlanHierarchyRows } from './utils/plantingPlanHierarchyRows';
import { formatParcelRotationMembership, ParcelRotationContext } from './rotation/parcelRotationContext';
import {
  buildGrowingAreaExportJson,
  buildGrowingAreaExportSheet,
  GROWING_AREA_EXPORT_FORMAT_KEY,
  GROWING_AREA_EXPORT_FORMATS,
  type GrowingAreaExportFormat,
  type GrowingAreaExportRowData,
} from './growingAreaExchange';

interface Props {
  projectId: number | null;
  search: GrowingAreaSearchControls;
  sort?: HierarchySortConfig;
  renderTrigger?: (open: () => void) => ReactNode;
}

const readFormat = (fallback?: GrowingAreaExportFormat) => (
  readExportFormat(GROWING_AREA_EXPORT_FORMAT_KEY, GROWING_AREA_EXPORT_FORMATS, 'ods', fallback)
);
const saveFormat = (format: GrowingAreaExportFormat) => saveExportFormat(GROWING_AREA_EXPORT_FORMAT_KEY, format);

export function GrowingAreaExportAction({
  projectId,
  search,
  sort = DEFAULT_HIERARCHY_SORT_CONFIG,
  renderTrigger,
}: Props) {
  const { t } = useTranslation(['hierarchy', 'fields', 'locations', 'plantingPlans', 'common']);
  const rotation = useContext(ParcelRotationContext);
  const context = useOutletContext<RootLayoutOutletContext | null>();
  const activeSeason = context?.activeSeason ?? null;
  const season = resolveExportSeasonId(projectId, context);
  const [open, setOpen] = useState(false);
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), [projectId, season]);

  async function download(scope: 'view' | 'all', format: GrowingAreaExportFormat) {
    assertActiveProject(projectId);
    const project = context?.activeProject;
    const projectName = project?.project_id === projectId ? project.project_name : undefined;
    const controller = new AbortController();
    request.current = controller;
    const assertScope = () => {
      controller.signal.throwIfAborted();
      assertActiveProject(projectId);
      if (getStoredActiveSeasonId(projectId) !== season) {
        throw new Error('The active season changed.');
      }
    };
    const list = async <T,>(path: string) => (
      await fetchAllPaginated<T>(path, controller.signal, season, projectId)
    ).results;

    assertScope();
    const [locations, fields, beds, plants, { downloadTabularFile }] = await Promise.all([
      list<Location>('/locations/'),
      list<Field>('/fields/'),
      list<Bed>('/beds/'),
      season ? list<GrowingAreaPlanSummary>('/planting-plans/?growing_area_hierarchy=true') : [],
      import('../../export/tabularFile'),
    ]);
    assertScope();
    if (rotation.status !== 'ready') throw new Error('Rotation groups are unavailable.');

    const visible = seasonHierarchy(locations, fields, beds, false);
    const locationIds = visible.locations.map(loc => loc.id).filter((id): id is number => typeof id === 'number');
    const layoutResponses = await Promise.all(
      locationIds.map(id => layoutAPI.listByLocation(id, controller.signal, projectId).then(res => ({ id, data: res.data }))),
    );
    assertScope();

    const fieldLayoutsById = new Map<number, FieldLayoutEntry>();
    const bedLayoutsById = new Map<number, BedLayoutEntry>();
    const boundaryByLocationId = new Map<number, { x: number; y: number } | null>();
    for (const { id, data } of layoutResponses) {
      boundaryByLocationId.set(id, data.location_boundary ?? null);
      for (const fl of data.field_layouts) fieldLayoutsById.set(fl.field, fl);
      for (const bl of data.bed_layouts) bedLayoutsById.set(bl.bed, bl);
    }

    const index = buildHierarchyIndex(visible.locations, visible.fields, visible.beds, sort);
    const plans = indexPlantingPlanHierarchy(plants, visible.locations, visible.fields, visible.beds);
    const expanded = new Set([
      ...visible.locations.map(row => `location-${row.id}`),
      ...visible.fields.map(row => `field-${row.id}`),
      ...visible.beds.flatMap(row => row.id ?? []),
    ]);
    const areaRows = createHierarchyRowsProjector(index)(expanded);
    const conditionsByArea = new Map(areaRows.map(row => [row.id, row.effectiveSiteConditions]));
    const projectedRows = projectPlantingPlanHierarchyRows(areaRows, plans, expanded, sort);
    const matches = scope === 'view'
      ? searchGrowingAreas({ ...visible, plantingPlanRows: plans.rows }, search.query, search.filters)
      : null;

    const locationById = new Map(visible.locations.map(row => [row.id, row]));
    const fieldById = new Map(visible.fields.map(row => [row.id, row]));
    const bedById = new Map(visible.beds.map(row => [row.id, row]));

    const exportRows: GrowingAreaExportRowData[] = projectedRows
      .filter(row => !matches?.isActive || matches.visibleRowKeys.has(row.id))
      .map(row => {
        const loc = locationById.get(row.locationId);
        const fld = fieldById.get(row.fieldId);
        const bed = row.type === 'plantingPlan' && typeof row.parentId === 'number'
          ? bedById.get(row.parentId)
          : bedById.get(row.bedId);
        const membership = row.type === 'field' && row.fieldId ? rotation.memberships.get(row.fieldId) : undefined;
        const conditions = row.type === 'plantingPlan' && row.parentId != null
          ? conditionsByArea.get(row.parentId)
          : row.effectiveSiteConditions;
        return {
          kind: row.type,
          location: loc,
          field: fld,
          bed,
          locationName: loc?.name ?? null,
          fieldName: fld?.name ?? null,
          bedName: bed?.name ?? null,
          cropName: row.type === 'plantingPlan' ? row.name ?? null : null,
          areaSqm: row.type === 'location' ? loc?.area_sqm ?? null : row.area_sqm ?? null,
          lengthM: row.length_m ?? null,
          widthM: row.width_m ?? null,
          plannedPlantCount: row.plannedPlantCount?.hasUnknown ? null : row.plannedPlantCount?.quantity ?? null,
          parcelRotationGroup: membership ? formatParcelRotationMembership(membership) : null,
          effectiveConditions: conditions,
          notes: row.notes ?? null,
          fieldLayout: row.type === 'field' && row.fieldId ? fieldLayoutsById.get(row.fieldId) : undefined,
          bedLayout: row.type === 'bed' && row.bedId ? bedLayoutsById.get(row.bedId) : undefined,
          locationBoundary: row.type === 'location' && row.locationId ? boundaryByLocationId.get(row.locationId) : undefined,
        };
      });

    if (exportRows.length === 0) return 'empty' as const;
    const title = t('hierarchy:title');
    const filename = buildProjectDownloadFilename(t, title, format, { projectName });

    if (format === 'json') {
      if (season != null && activeSeason?.id !== season) throw new Error('The active season is still loading.');
      const jsonDoc = buildGrowingAreaExportJson(exportRows, {
        sourceProjectId: projectId,
        season: activeSeason ? {
          id: activeSeason.id,
          label: activeSeason.label,
          start_date: activeSeason.start_date,
          end_date: activeSeason.end_date,
        } : null,
      });
      if (jsonDoc.areas.length === 0) return 'empty' as const;
      downloadJsonFile(jsonDoc, filename);
      return true;
    }

    const sheet = buildGrowingAreaExportSheet(t, title, exportRows);
    downloadTabularFile([sheet], format, filename);
    return true;
  }

  const label = t('common:tableExport.action');
  return (
    <>
      {renderTrigger ? renderTrigger(() => setOpen(true)) : (
        <AppTooltip title={label}>
          <IconButton
            aria-label={label}
            aria-haspopup="dialog"
            onClick={() => setOpen(true)}
            sx={{ width: 44, height: 44, flexShrink: 0 }}
          >
            <FileDownloadOutlinedIcon />
          </IconButton>
        </AppTooltip>
      )}
      <ExportDialog
        open={open}
        title={label}
        scopes={[
          { value: 'view', label: t('common:tableExport.view') },
          { value: 'all', label: t('common:tableExport.all') },
        ]}
        initialScope="view"
        formats={GROWING_AREA_EXPORT_FORMATS}
        readFormat={readFormat}
        saveFormat={saveFormat}
        onClose={() => setOpen(false)}
        onExport={download}
      />
    </>
  );
}
