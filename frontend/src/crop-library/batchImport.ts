import { cropAPI, publicCropAPI } from '../api/api';
import type { PublicCrop, PublicCropBatchImportRequest, PublicCropImportDecision, PublicCropSyncFieldChange } from '../api/types';
import type { CropLinkCandidate } from '../crops/importTargetPreselection';
import { isCropSpeciesPending } from '../crops/cropSpeciesPending';
import { buildSafeImportSyncChoices, splitSyncChoices } from '../crops/publicCropSync';
import { isEmptyPublicValue } from './components/publicCropLibrary/formatters';
import { loadImportEntryPreviews } from './importVarietyPreviews';

export const MAX_GROUP_VARIETIES = 500;
export const MAX_GROUP_ENTRIES = MAX_GROUP_VARIETIES + 1;
export const MAX_BATCH_ENTRIES = 2000;

export class BatchImportLimitError extends Error {}

export function isBatchImportParent(crop: PublicCrop | null | undefined): crop is PublicCrop {
  return Boolean(crop && !crop.variety?.trim() && !isCropSpeciesPending(crop));
}

export type BatchImportAction = 'link' | 'copy' | 'skip';

export type BatchImportReviewReason = 'synonym' | 'ambiguousName' | 'multipleMatches';

export const BATCH_IMPORT_REVIEW_REASON_KEYS: Record<BatchImportReviewReason, string> = {
  synonym: 'library.batchImport.reviewReason.synonym',
  ambiguousName: 'library.batchImport.reviewReason.ambiguousName',
  multipleMatches: 'library.batchImport.reviewReason.multipleMatches',
};

export interface BatchImportChangedField {
  field: string;
  localEmpty: boolean;
}

export function isOfficialNameCanonicalization(
  candidate: CropLinkCandidate | undefined,
  change: Pick<PublicCropSyncFieldChange, 'field' | 'pinnable' | 'pin_blocked_reason'>,
): boolean {
  return Boolean(
    candidate?.match_type === 'official_name'
    && change.field === 'name'
    && !change.pinnable
    && change.pin_blocked_reason === 'identity',
  );
}

export function toBatchImportChangedFields(
  changes: readonly Pick<PublicCropSyncFieldChange, 'field' | 'local_value' | 'pinnable' | 'pin_blocked_reason'>[],
  candidate?: CropLinkCandidate,
): BatchImportChangedField[] {
  return changes
    .filter(change => !isOfficialNameCanonicalization(candidate, change))
    .map(change => ({ field: change.field, localEmpty: isEmptyPublicValue(change.local_value) }));
}

export interface BatchImportEntry {
  crop: PublicCrop;
  candidates: CropLinkCandidate[];
  defaultDecision: PublicCropImportDecision | null;
  /** The safe one-time copy of the same target: differing project values stay, empty ones are filled. */
  copyDecision: PublicCropImportDecision | null;
  differences: number | null;
  changedFields: BatchImportChangedField[];
  targetSnapshot?: { id: number; updatedAt: string };
}

export interface BatchImportPreview {
  id: symbol;
  groups: BatchImportEntry[][];
  unavailable: PublicCrop[];
}

const automaticLink = (crop: PublicCrop): PublicCropImportDecision => ({
  public_crop_id: crop.id, base_version: crop.version, link_to_library: true,
});

const oneTimeCopy = (decision: PublicCropImportDecision): PublicCropImportDecision => ({
  ...decision, link_to_library: false,
});

function isUnambiguousBatchCandidate(
  candidate: CropLinkCandidate | undefined,
): candidate is CropLinkCandidate & { id: number } {
  return Boolean(
    candidate
    && candidate.id
    && !candidate.source_public_crop
    && (candidate.species_match || candidate.match_type === 'official_name'),
  );
}

