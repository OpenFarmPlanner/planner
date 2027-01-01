import { cropAPI, publicCropAPI } from '../api/api';
import type { PublicCrop, PublicCropBatchImportRequest, PublicCropImportDecision, PublicCropSyncFieldChange } from '../api/types';
import {
  BATCH_IMPORT_REVIEW_REASON_KEYS,
  isOfficialNameCanonicalization,
  type BatchImportReviewReason,
  type CropLinkCandidate,
} from '../crops/importTargetPreselection';
import { isCropSpeciesPending } from '../crops/cropSpeciesPending';
import { getCropSpeciesLabel } from '../crops/cropHierarchy';
import { createNameCollator } from '../components/hierarchy/utils/hierarchyUtils';
import { buildSafeImportSyncChoices, isPullBlocked, splitSyncChoices } from '../crops/publicCropSync';
import { isEmptyPublicValue } from './components/publicCropLibrary/formatters';
import { loadImportEntryPreviews } from './importVarietyPreviews';
import type { Measurements } from '../utils/measurements';
import { splitRoundingDifferences } from '../crops/cropMeasurements';

export { BATCH_IMPORT_REVIEW_REASON_KEYS, isOfficialNameCanonicalization, type BatchImportReviewReason };

export const MAX_GROUP_VARIETIES = 500;
export const MAX_GROUP_ENTRIES = MAX_GROUP_VARIETIES + 1;
export const MAX_BATCH_ENTRIES = 2000;

export class BatchImportLimitError extends Error {}

export function isBatchImportParent(crop: PublicCrop | null | undefined): crop is PublicCrop {
  return Boolean(crop && !crop.variety?.trim() && !isCropSpeciesPending(crop));
}

export type BatchImportAction = 'link' | 'copy' | 'skip';

export interface BatchImportComparedField {
  field: string;
  localEmpty: boolean;
  pinnable: boolean;
  /** A linked import aligns the canonical name; it never counts as a replaced own value. */
  canonicalName: boolean;
}

export function toBatchImportComparedFields(
  changes: readonly Pick<PublicCropSyncFieldChange, 'field' | 'local_value' | 'pinnable' | 'pin_blocked_reason'>[],
  candidate?: CropLinkCandidate,
): BatchImportComparedField[] {
  return changes.map(change => ({
    field: change.field,
    localEmpty: isEmptyPublicValue(change.local_value),
    pinnable: change.pinnable === true,
    canonicalName: isOfficialNameCanonicalization(candidate, change),
  }));
}

const ownDifferences = (fields: readonly BatchImportComparedField[]) => fields.filter(field => !field.canonicalName);

