import http from '../api/httpClient';
import { HISTORY_FIELD_LABEL_KEYS } from '../crops/historyFieldLabels';
import { assertActiveProject } from '../api/projectRequestScope';
import type { TabularFormat } from '../export/tabularFormats';
import { distinctHeadings, tabularSheetNames, type TabularCell, type TabularSheet } from '../export/tabularSheet';
import { buildProjectDownloadFilename } from '../utils/downloadFilename';
import { domainFieldLabels, domainLabels, fieldLabels } from './projectExportLabels';
import { projectValueLabels } from './projectExportValues';
import { metricUnit } from '../utils/measurements';
import type { MeasurementKind } from '../utils/measurementConversion';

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

type Translate = (key: string, options?: Record<string, unknown>) => string;

function datasetProjectName(dataset: ProjectDataset): string | undefined {
  const project = dataset.domains.project;
  if (!project) return undefined;
  const idIndex = project.columns.findIndex(({ key }) => key === 'id');
  const nameIndex = project.columns.findIndex(({ key }) => key === 'name');
  const name = project.rows.find(row => String(row[idIndex]) === dataset.project_id)?.[nameIndex];
  return typeof name === 'string' ? name : undefined;
}

function cell(value: unknown, column: Column, labels?: Readonly<Record<string, string>>): TabularCell {
  if (value == null) return null;
  switch (column.type) {
    case 'json': return JSON.stringify(value);
    case 'date': return new Date(String(value) + 'T00:00:00Z');
    case 'number': return Number(value);
    case 'boolean':
      if (typeof value !== 'boolean') throw new Error('Invalid boolean in export.');
      return value;
    default: {
      const text = String(value);
      return labels && Object.hasOwn(labels, text) ? labels[text] : text;
    }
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

/** A written column: the source column's value or, for a reference, its target's name. */
interface OutputColumn {
  source: number;
  key: string;
  heading: string;
  reference: boolean;
}

/** The measurement of a stored column, by the unit its name ends with. */
const columnKind = (key: string): MeasurementKind => {
  if (key.endsWith('_sqm')) return 'area';
  if (key.endsWith('_c')) return 'temperature';
  return key.endsWith('_g') ? 'smallWeight' : 'length';
};

export function projectSheets(dataset: ProjectDataset, format: TabularFormat, t: Translate): TabularSheet[] {
  const names = recordNames(dataset.domains);
  const domainName = (key: string) => t(domainLabels[key] ?? `projectInvitations:tabular.domain.${key}`);
  const fieldLabel = (key: string, domain?: string) => {
    const domainKey = domain && domainFieldLabels[`${domain}.${key}`];
    if (domainKey) return t(domainKey);
    const cropKey = HISTORY_FIELD_LABEL_KEYS[key];
    const resolvedCropKey = cropKey ? (cropKey.includes(':') ? cropKey : `crops:${cropKey}`) : null;
    return t(fieldLabels[key] ?? resolvedCropKey ?? `projectInvitations:tabular.field.${key}`, {
      unit: metricUnit(columnKind(key), t),
    });
  };
  const local = (key: string) => t(`projectInvitations:tabular.${key}`);
  const qualified = (label: string, part: string) => `${label} · ${fieldLabel(part)}`;
  const keys = Object.keys(dataset.domains);
  const [manifestName, ...titles] = tabularSheetNames([local('manifest'), ...keys.map(domainName)]);
  const manifest: TabularCell[][] = [
    [local('key'), local('value')],
    [qualified(domainName('project'), 'id'), dataset.project_id],
    [fieldLabel('name'), names.get('project')?.get(dataset.project_id) ?? ''],
    [local('timestamp'), dataset.timestamp], [local('schema'), dataset.version],
    [t('crops:export.formatLabel'), format === 'csv' ? 'CSV (.zip)' : format.toUpperCase()],
    [local('scope'), local('contents')], [local('exclusions'), local('excluded')],
    [domainName('project'), local('history')],
  ];
  const columnMap: TabularCell[][] = [[local('sheet'), local('domainKey'), local('column'), local('heading'), local('fieldKey')]];
  const valueMap: TabularCell[][] = [[local('domainKey'), local('fieldKey'), local('code'), local('label')]];
  // Read when written, after every domain has added its columns and values.
  function* manifestRows() {
    yield* manifest;
    yield [null];
    yield* columnMap;
    yield [null];
    yield* valueMap;
  }
  const sheets: TabularSheet[] = [{ name: manifestName, rows: manifestRows() }];
  for (const [index, key] of keys.entries()) {
    const domain = dataset.domains[key];
    const name = titles[index];
    const output: OutputColumn[] = domain.columns.flatMap(({ key: field, target }, source) => {
      const label = fieldLabel(field, key);
      if (!target) return [{ source, key: field, heading: label, reference: false }];
      return [
        { source, key: field, heading: qualified(label, 'id'), reference: false },
        { source, key: field.replace(/_id$/, '_name'), heading: qualified(label, 'name'), reference: true },
      ];
    });
    // The schema keeps headings distinct in every shipped language; a remaining clash is numbered.
    distinctHeadings(output.map(column => column.heading)).forEach((heading, i) => { output[i].heading = heading; });
    output.forEach((column, position) => columnMap.push([name, key, position + 1, column.heading, column.key]));
    const labels = domain.columns.map(column => (column.type === 'string' ? projectValueLabels(key, column.key, t) : undefined));
    labels.forEach((values, i) => Object.entries(values ?? {}).forEach(([code, label]) => {
      valueMap.push([key, domain.columns[i].key, code, label]);
    }));
    function* rows() {
      yield output.map(column => column.heading);
      for (const row of domain.rows) {
        yield output.map(({ source, reference }): TabularCell => {
          const column = domain.columns[source];
          const value = row[source];
          if (!reference) return cell(value, column, labels[source]);
          const values = names.get(column.target!);
          if (value != null && !values?.has(String(value))) throw new Error('Missing project export reference.');
          return value == null ? null : values?.get(String(value)) || null;
        });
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
  const filename = buildProjectDownloadFilename(t, t('common:downloadFilenames.projectExport'), extension, {
    projectName: datasetProjectName(data), date: new Date(data.timestamp),
  });
  downloadTabularFile(projectSheets(data, format, t), extension, filename);
}
