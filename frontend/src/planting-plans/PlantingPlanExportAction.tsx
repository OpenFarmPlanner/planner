import { useEffect, useRef, useState, type ReactNode } from 'react';
import { IconButton } from '@mui/material';
import FileDownloadOutlinedIcon from '@mui/icons-material/FileDownloadOutlined';
import { useOutletContext } from 'react-router';
import { AppTooltip } from '../components/AppTooltip';
import { ExportDialog } from '../export/ExportDialog';
import { readExportFormat, saveExportFormat } from '../export/tabularFormats';
import { fetchAllPaginated } from '../api/api';
import { assertActiveProject } from '../api/projectRequestScope';
import type { Bed, Crop, Field, Location, PlantingPlan, Season } from '../api/types';
import { downloadJsonFile } from '../crops/exportUtils';
import { useTranslation } from '../i18n';
import type { RootLayoutOutletContext } from '../navigation/topbarTypes';
import { getStoredActiveSeasonId } from '../seasons/activeSeasonStorage';
import { buildProjectDownloadFilename } from '../utils/downloadFilename';
import {
  buildPlantingPlanExportJson,
  buildPlantingPlanExportSheet,
  PLANTING_PLAN_EXPORT_FORMAT_KEY,
  PLANTING_PLAN_EXPORT_FORMATS,
  planToExchangeRecord,
  type PlantingPlanExportFormat,
} from './plantingPlanExchange';

export type PlantingPlanExportScope = 'view' | 'all' | 'allSeasons';

interface Props {
  projectId: number | null;
  filterVisible?: (plan: PlantingPlan) => boolean;
  sortOrderIds?: () => readonly number[];
  renderTrigger?: (open: () => void) => ReactNode;
}

const readFormat = (fallback?: PlantingPlanExportFormat) => (
  readExportFormat(PLANTING_PLAN_EXPORT_FORMAT_KEY, PLANTING_PLAN_EXPORT_FORMATS, 'ods', fallback)
);
const saveFormat = (format: PlantingPlanExportFormat) => saveExportFormat(PLANTING_PLAN_EXPORT_FORMAT_KEY, format);

export function PlantingPlanExportAction({
  projectId,
  filterVisible,
  sortOrderIds,
  renderTrigger,
}: Props) {
  const { t } = useTranslation(['plantingPlans', 'crops', 'common']);
  const context = useOutletContext<RootLayoutOutletContext | null>();
  const activeSeason = context?.activeSeason ?? null;
  const season = activeSeason?.id ?? null;
  const [open, setOpen] = useState(false);
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), [projectId, season]);

  async function download(scope: PlantingPlanExportScope, format: PlantingPlanExportFormat) {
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
    const list = async <T,>(path: string, seasonOverride?: number | null) => (
      await fetchAllPaginated<T>(
        path,
        controller.signal,
        seasonOverride === undefined ? season : seasonOverride,
        projectId,
      )
    ).results;

    assertScope();
    const plansSeasonArg = scope === 'allSeasons' ? null : season;
    const [plans, seasons, locations, fields, beds, crops, { downloadTabularFile }] = await Promise.all([
      list<PlantingPlan>('/planting-plans/', plansSeasonArg),
      list<Season>('/seasons/', null),
      list<Location>('/locations/', null),
      list<Field>('/fields/', null),
      list<Bed>('/beds/', null),
      list<Crop>('/crops/', null),
      import('../export/tabularFile'),
    ]);
    assertScope();

    const seasonsById = new Map(seasons.map(s => [s.id, s]));
    const locationsById = new Map(locations.filter(l => l.id != null).map(l => [l.id as number, l]));
    const fieldsById = new Map(fields.filter(f => f.id != null).map(f => [f.id as number, f]));
    const bedsById = new Map(beds.filter(b => b.id != null).map(b => [b.id as number, b]));
    const cropsById = new Map(crops.filter(c => c.id != null).map(c => [c.id as number, c]));

    const activeSeasonIds = new Set(seasons.map(s => s.id));
    let filtered = plans.filter(plan => (
      scope === 'allSeasons'
        ? (plan.season == null || activeSeasonIds.has(plan.season))
        : (scope === 'all' || !filterVisible || filterVisible(plan))
    ));

    if (scope === 'allSeasons') {
      filtered = [...filtered].sort((a, b) => {
        const sa = a.season != null ? seasonsById.get(a.season)?.start_date ?? '' : '';
        const sb = b.season != null ? seasonsById.get(b.season)?.start_date ?? '' : '';
        if (sa !== sb) return sa.localeCompare(sb);
        const da = a.planting_date ?? a.operational_start_date ?? '';
        const db = b.planting_date ?? b.operational_start_date ?? '';
        if (da !== db) return da.localeCompare(db);
        return (a.id ?? 0) - (b.id ?? 0);
      });
    } else if (sortOrderIds) {
      const order = new Map(sortOrderIds().map((id, idx) => [id, idx]));
      filtered = [...filtered].sort(
        (a, b) => (order.get(a.id ?? -1) ?? Infinity) - (order.get(b.id ?? -1) ?? Infinity) || (a.id ?? 0) - (b.id ?? 0),
      );
    }

    if (filtered.length === 0) return 'empty' as const;

    const records = filtered.map(plan => planToExchangeRecord(plan, {
      seasonsById,
      locationsById,
      fieldsById,
      bedsById,
      cropsById,
      activeSeasonLabel: activeSeason?.label ?? null,
    }));

    const title = t('plantingPlans:title');
    const filename = buildProjectDownloadFilename(t, title, format, { projectName });

    if (format === 'json') {
      downloadJsonFile(buildPlantingPlanExportJson(records, projectId), filename);
      return true;
    }

    const sheet = buildPlantingPlanExportSheet(t, title, records);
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
          { value: 'allSeasons', label: t('plantingPlans:import.exportScopeAllSeasons') },
        ]}
        initialScope="view"
        formats={PLANTING_PLAN_EXPORT_FORMATS}
        readFormat={readFormat}
        saveFormat={saveFormat}
        onClose={() => setOpen(false)}
        onExport={download}
      />
    </>
  );
}
