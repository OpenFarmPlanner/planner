import { useEffect, useRef, useState, type ReactNode } from 'react';
import { IconButton } from '@mui/material';
import FileDownloadOutlinedIcon from '@mui/icons-material/FileDownloadOutlined';
import { useOutletContext } from 'react-router';
import { AppTooltip } from '../components/AppTooltip';
import { useTranslation } from '../i18n';
import { getStoredActiveSeasonId } from '../seasons/activeSeasonStorage';
import { assertActiveProject } from '../api/projectRequestScope';
import { fetchAllPaginated } from '../api/api';
import type { RootLayoutOutletContext } from '../navigation/topbarTypes';
import { buildProjectDownloadFilename } from '../utils/downloadFilename';
import { resolveExportSeasonId } from './exportSeason';
import { ExportDialog } from './ExportDialog';
import type { TabularCell } from './tabularSheet';
import { DEFAULT_TABULAR_FORMAT, readExportFormat, saveExportFormat, TABULAR_FORMATS, type TabularFormat } from './tabularFormats';

export interface TableExportRequest {
  scope: 'view' | 'all';
  season: number | null;
  list: <T>(path: string) => Promise<T[]>;
}
export type TableRows = readonly (readonly TabularCell[])[];
interface Props {
  projectId: number | null;
  title: string;
  load: (request: TableExportRequest) => Promise<TableRows>;
  renderTrigger?: (open: () => void) => ReactNode;
}

const formatKey = 'ofp.tables.exportFormat';
const readFormat = (fallback?: TabularFormat) => readExportFormat(formatKey, TABULAR_FORMATS, DEFAULT_TABULAR_FORMAT, fallback);
const saveFormat = (format: TabularFormat) => saveExportFormat(formatKey, format);

export function TableExportAction({ projectId, title, load, renderTrigger }: Props) {
  const { t } = useTranslation('common');
  const context = useOutletContext<RootLayoutOutletContext | null>();
  const season = resolveExportSeasonId(projectId, context);
  const [open, setOpen] = useState(false);
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), [projectId, season]);

  async function download(scope: 'view' | 'all', format: TabularFormat) {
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
    assertScope();
    const [rows, { downloadTabularFile }] = await Promise.all([
      load({ scope, season, list: async <T,>(path: string) => (await fetchAllPaginated<T>(path, controller.signal, season, projectId)).results }),
      import('./tabularFile'),
    ]);
    assertScope();
    if (rows.length <= 1) return 'empty' as const;
    const filename = buildProjectDownloadFilename(t, title, format, { projectName });
    downloadTabularFile([{ name: title, rows }], format, filename);
    return true;
  }
  const label = t('tableExport.action');
  return <>{renderTrigger ? renderTrigger(() => setOpen(true)) : <AppTooltip title={label}>
    <IconButton aria-label={label} aria-haspopup="dialog" onClick={() => setOpen(true)}
      sx={{ width: 44, height: 44, flexShrink: 0 }}><FileDownloadOutlinedIcon /></IconButton>
  </AppTooltip>}
    <ExportDialog open={open} title={label} scopes={[
      { value: 'view', label: t('tableExport.view') }, { value: 'all', label: t('tableExport.all') },
    ]} initialScope="view" formats={TABULAR_FORMATS} readFormat={readFormat} saveFormat={saveFormat}
      onClose={() => setOpen(false)} onExport={download} />
  </>;
}
