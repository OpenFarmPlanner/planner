import { cropAPI } from '../api/api';
import type { CompanionPairPlan, CropImportApplyResult, CropImportRowResult } from '../api/types';
import type { ImportPreviewResult } from './cropsPageUtils';

export const CROP_IMPORT_BATCH_ROWS = 200;
export const CROP_IMPORT_BATCH_BYTES = 1024 * 1024;
type ImportRow = Record<string, unknown>;
type Stage = 'preview' | 'crops' | 'companions' | 'finalize';
export type ImportProgress = { stage: Stage; completed: number; total: number };
type ProgressCallback = (progress: ImportProgress) => void;
type IndexedRow = { index: number; data: ImportRow };
export type ImportOutcome = {
  index: number;
  status: CropImportRowResult['status'] | 'not_sent' | 'unknown';
  crop_id?: number;
  companions?: 'applied' | 'error' | 'not_sent' | 'unknown';
};

export class CropImportBatchError extends Error {
  readonly kind: 'too_large' | 'invalid_response' | 'crop_limit';
  readonly index: number;

  constructor(kind: 'too_large' | 'invalid_response' | 'crop_limit', index = 0) {
    super(kind);
    this.kind = kind;
    this.index = index;
  }
}

const encoder = new TextEncoder();
const byteLength = (value: unknown): number => encoder.encode(JSON.stringify(value)).byteLength;
const companionFields = ['good_companions', 'bad_companions'] as const;
const hasCompanions = (row: ImportRow): boolean => companionFields.some(key => key in row);

/** Include the exact envelope in the byte limit, without repeatedly serializing a growing batch. */
export function buildCropImportBatches(
  rows: IndexedRow[], body: (items: ImportRow[]) => unknown,
): IndexedRow[][] {
  const overhead = byteLength(body([]));
  const batches: IndexedRow[][] = [];
  let batch: IndexedRow[] = [];
  let size = overhead;
  for (const row of rows) {
    const bytes = byteLength(row.data);
    if (overhead + bytes > CROP_IMPORT_BATCH_BYTES) throw new CropImportBatchError('too_large', row.index);
    if (batch.length && (batch.length >= CROP_IMPORT_BATCH_ROWS
      || size + bytes + 1 > CROP_IMPORT_BATCH_BYTES)) {
      batches.push(batch);
      batch = [];
      size = overhead;
    }
    size += bytes + (batch.length ? 1 : 0);
    batch.push(row);
  }
  if (batch.length) batches.push(batch);
  return batches;
}

export function isImportBodyLimitError(error: unknown): boolean {
  if (error instanceof CropImportBatchError) return error.kind === 'too_large';
  const response = (error as { response?: { status?: number; data?: unknown } })?.response;
  return response?.status === 413 || (response?.status === 400 && typeof response.data === 'string'
    && /RequestDataTooBig|request body|request.*too large|<!doctype html|<html/i.test(response.data));
}

export function isCropLimitError(error: unknown): boolean {
  if (error instanceof CropImportBatchError) return error.kind === 'crop_limit';
  const response = (error as { response?: { status?: number; data?: { code?: string } } })?.response;
  return response?.status === 409 && response.data?.code === 'project_crop_limit_reached';
}

export function isImportProjectChangedError(error: unknown): boolean {
  const response = (error as { response?: { status?: number; data?: { code?: string } } })?.response;
  return response?.status === 409 && response.data?.code === 'crop_import_project_changed';
}

export function isImportInProgressError(error: unknown): boolean {
  const response = (error as { response?: { status?: number; data?: { code?: string } } })?.response;
  return response?.status === 409 && response.data?.code === 'crop_import_in_progress';
}

