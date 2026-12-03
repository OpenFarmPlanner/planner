import http from '../api/httpClient';
import { HISTORY_FIELD_LABEL_KEYS } from '../crops/historyFieldLabels';
import { assertActiveProject } from '../api/projectRequestScope';
import type { TabularFormat } from '../export/tabularFormats';
import { tabularSheetNames, type TabularCell, type TabularSheet } from '../export/tabularSheet';
import { buildDownloadFilename } from '../utils/downloadFilename';
import { domainLabels, fieldLabels } from './projectExportLabels';

interface Column {
  key: string;
  type: 'string' | 'number' | 'boolean' | 'date' | 'json' | 'id';
  target: string | null;
}

type Row = readonly unknown[];
interface Domain {
  columns: Column[];
  rows: Row[];
}

export interface ProjectDataset {
  version: number;
  project_id: string;
  timestamp: string;
  domains: Record<string, Domain>;
}

type Translate = (key: string) => string;

function cell(value: unknown, column: Column): TabularCell {
  if (value == null) return null;
  switch (column.type) {
    case 'json': return JSON.stringify(value);
    case 'date': return new Date(String(value) + 'T00:00:00Z');
    case 'number': return Number(value);
    case 'boolean':
      if (typeof value !== 'boolean') throw new Error('Invalid boolean in export.');
      return value;
    default: return String(value);
  }
}

/** Resolve labels from the same authorized snapshot, without follow-up requests. */
function recordNames(domains: Record<string, Domain>) {
  const names = new Map<string, Map<string, string>>();
  for (const [key, { columns, rows }] of Object.entries(domains)) {
    const index = (name: string) => columns.findIndex(column => column.key === name);
    const id = index('id');
    const words = ['name', 'variety', 'title', 'custom_label', 'start_date', 'end_date', 'date', 'caption']
      .map(index).filter(i => i !== -1);
    const labels = new Map<string, string>();
    for (const row of rows) {
      labels.set(String(row[id]), words.map(i => row[i]).filter(Boolean).join(' · '));
    }
    names.set(key, labels);
  }
  // Planting plans have no title. Identify them by crop, area and planting date.
  const plans = domains.planting_plan;
  if (plans) {
    const indices = new Map(plans.columns.map((column, i) => [column.key, i]));
    const labels = names.get('planting_plan')!;
    for (const row of plans.rows) {
      const field = (key: string) => row[indices.get(key)!];
      const related = (domain: string, key: string) => names.get(domain)?.get(String(field(key)));
      const label = [
        related('crop', 'crop_id'), related('bed', 'bed_id') || related('field', 'parcel_id')
          || related('location', 'site_id'), field('planting_date'),
      ].filter(Boolean).join(' · ');
      labels.set(String(field('id')), label);
    }
  }
  return names;
}

export function projectSheets(dataset: ProjectDataset, format: TabularFormat, t: Translate): TabularSheet[] {
  const sheets: TabularSheet[] = [];
  const names = recordNames(dataset.domains);
  const domainName = (key: string) => t(domainLabels[key] ?? `projectInvitations:tabular.domain.${key}`);
  const fieldLabel = (key: string) => {
    const cropKey = HISTORY_FIELD_LABEL_KEYS[key];
    return t(fieldLabels[key] ?? (cropKey ? `crops:${cropKey}` : `projectInvitations:tabular.field.${key}`));
  };
  const local = (key: string) => t(`projectInvitations:tabular.${key}`);
  const manifest: TabularCell[][] = [
    [local('key'), local('value')],
    [`${domainName('project')} [project_id]`, dataset.project_id],
    [fieldLabel('name'), names.get('project')?.get(dataset.project_id) ?? ''],
    [local('timestamp'), dataset.timestamp], [local('schema'), dataset.version],
    [t('crops:export.formatLabel'), format === 'csv' ? 'CSV (.zip)' : format.toUpperCase()],
    [local('scope'), local('contents')], [local('exclusions'), local('excluded')],
    [domainName('project'), local('history')],
  ];
  const keys = Object.keys(dataset.domains);
  const [manifestName, ...titles] = tabularSheetNames([local('manifest'), ...keys.map(domainName)]);
  sheets.push({ name: manifestName, rows: manifest });
  for (const [index, key] of keys.entries()) {
    const domain = dataset.domains[key];
    const name = titles[index];
    manifest.push([key, name]);
    const headers: string[] = [];
    for (const { key: field, target } of domain.columns) {
      const label = fieldLabel(field);
      headers.push(`${label} [${field}]`);
      if (target) headers.push(`${label} · ${fieldLabel('name')} [${field.replace(/_id$/, '_name')}]`);
    }
    function* rows() {
      yield headers;
      for (const row of domain.rows) {
        const cells: TabularCell[] = [];
        domain.columns.forEach((column, i) => {
          cells.push(cell(row[i], column));
          if (!column.target) return;
          const values = names.get(column.target);
          const id = row[i];
          if (id != null && !values?.has(String(id))) throw new Error('Missing project export reference.');
          cells.push(id == null ? null : values?.get(String(id)) || null);
        });
        yield cells;
      }
    }
    sheets.push({ name, rows: rows() });
  }
  return sheets;
}

export async function downloadProjectSpreadsheet(projectId: number, format: TabularFormat, t: Translate): Promise<void> {
  const { data } = await http.get<ProjectDataset>('/project-tabular-export/', { expectedProjectId: projectId });
  if (data.version !== 1 || data.project_id !== String(projectId)) throw new Error('Unexpected project dataset.');
  const { downloadTabularFile } = await import('../export/tabularFile');
  assertActiveProject(projectId);
  const extension = format === 'csv' ? 'zip' : format;
  const filename = buildDownloadFilename(t, 'projectExport', extension, [data.project_id, data.timestamp.slice(0, 10)]);
  downloadTabularFile(projectSheets(data, format, t), extension, filename);
}