async function previewEntry(crop: PublicCrop, checkProject: () => void): Promise<BatchImportEntry> {
  const entry: BatchImportEntry = {
    crop, candidates: [], defaultDecision: null, copyDecision: null, differences: null, changedFields: [],
  };
  if (crop.project_import_status) return entry;

  const { data: { candidates } } = await publicCropAPI.importPreview(crop.id);
  entry.candidates = candidates;
  if (candidates.length === 0) {
    return { ...entry, defaultDecision: automaticLink(crop), copyDecision: oneTimeCopy(automaticLink(crop)) };
  }

  const [candidate] = candidates;
  if (candidates.length !== 1 || !isUnambiguousBatchCandidate(candidate)) return entry;

  checkProject();
  const { data: preview } = await cropAPI.publicSyncPreview(candidate.id, crop.id);
  const choices = buildSafeImportSyncChoices(preview.changes, 'link');
  for (const change of preview.changes) {
    if (isOfficialNameCanonicalization(candidate, change)) {
      choices[change.field] = 'library';
    }
  }
  const changedFields = toBatchImportChangedFields(preview.changes, candidate);
  entry.differences = changedFields.length;
  entry.changedFields = changedFields;
  if (!preview.crop_updated_at || preview.public_crop_id !== crop.id || preview.public_version !== crop.version) return entry;
  entry.targetSnapshot = { id: candidate.id, updatedAt: preview.crop_updated_at };
  if (preview.changes.some(change => !choices[change.field])) return entry;

  const { pullFields, pinFields } = splitSyncChoices(preview.changes, choices, { allowLocal: true });
  const defaultDecision: PublicCropImportDecision = {
    ...automaticLink(crop), target_id: candidate.id, expected_updated_at: preview.crop_updated_at,
    pull_fields: pullFields, pin_fields: pinFields,
  };
  const copyChoices = buildSafeImportSyncChoices(preview.changes, 'copy');
  // The one-time copy never writes a project value into the library, so "mine" fields are not pulled either.
  const copyPull = preview.changes.filter(change => copyChoices[change.field] === 'library').map(change => change.field);
  return {
    ...entry, defaultDecision,
    copyDecision: { ...oneTimeCopy(defaultDecision), pull_fields: copyPull, pin_fields: [] },
  };
}

export async function loadBatchImportPreview(
  parents: PublicCrop[], includeVarieties: boolean, checkProject: () => void, onProgress: (count: number) => void,
): Promise<BatchImportPreview> {
  checkProject();
  const { results } = await publicCropAPI.listAll();
  checkProject();
  const byId = new Map(results.map(crop => [crop.id, crop]));
  const varieties = new Map<number, PublicCrop[]>();
  if (includeVarieties) {
    for (const crop of byId.values()) {
      if (!crop.variety?.trim() || !crop.crop_species || isCropSpeciesPending(crop)) continue;
      const group = varieties.get(crop.crop_species) ?? [];
      group.push(crop);
      varieties.set(crop.crop_species, group);
    }
  }
  const groups: PublicCrop[][] = [];
  const unavailable: PublicCrop[] = [];
  for (const selected of parents) {
    const parent = byId.get(selected.id);
    if (!isBatchImportParent(parent)) {
      unavailable.push(selected);
      continue;
    }
    groups.push([parent, ...(parent.crop_species ? varieties.get(parent.crop_species) ?? [] : [])]);
  }
  const entries = groups.flat();
  if (groups.some(group => group.length > MAX_GROUP_ENTRIES) || entries.length > MAX_BATCH_ENTRIES) {
    throw new BatchImportLimitError();
  }
  const previews = await loadImportEntryPreviews(entries, crop => previewEntry(crop, checkProject), checkProject, onProgress);
  return { id: Symbol(), groups: groups.map(group => group.map(crop => previews.get(crop.id)!)), unavailable };
}

export type BatchImportChoice = {
  decision: PublicCropImportDecision;
  previewId: symbol;
  changedFields?: BatchImportChangedField[];
  reviewAgain?: boolean;
} | null;

type RowStatus = 'ready' | 'needsReview' | 'skipped' | 'alreadyLinked' | 'linkedUpdate';

/** What the import does to the values of an existing project crop. */
export interface BatchImportValueResult {
  filled: number;
  kept: number;
  replaced: number;
}

export interface BatchImportRow extends BatchImportEntry {
  status: RowStatus;
  /** The action that applies now: null while a decision is missing, for linked rows and blocked varieties. */
  action: BatchImportAction | null;
  decision: PublicCropImportDecision | null;
  reviewDecision: PublicCropImportDecision | null;
  reviewReason: BatchImportReviewReason | null;
  valueResult: BatchImportValueResult | null;
  parentBlocked: boolean;
}

/** An entry without a possible match in the project: its action is a plain per-row selection. */
export const isNewBatchEntry = (entry: Pick<BatchImportEntry, 'crop' | 'candidates'>): boolean =>
  !entry.crop.project_import_status && entry.candidates.length === 0;

/** A single preselected existing match without differing values: its action is chosen directly in the row. */
export const isIdenticalBatchMatch = (
  entry: Pick<BatchImportEntry, 'crop' | 'candidates' | 'defaultDecision' | 'copyDecision' | 'differences'>,
): boolean =>
  !entry.crop.project_import_status
  && entry.candidates.length === 1
  && entry.differences === 0
  && Boolean(entry.defaultDecision?.target_id && entry.copyDecision?.target_id);

/** The choice a row selection stores; the decision is built from the entry, never from the dialog. */
export function choiceForAction(
  entry: BatchImportEntry, action: BatchImportAction, previewId: symbol,
): BatchImportChoice | undefined {
  if (action === 'skip') return null;
  const decision = action === 'copy' ? entry.copyDecision : entry.defaultDecision;
  return decision ? { decision, previewId } : undefined;
}