export async function previewCropImportBatches(
  payload: ImportRow[], language: string, progress: ProgressCallback,
  expectedProjectId?: number,
): Promise<ImportPreviewResult[]> {
  const names = payload.some(hasCompanions)
    ? [...new Set(payload.map(row => row.name).filter((name): name is string => typeof name === 'string'))]
    : undefined;
  const previewBody = (items: ImportRow[], priorPlan?: CompanionPairPlan): unknown =>
    names || expectedProjectId !== undefined || priorPlan ? {
      items, ...(names ? { known_crop_names: names } : {}),
      ...(expectedProjectId !== undefined ? { expected_project_id: expectedProjectId } : {}),
      ...(priorPlan ? { prior_companion_plan: priorPlan } : {}),
    } : items;
  const batches = buildCropImportBatches(payload.map((data, index) => ({ data, index })), previewBody);
  let availableCrops: number | undefined;
  const fetchPreview = async (batch: IndexedRow[], priorPlan?: CompanionPairPlan) => {
    const rows = batch.map(row => row.data);
    const response = priorPlan ? await cropAPI.importPreview(rows, language, names, expectedProjectId, priorPlan)
      : expectedProjectId !== undefined ? await cropAPI.importPreview(rows, language, names, expectedProjectId)
        : names ? await cropAPI.importPreview(rows, language, names)
          : await cropAPI.importPreview(rows, language);
    const received = response.data.results;
    const available = response.data.crop_capacity?.available;
    if (typeof available === 'number') availableCrops = Math.min(availableCrops ?? available, available);
    if (!Array.isArray(received) || received.length !== batch.length
      || new Set(received.map(row => row.index)).size !== batch.length) {
      throw new CropImportBatchError('invalid_response', batch[0].index);
    }
    const receivedRows = received.map(row => {
      const source = batch[row.index];
      const identity = row.normalized_identity;
      const validIdentity = identity !== null && identity !== undefined
        && typeof identity.name === 'string'
        && (identity.variety === null || typeof identity.variety === 'string');
      if (!Number.isInteger(row.index) || !source || !('normalized_identity' in row)
        || (identity !== null && !validIdentity)
        || (!row.error && (!validIdentity || !['create', 'update_candidate', 'duplicate'].includes(row.status)))) {
        throw new CropImportBatchError('invalid_response', batch[0].index);
      }
      return {
        ...row, index: source.index,
        duplicate_of_index: row.duplicate_of_index === undefined ? undefined
          : batch[row.duplicate_of_index]?.index,
      };
    }).sort((a, b) => a.index - b.index);
    return { rows: receivedRows, plan: response.data.companion_plan ?? {} };
  };

  const results: ImportPreviewResult[] = [];
  const first = new Map<string, number>();
  const priorPlans: CompanionPairPlan = {};
  const overlappingPlan = (plan: CompanionPairPlan): CompanionPairPlan => Object.fromEntries(
    Object.keys(plan).filter(key => key in priorPlans).map(key => [key, priorPlans[key]]),
  );
  const replan = async (rows: IndexedRow[], plan: CompanionPairPlan): Promise<void> => {
    const overlap = overlappingPlan(plan);
    const priorPlan = Object.keys(overlap).length ? overlap : undefined;
    if (byteLength(previewBody(rows.map(row => row.data), priorPlan)) > CROP_IMPORT_BATCH_BYTES) {
      if (rows.length === 1) throw new CropImportBatchError('too_large', rows[0].index);
      const midpoint = Math.floor(rows.length / 2);
      for (const part of [rows.slice(0, midpoint), rows.slice(midpoint)]) {
        await replan(part, (await fetchPreview(part)).plan);
      }
      return;
    }
    const replay = await fetchPreview(rows, priorPlan);
    results.push(...replay.rows);
    Object.assign(priorPlans, replay.plan);
  };
  progress({ stage: 'preview', completed: 0, total: payload.length });
  for (const batch of batches) {
    const accepted: ImportPreviewResult[] = [];
    let discardedPlannedCompanions = false;
    const initial = await fetchPreview(batch);
    for (const row of initial.rows) {
      const identity = row.normalized_identity;
      const key = identity && JSON.stringify([identity.name, identity.variety]);
      const previous = key ? first.get(key) : undefined;
      if (previous === undefined) {
        if (key) first.set(key, row.index);
        accepted.push(row);
        continue;
      }

      if (previous < batch[0].index && row.status === 'update_candidate' && !row.error
        && hasCompanions(payload[row.index])) {
        discardedPlannedCompanions = true;
      }
      results.push({
        ...row, status: 'duplicate', duplicate_of_index: previous,
        error: undefined, error_code: undefined, diff: undefined, matched_crop_id: undefined,
        has_uncompared_fields: undefined, companions: undefined,
      });
    }
    // Keep only earlier state for pairs this request touched. Discarded
    // duplicates must not contribute to the plan kept for the rest of the file.
    const retained = accepted.map(row => ({ index: row.index, data: payload[row.index] }));
    const needsNewPlan = accepted.some(row => hasCompanions(payload[row.index]))
      && (discardedPlannedCompanions || Object.keys(overlappingPlan(initial.plan)).length > 0);
    if (needsNewPlan) {
      await replan(retained, initial.plan);
    } else {
      results.push(...accepted);
      if (!discardedPlannedCompanions) {
        for (const [key, state] of Object.entries(initial.plan)) {
          if (!(key in priorPlans)) priorPlans[key] = state;
        }
      }
    }
    progress({ stage: 'preview', completed: results.length, total: payload.length });
  }
  results.sort((a, b) => a.index - b.index);
  // Refuse the whole file before any batch is written, instead of stopping halfway.
  const creates = results.filter(row => row.status === 'create' && !row.error).length;
  if (availableCrops !== undefined && creates > availableCrops) throw new CropImportBatchError('crop_limit');
  if (!results.some(row => row.diff?.some(change => change.field === 'crop_species'))) return results;
  // A relink can affect neighbours named by other rows, including aliases
  // whose target is known only to the backend. The old pair may not survive.
  return results.map(row => row.status === 'update_candidate' && !row.error
    && hasCompanions(payload[row.index]) ? {
      ...row,
      diff: row.diff?.filter(change => !companionFields.some(field => field === change.field)),
      has_uncompared_fields: true,
      companions: row.companions && { ...row.companions, conflicts: undefined },
    } : row);
}