export interface BatchImportEntry {
  crop: PublicCrop;
  candidates: CropLinkCandidate[];
  defaultDecision: PublicCropImportDecision | null;
  /** The safe one-time copy of the same target: differing project values stay, empty ones are filled. */
  copyDecision: PublicCropImportDecision | null;
  differences: number | null;
  comparedFields: BatchImportComparedField[];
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

async function previewEntry(
  crop: PublicCrop, checkProject: () => void, measurements: Measurements,
): Promise<BatchImportEntry> {
  const entry: BatchImportEntry = {
    crop, candidates: [], defaultDecision: null, copyDecision: null, differences: null, comparedFields: [],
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
  const { data } = await cropAPI.publicSyncPreview(candidate.id, crop.id);
  const { visible, rounding } = splitRoundingDifferences(data.changes, measurements);
  const preview = { ...data, changes: visible };
  const roundingFields = rounding.filter(change => !change.pinned && !isPullBlocked(change)).map(change => change.field);
  const choices = buildSafeImportSyncChoices(preview.changes, 'link');
  for (const change of preview.changes) {
    if (isOfficialNameCanonicalization(candidate, change)) {
      choices[change.field] = 'library';
    }
  }
  entry.comparedFields = toBatchImportComparedFields(preview.changes, candidate);
  entry.differences = ownDifferences(entry.comparedFields).length;
  if (!preview.crop_updated_at || preview.public_crop_id !== crop.id || preview.public_version !== crop.version) return entry;
  entry.targetSnapshot = { id: candidate.id, updatedAt: preview.crop_updated_at };
  if (preview.changes.some(change => !choices[change.field])) return entry;

  const { pullFields, pinFields } = splitSyncChoices(preview.changes, choices, { allowLocal: true });
  const defaultDecision: PublicCropImportDecision = {
    ...automaticLink(crop), target_id: candidate.id, expected_updated_at: preview.crop_updated_at,
    pull_fields: [...pullFields, ...roundingFields], pin_fields: pinFields,
  };
  const copyChoices = buildSafeImportSyncChoices(preview.changes, 'copy');
  // The one-time copy never writes a project value into the library, so "mine" fields are not pulled either.
  const copyPull = preview.changes.filter(change => copyChoices[change.field] === 'library').map(change => change.field);
  return {
    ...entry, defaultDecision,
    copyDecision: { ...oneTimeCopy(defaultDecision), pull_fields: copyPull, pin_fields: [] },
  };
}

/** Crops by displayed name, their varieties (after the crop itself) by variety name. */
function sortGroupsByDisplayedName(groups: PublicCrop[][], locale: string): void {
  const collator = createNameCollator(locale);
  for (const group of groups) {
    group.splice(1, group.length - 1, ...group.slice(1).sort((a, b) => collator.compare(a.variety ?? '', b.variety ?? '')));
  }
  groups.sort(([a], [b]) => collator.compare(getCropSpeciesLabel(a), getCropSpeciesLabel(b)));
}

export async function loadBatchImportPreview(
  parents: PublicCrop[], includeVarieties: boolean, checkProject: () => void, onProgress: (count: number) => void,
  measurements: Measurements, sortLocale?: string,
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
  if (sortLocale) sortGroupsByDisplayedName(groups, sortLocale);
  const entries = groups.flat();
  if (groups.some(group => group.length > MAX_GROUP_ENTRIES) || entries.length > MAX_BATCH_ENTRIES) {
    throw new BatchImportLimitError();
  }
  const previews = await loadImportEntryPreviews(entries, crop => previewEntry(crop, checkProject, measurements), checkProject, onProgress);
  return { id: Symbol(), groups: groups.map(group => group.map(crop => previews.get(crop.id)!)), unavailable };
}

export interface BatchImportBasis {
  previewId: symbol;
  baseVersion: number;
  target: { id: number; updatedAt: string } | null;
}

/** The target and values a row was resolved with ("Prüfen") or given ("Werte auswählen"). */
export type BatchImportSelection =
  | { origin: 'review'; basis: BatchImportBasis; mode: 'auto' | 'new' }
  | {
    origin: 'review' | 'values';
    basis: BatchImportBasis;
    mode?: undefined;
    fields: BatchImportComparedField[];
    /** The fields taking the library value; every other field keeps the project value. */
    libraryFields: string[];
  };

/** A row's own choices: its action and its values are stored, and changed, independently. */
export interface BatchImportChoice {
  action?: { value: BatchImportAction; basis?: BatchImportBasis };
  selection?: BatchImportSelection;
  reviewAgain?: boolean;
}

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
  /** The values were chosen through "Werte auswählen" and no longer follow the preselection. */
  ownValues: boolean;
  /** The row was resolved through "Prüfen". */
  reviewed: boolean;
  /** The values of the existing target can be chosen: something differs, or an own choice exists. */
  valuesSelectable: boolean;
  parentBlocked: boolean;
}

function basisFor(entry: BatchImportEntry, previewId: symbol): BatchImportBasis | undefined {
  const decision = entry.defaultDecision;
  if (!decision) return undefined;
  return {
    previewId,
    baseVersion: entry.crop.version,
    target: decision.target_id ? entry.targetSnapshot ?? null : null,
  };
}

/** The row selection: it changes the action and never the values. */
export function withRowAction(
  choice: BatchImportChoice | undefined, entry: BatchImportEntry, action: BatchImportAction, previewId: symbol,
): BatchImportChoice {
  return {
    selection: choice?.selection,
    reviewAgain: choice?.selection ? choice.reviewAgain : undefined,
    action: { value: action, basis: basisFor(entry, previewId) },
  };
}

export interface BatchImportValues {
  target: { id: number; updatedAt: string };
  publicVersion: number;
  fields: BatchImportComparedField[];
  libraryFields: string[];
}

/** "Werte auswählen": it changes the values and never the action. */
export function withValueSelection(
  choice: BatchImportChoice | undefined, values: BatchImportValues, action: BatchImportAction, previewId: symbol,
): BatchImportChoice {
  // A linked import always aligns the canonical name, so its comparison cannot decide the one-time value.
  const previous = choice?.selection && !choice.selection.mode ? choice.selection.libraryFields : [];
  const libraryFields = action === 'link'
    ? [
      ...values.libraryFields.filter(field => !values.fields.some(item => item.field === field && item.canonicalName)),
      ...values.fields.filter(item => item.canonicalName && previous.includes(item.field)).map(item => item.field),
    ]
    : values.libraryFields;
  return {
    action: choice?.action,
    selection: {
      origin: 'values',
      basis: { previewId, baseVersion: values.publicVersion, target: values.target },
      fields: values.fields,
      libraryFields,
    },
  };
}

/** "Auf Vorauswahl zurücksetzen": null when the row has no choice of its own left. */
export function withoutValueSelection(choice: BatchImportChoice): BatchImportChoice | null {
  return choice.action ? { action: choice.action } : null;
}

/** "Prüfen": target, action and values are decided together. */
export function withReview(
  decision: PublicCropImportDecision, fields: BatchImportComparedField[], previewId: symbol,
): BatchImportChoice {
  const basis: BatchImportBasis = {
    previewId,
    baseVersion: decision.base_version,
    target: decision.target_id
      ? { id: decision.target_id, updatedAt: decision.expected_updated_at ?? '' }
      : null,
  };
  const linked = decision.link_to_library;
  return {
    action: { value: linked ? 'link' : 'copy', basis },
    selection: basis.target
      ? {
        origin: 'review', basis, fields,
        libraryFields: (decision.pull_fields ?? []).filter(field => (
          !linked || !fields.some(item => item.field === field && item.canonicalName)
        )),
      }
      : { origin: 'review', basis, mode: decision.mode ?? 'auto' },
  };
}

function decisionForSelection(
  publicCropId: number, selection: BatchImportSelection, action: 'link' | 'copy',
): PublicCropImportDecision {
  const link = action === 'link';
  const decision = { public_crop_id: publicCropId, base_version: selection.basis.baseVersion, link_to_library: link };
  const { target } = selection.basis;
  if (selection.mode || !target) return { ...decision, mode: selection.mode };
  const pulled = selection.fields.filter(item => selection.libraryFields.includes(item.field) || (link && item.canonicalName));
  return {
    ...decision,
    target_id: target.id,
    expected_updated_at: target.updatedAt,
    pull_fields: pulled.map(item => item.field),
    // A kept value that cannot be pinned is named in neither list, so the project value stays.
    pin_fields: link ? selection.fields.filter(item => !pulled.includes(item) && item.pinnable).map(item => item.field) : [],
    push_fields: [],
  };
}

/** The batch default's rule: a linked import never keeps a value that cannot be pinned. */
function keepsUnpinnableValue(selection: BatchImportSelection, action: 'link' | 'copy'): boolean {
  if (action !== 'link' || selection.mode) return false;
  return ownDifferences(selection.fields).some(item => (
    !item.pinnable && !item.localEmpty && !selection.libraryFields.includes(item.field)
  ));
}

function describeValueResult(
  fields: readonly BatchImportComparedField[],
  decision: PublicCropImportDecision | null,
): BatchImportValueResult | null {
  const differing = ownDifferences(fields);
  if (!decision?.target_id || !differing.length) return null;
  const pulled = new Set(decision.pull_fields);
  const result = { filled: 0, kept: 0, replaced: 0 };
  for (const { field, localEmpty } of differing) {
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

function isCurrent(
  basis: BatchImportBasis, mode: 'auto' | 'new' | undefined, entry: BatchImportEntry, previewId: symbol,
): boolean {
  if (basis.previewId === previewId) return true;
  if (basis.baseVersion !== entry.crop.version) return false;
  if (!basis.target) return mode !== 'new' && entry.candidates.length === 0;
  return entry.targetSnapshot?.id === basis.target.id && entry.targetSnapshot.updatedAt === basis.target.updatedAt;
}

function planEntry(
  entry: BatchImportEntry, choice: BatchImportChoice | undefined, previewId: symbol, defaultAction: BatchImportAction,
): BatchImportRow {
  const linked = entry.crop.project_import_status;
  const ownAction = choice?.action?.value;
  const action = ownAction ?? defaultAction;
  const selection = choice?.selection;
  const basis = selection?.basis ?? choice?.action?.basis;
  const stale = Boolean(
    choice?.reviewAgain || (basis && !isCurrent(basis, selection?.mode, entry, previewId)),
  );
  const mode = action === 'copy' ? 'copy' as const : 'link' as const;
  const candidateDecision = selection
    ? decisionForSelection(entry.crop.id, selection, mode)
    : mode === 'copy' ? entry.copyDecision : entry.defaultDecision;
  const unlinkable = Boolean(selection && keepsUnpinnableValue(selection, mode));
  let status: RowStatus;
  if (linked) status = linked.is_up_to_date ? 'alreadyLinked' : 'linkedUpdate';
  else if (ownAction === 'skip' || (!ownAction && action === 'skip' && (selection || entry.defaultDecision))) status = 'skipped';
  else status = !stale && !unlinkable && action !== 'skip' && candidateDecision ? 'ready' : 'needsReview';
  const ready = status === 'ready' ? candidateDecision : null;
  const fields = selection
    ? (selection.mode ? [] : selection.fields)
    : ready?.target_id && entry.targetSnapshot?.id === ready.target_id ? entry.comparedFields : [];
  const ownValues = Boolean(ready && selection?.origin === 'values');
  const reviewed = Boolean(ready && selection?.origin === 'review');
  return {
    ...entry, status, decision: ready, parentBlocked: false, ownValues, reviewed,
    // The comparison opens with what applies now; a skipped row or default starts with linking.
    reviewDecision: ready ?? candidateDecision ?? entry.defaultDecision,
    // "Prüfen" already answered which crop is meant; what is left is the value conflict.
    reviewReason: unlinkable ? null : resolveReviewReason(entry.candidates, status),
    action: ready ? (ready.link_to_library ? 'link' : 'copy') : status === 'skipped' ? 'skip' : null,
    valueResult: describeValueResult(fields, ready),
    valuesSelectable: Boolean(ready?.target_id && !reviewed && (ownValues || ownDifferences(fields).length)),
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
      if (parentAvailable || row.status === 'alreadyLinked' || row.status === 'linkedUpdate') {
        return row;
      }
      return {
        ...row, decision: null, parentBlocked: true, action: null, valueResult: null, reviewReason: null,
        ownValues: false, reviewed: false, valuesSelectable: false,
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

export type BatchImportSection = 'needsDecision' | 'ready' | 'alreadyLinked';

/** Where a general crop and its varieties are listed. */
export function batchImportSection(group: readonly BatchImportRow[]): BatchImportSection {
  if (group.some(row => row.status === 'needsReview')) return 'needsDecision';
  if (group.every(row => row.status === 'alreadyLinked' || row.status === 'linkedUpdate')) return 'alreadyLinked';
  return 'ready';
}

/** A variety whose own entry, not its general crop, waits for a decision. */
export const needsOwnReview = (row: BatchImportRow): boolean => row.status === 'needsReview' && !row.parentBlocked;