function describeValueResult(
  changedFields: readonly BatchImportChangedField[],
  decision: PublicCropImportDecision | null,
): BatchImportValueResult | null {
  if (!decision?.target_id || !changedFields.length) return null;
  const pulled = new Set(decision.pull_fields);
  const result = { filled: 0, kept: 0, replaced: 0 };
  for (const { field, localEmpty } of changedFields) {
    if (!pulled.has(field)) result.kept += 1;
    else if (localEmpty) result.filled += 1;
    else result.replaced += 1;
  }
  return result;
}

function resolveReviewReason(
  candidates: readonly CropLinkCandidate[],
  status: RowStatus,
): BatchImportReviewReason | null {
  if (status !== 'needsReview') return null;
  if (!candidates.some(candidate => !candidate.source_public_crop)) return null;
  if (candidates.length > 1) return 'multipleMatches';
  const [candidate] = candidates;
  if (!candidate || candidate.species_match || candidate.match_type === 'official_name') return null;
  if (candidate.match_type === 'ambiguous_name') return 'ambiguousName';
  if (candidate.match_type === 'alias') return 'synonym';
  return null;
}

function isCurrentReview(entry: BatchImportEntry, choice: NonNullable<BatchImportChoice>, previewId: symbol): boolean {
  const { decision } = choice;
  if (choice.reviewAgain) return false;
  if (choice.previewId === previewId) return true;
  if (decision.base_version !== entry.crop.version) return false;
  if (!decision.target_id) return decision.mode !== 'new' && entry.candidates.length === 0;
  return entry.targetSnapshot?.id === decision.target_id
    && entry.targetSnapshot.updatedAt === decision.expected_updated_at;
}

function planEntry(
  entry: BatchImportEntry, choice: BatchImportChoice | undefined, previewId: symbol, defaultAction: BatchImportAction,
): BatchImportRow {
  const linked = entry.crop.project_import_status;
  const defaultDecision = defaultAction === 'copy' ? entry.copyDecision : entry.defaultDecision;
  // The comparison opens with what applies now; a skipped row or default starts with linking.
  const reviewDecision = choice === null ? entry.defaultDecision : choice?.decision ?? defaultDecision ?? entry.defaultDecision;
  const decision = choice ? (isCurrentReview(entry, choice, previewId) ? choice.decision : null)
    : choice === null || defaultAction === 'skip' ? null : defaultDecision;
  let status: RowStatus;
  if (linked) status = linked.is_up_to_date ? 'alreadyLinked' : 'linkedUpdate';
  else if (choice === null || (defaultAction === 'skip' && choice === undefined && entry.defaultDecision)) status = 'skipped';
  else status = decision ? 'ready' : 'needsReview';
  const ready = status === 'ready' ? decision : null;
  const changedFields = ready?.target_id
    ? (choice && ready === choice.decision && choice.changedFields !== undefined
      ? choice.changedFields
      : entry.targetSnapshot?.id === ready.target_id ? entry.changedFields : [])
    : [];
  return {
    ...entry, status, decision: ready, reviewDecision, parentBlocked: false,
    reviewReason: resolveReviewReason(entry.candidates, status),
    action: ready ? (ready.link_to_library ? 'link' : 'copy') : status === 'skipped' ? 'skip' : null,
    valueResult: describeValueResult(changedFields, ready),
  };
}

export function buildBatchImportPlan(
  preview: BatchImportPreview, choices: ReadonlyMap<number, BatchImportChoice>, defaultAction: BatchImportAction,
) {
  const groups: PublicCropBatchImportRequest['groups'] = [];
  const skipped = preview.unavailable.map(crop => crop.id);
  let ready = 0;
  let needsReview = 0;
  const rows = preview.groups.map(group => {
    const [parent, ...varieties] = group.map(entry => planEntry(entry, choices.get(entry.crop.id), preview.id, defaultAction));
    const parentAvailable = Boolean(parent.decision || parent.crop.project_import_status);
    const children = varieties.map(row => {
      if (parentAvailable || row.status === 'alreadyLinked' || row.status === 'linkedUpdate' || row.status === 'skipped') {
        return row;
      }
      return {
        ...row, decision: null, parentBlocked: true, action: null, valueResult: null, reviewReason: null,
        status: parent.status === 'needsReview' ? 'needsReview' as const : 'skipped' as const,
      };
    });
    const groupRows = [parent, ...children];
    for (const row of groupRows) {
      if (row.status === 'ready') ready += 1;
      else if (row.status === 'needsReview') needsReview += 1;
      else skipped.push(row.crop.id);
    }

    const decisions = children.flatMap(row => row.decision ? [row.decision] : []);
    if (parent.decision || (parentAvailable && decisions.length)) {
      // The request needs a parent decision even if the service will leave its existing link alone.
      groups.push({
        parent_id: parent.crop.id,
        decisions: [parent.decision ?? automaticLink(parent.crop), ...decisions],
      });
    }
    return groupRows;
  });
  return { groups, rows, skipped, ready, needsReview };
}