function validateReceipts(response: CropImportApplyResult, count: number, companions: boolean): void {
  const results = response.results;
  const allowed = companions ? ['companions_applied', 'error']
    : ['created', 'updated', 'skipped', 'duplicate', 'error'];
  if (!Array.isArray(results) || results.length !== count
    || new Set(results.map(row => row.index)).size !== count
    || results.some(row => !Number.isInteger(row.index) || row.index < 0 || row.index >= count
      || !allowed.includes(row.status)
      || (['created', 'updated', 'skipped', 'companions_applied'].includes(row.status)
        && (!Number.isInteger(row.crop_id) || (row.crop_id ?? 0) <= 0)))
    || !Array.isArray(response.errors)
    || response.errors.some(row => !Number.isInteger(row.index) || row.index < 0 || row.index >= count)) {
    throw new CropImportBatchError('invalid_response');
  }
  const statuses = (status: string): number => results.filter(row => row.status === status).length;
  const report = response.companions;
  if (report && (!Number.isInteger(report.created) || report.created < 0
    || !Array.isArray(report.unresolved) || report.unresolved.some(name => typeof name !== 'string')
    || !Array.isArray(report.conflicts) || report.conflicts.some(conflict =>
      typeof conflict.crop !== 'string' || typeof conflict.neighbour !== 'string'
      || !['good', 'bad'].includes(conflict.kept)))) throw new CropImportBatchError('invalid_response');
  if (statuses('error') !== response.errors.length
    || new Set(response.errors.map(row => row.index)).size !== response.errors.length
    || response.errors.some(error => results.find(row => row.index === error.index)?.status !== 'error')
    || (companions && (response.created_count !== 0 || response.updated_count !== 0
      || response.skipped_count !== 0 || (response.duplicate_count ?? 0) !== 0))
    || (!companions && (
    statuses('created') !== response.created_count || statuses('updated') !== response.updated_count
    || statuses('duplicate') !== (response.duplicate_count ?? 0)
    || statuses('skipped') + statuses('duplicate') !== response.skipped_count
  ))) throw new CropImportBatchError('invalid_response');
}

export type BatchedImportResult = CropImportApplyResult & {
  outcomes: ImportOutcome[];
  interrupted?: {
    stage: Stage;
    kind: 'too_large' | 'invalid_response' | 'request_failed' | 'project_changed' | 'in_progress' | 'crop_limit';
  };
  attempted: boolean;
};

export async function applyCropImportBatches(
  payload: ImportRow[], preview: ImportPreviewResult[],
  options: { confirm_updates: boolean; companion_note_language: string; expected_project_id?: number },
  progress: ProgressCallback,
): Promise<BatchedImportResult> {
  const operation = { import_operation_id: crypto.randomUUID() };
  let speciesChanged = false;
  const outcomes: ImportOutcome[] = payload.map((_, index) => ({ index, status: 'not_sent' }));
  const result: BatchedImportResult = {
    created_count: 0, updated_count: 0, skipped_count: 0, duplicate_count: 0,
    errors: [], outcomes, attempted: false,
  };
  for (const row of preview) {
    if (row.status === 'duplicate') {
      outcomes[row.index].status = 'duplicate';
      result.duplicate_count! += 1;
      result.skipped_count += 1;
    } else if (row.error) {
      outcomes[row.index].status = 'error';
      result.errors.push({ index: row.index, error: row.error, error_code: row.error_code });
    }
  }
  // Rows the preview showed unchanged are sent too, neighbours included: the
  // backend skips one that still changes nothing, without a write (#2109).
  const core = preview.filter(row => !row.error && row.status !== 'duplicate')
    .sort((a, b) => Number(a.normalized_identity?.variety !== null) - Number(b.normalized_identity?.variety !== null)
      || a.index - b.index)
    .map(row => ({ index: row.index, data: payload[row.index] }));

  const run = async (rows: IndexedRow[], stage: 'crops' | 'companions'): Promise<boolean> => {
    const body = (items: ImportRow[]) => ({ items, ...options, ...operation, phase: stage });
    let batches: IndexedRow[][];
    try { batches = buildCropImportBatches(rows, body); }
    catch (error) {
      result.interrupted = { stage, kind: isImportBodyLimitError(error) ? 'too_large' : 'invalid_response' };
      return false;
    }
    let completed = 0;
    progress({ stage, completed, total: rows.length });
    for (const batch of batches) {
      try {
        result.attempted = true;
        const response = (await cropAPI.importApply(body(batch.map(row => row.data)))).data;
        validateReceipts(response, batch.length, stage === 'companions');
        for (const receipt of response.results!) {
          const index = batch[receipt.index].index;
          if (stage === 'crops') {
            Object.assign(outcomes[index], { status: receipt.status, crop_id: receipt.crop_id });
            speciesChanged ||= receipt.species_changed === true;
          } else {
            outcomes[index].companions = receipt.status === 'error' ? 'error' : 'applied';
          }
        }
        result.errors.push(...response.errors.map(row => ({ ...row, index: batch[row.index].index })));
        result.created_count += response.created_count;
        result.updated_count += response.updated_count;
        result.skipped_count += response.skipped_count;
        result.duplicate_count! += response.duplicate_count ?? 0;
        if (response.companions) {
          const previous = result.companions ?? { created: 0, unresolved: [], conflicts: [] };
          result.companions = {
            created: previous.created + response.companions.created,
            unresolved: [...new Set([...previous.unresolved, ...response.companions.unresolved])],
            conflicts: [...previous.conflicts, ...response.companions.conflicts],
          };
        }
        completed += batch.length;
        progress({ stage, completed, total: rows.length });
      } catch (error) {
        const tooLarge = isImportBodyLimitError(error);
        const status = (error as { response?: { status?: number } })?.response?.status;
        const projectChanged = isImportProjectChangedError(error);
        const rejected = tooLarge || projectChanged || [400, 401, 403, 404, 409, 422, 429].includes(status ?? 0);
        for (const row of batch) {
          if (stage === 'crops') outcomes[row.index].status = rejected ? 'not_sent' : 'unknown';
          else outcomes[row.index].companions = rejected ? 'not_sent' : 'unknown';
        }
        result.interrupted = { stage, kind: projectChanged ? 'project_changed' : tooLarge ? 'too_large'
          : isImportInProgressError(error) ? 'in_progress'
          : isCropLimitError(error) ? 'crop_limit'
            : error instanceof CropImportBatchError ? 'invalid_response' : 'request_failed' };
        return false;
      }
    }
    return true;
  };

  const candidates = (): IndexedRow[] => outcomes.filter(row => (
    row.status === 'created' || row.status === 'updated'
    || (row.status === 'skipped' && options.confirm_updates && speciesChanged)
  ) && hasCompanions(payload[row.index])).map(row => ({
    index: row.index, data: {
      crop_id: row.crop_id,
      ...Object.fromEntries(companionFields.filter(key => key in payload[row.index])
        .map(key => [key, payload[row.index][key]])),
    },
  }));
  if (!await run(core, 'crops')) {
    for (const row of candidates()) outcomes[row.index].companions = 'not_sent';
    return result;
  }
  const companions = candidates();
  for (const row of companions) outcomes[row.index].companions = 'not_sent';
  if (!await run(companions, 'companions')) return result;
  progress({ stage: 'finalize', completed: 0, total: 1 });
  try {
    result.attempted = true;
    const response = await cropAPI.importApply({ items: [], ...options, ...operation, phase: 'finalize' });
    validateReceipts(response.data, 0, true);
    progress({ stage: 'finalize', completed: 1, total: 1 });
  } catch (error) {
    result.interrupted = { stage: 'finalize', kind: isImportProjectChangedError(error) ? 'project_changed' : isImportBodyLimitError(error) ? 'too_large'
      : isImportInProgressError(error) ? 'in_progress'
        : error instanceof CropImportBatchError ? 'invalid_response' : 'request_failed' };
  }
  return result;
}
