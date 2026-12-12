import type { TFunction } from 'i18next';
import type {
  Crop,
  PublicCrop,
  PublicCropFieldProvenance,
  PublicCropProposedProvenance,
  PublicCropProvenanceSourceKind,
  PublishInlineFieldUpdates,
} from '../api/types';
import { isEmptyPublicValue } from './components/publicCropLibrary/formatters';
import {
  CURATABLE_PROVENANCE_GROUPS,
  isSafeHttpUrl,
  provenanceGroupKeyForField,
} from './provenanceGroups';

/** Contributor-selectable source kinds, ordered to match the crop-library taxonomy (#2579). */
export const CONTRIBUTOR_SOURCE_KINDS: readonly PublicCropProvenanceSourceKind[] = [
  'reference',
  'extension',
  'seed_supplier',
  'community',
  'trial',
  'other',
];

export const SOURCE_TITLE_MAX_LENGTH = 200;
export const SOURCE_URL_MAX_LENGTH = 500;
export const SOURCE_NOTE_MAX_LENGTH = 300;
export const SOURCE_SCOPE_MAX_LENGTH = 300;

/** One optional source + context draft entered by a contributor. */
export interface ContributorSourceDraft {
  kind: PublicCropProvenanceSourceKind;
  title: string;
  url: string;
  note: string;
  scope: string;
}

/**
 * Contribution-level optional source plus optional per-field-group overrides
 * (#2579). Stored on the backend per field group in `proposed_provenance`.
 */
export interface ContributorSourcesState {
  defaultSource: ContributorSourceDraft;
  groupOverrides: Record<string, ContributorSourceDraft>;
}

/** One contributed field group eligible to carry contributor provenance. */
export interface ContributedProvenanceGroup {
  key: string;
  fields: string[];
}

export const EMPTY_CONTRIBUTOR_SOURCE: ContributorSourceDraft = {
  kind: 'community',
  title: '',
  url: '',
  note: '',
  scope: '',
};

export function createEmptyContributorSourcesState(): ContributorSourcesState {
  return {
    defaultSource: { ...EMPTY_CONTRIBUTOR_SOURCE },
    groupOverrides: {},
  };
}

export function isContributorSourceEmpty(draft: ContributorSourceDraft | undefined): boolean {
  if (!draft) return true;
  return (
    draft.title.trim() === ''
    && draft.url.trim() === ''
    && draft.note.trim() === ''
    && draft.scope.trim() === ''
  );
}

export function hasAnyContributorSource(state: ContributorSourcesState): boolean {
  if (!isContributorSourceEmpty(state.defaultSource)) return true;
  return Object.values(state.groupOverrides).some((draft) => !isContributorSourceEmpty(draft));
}

export function countActiveContributorSources(state: ContributorSourcesState): number {
  let count = isContributorSourceEmpty(state.defaultSource) ? 0 : 1;
  for (const draft of Object.values(state.groupOverrides)) {
    if (!isContributorSourceEmpty(draft)) count += 1;
  }
  return count;
}

export function validateContributorSource(
  draft: ContributorSourceDraft | undefined,
  t: TFunction<['crops', 'common']> | TFunction<'crops'>,
): string | null {
  if (!draft || isContributorSourceEmpty(draft)) return null;
  const title = draft.title.trim();
  const url = draft.url.trim();
  const note = draft.note.trim();
  if (!title && (url || note)) {
    return t('library.provenance.dialog.sourceTitleRequired');
  }
  if (url && !isSafeHttpUrl(url)) {
    return t('library.provenance.dialog.sourceUrlInvalid');
  }
  return null;
}

export interface ContributorSourcesValidation {
  valid: boolean;
  defaultError: string | null;
  groupErrors: Record<string, string>;
}

export function validateContributorSourcesState(
  state: ContributorSourcesState,
  groups: readonly ContributedProvenanceGroup[],
  t: TFunction<['crops', 'common']> | TFunction<'crops'>,
): ContributorSourcesValidation {
  const defaultError = validateContributorSource(state.defaultSource, t);
  const groupErrors: Record<string, string> = {};
  const validKeys = new Set(groups.map((group) => group.key));
  for (const [groupKey, draft] of Object.entries(state.groupOverrides)) {
    if (!validKeys.has(groupKey)) continue;
    const error = validateContributorSource(draft, t);
    if (error) groupErrors[groupKey] = error;
  }
  return {
    valid: defaultError === null && Object.keys(groupErrors).length === 0,
    defaultError,
    groupErrors,
  };
}

function draftToProposedProvenance(draft: ContributorSourceDraft | undefined): PublicCropProposedProvenance | null {
  if (!draft || isContributorSourceEmpty(draft)) return null;
  const title = draft.title.trim();
  const url = draft.url.trim();
  const note = draft.note.trim();
  const scope = draft.scope.trim();
  const sources = title
    ? [{
      title,
      url,
      kind: draft.kind,
      note,
    }]
    : [];
  if (sources.length === 0 && !scope) return null;
  return { sources, scope };
}

/**
 * Expands the contributor's default source and per-group overrides into the
 * per-field-group `proposed_provenance` map expected by the backend. Returns
 * `undefined` when no source or scope was entered so unsourced contributions
 * send no extra payload.
 */
export function buildContributorProposedProvenance(
  state: ContributorSourcesState,
  groups: readonly ContributedProvenanceGroup[],
): Record<string, PublicCropProposedProvenance> | undefined {
  const defaultEntry = draftToProposedProvenance(state.defaultSource);
  const result: Record<string, PublicCropProposedProvenance> = {};
  for (const group of groups) {
    const hasOverride = Object.prototype.hasOwnProperty.call(state.groupOverrides, group.key);
    const entry = hasOverride
      ? draftToProposedProvenance(state.groupOverrides[group.key])
      : defaultEntry;
    if (entry) {
      result[group.key] = {
        sources: entry.sources.map((src) => ({ ...src })),
        scope: entry.scope,
      };
    }
  }
  return Object.keys(result).length > 0 ? result : undefined;
}

const VARIETY_ONLY_PROVENANCE_FIELDS = new Set(['seed_type']);

/** Resolves the ordered provenance groups populated on a project crop (plus inline publish edits). */
export function contributedGroupsForCrop(
  crop: Crop | undefined,
  inlineUpdates?: PublishInlineFieldUpdates,
  options?: { publishAsGeneral?: boolean },
): ContributedProvenanceGroup[] {
  if (!crop) return [];
  const publishAsGeneral = options?.publishAsGeneral ?? !(crop.variety ?? '').trim();
  const effective = crop.effective_values as Record<string, unknown> | undefined;
  const row = crop as unknown as Record<string, unknown>;
  const updates = (inlineUpdates ?? {}) as Record<string, unknown>;
  const result: ContributedProvenanceGroup[] = [];
  for (const descriptor of CURATABLE_PROVENANCE_GROUPS) {
    const populated = descriptor.fields.some((field) => {
      const key = String(field);
      if (publishAsGeneral && VARIETY_ONLY_PROVENANCE_FIELDS.has(key)) {
        return false;
      }
      const value = key in updates
        ? updates[key]
        : (!isEmptyPublicValue(row[key]) ? row[key] : effective?.[key]);
      return !isEmptyPublicValue(value);
    });
    if (populated) {
      result.push({ key: descriptor.key, fields: descriptor.fields.map(String) });
    }
  }
  return result;
}

/** Maps a list of pushed sync/link fields to their ordered canonical provenance groups. */
export function contributedGroupsForFields(fields: readonly string[]): ContributedProvenanceGroup[] {
  if (fields.length === 0) return [];
  const requestedGroups = new Set(fields.map((field) => provenanceGroupKeyForField(field)));
  const result: ContributedProvenanceGroup[] = [];
  const seen = new Set<string>();
  for (const descriptor of CURATABLE_PROVENANCE_GROUPS) {
    if (requestedGroups.has(descriptor.key)) {
      result.push({ key: descriptor.key, fields: descriptor.fields.map(String) });
      seen.add(descriptor.key);
    }
  }
  for (const field of fields) {
    const groupKey = provenanceGroupKeyForField(field);
    if (!seen.has(groupKey)) {
      seen.add(groupKey);
      result.push({ key: groupKey, fields: [field] });
    }
  }
  return result;
}

export interface SummarizedProposalSource {
  title: string;
  url: string;
  kind?: PublicCropProvenanceSourceKind;
  note?: string;
  scope: string;
  groups: string[];
}

/**
 * Deduplicates per-group `proposed_provenance` entries into concise source
 * summaries for moderation queue and recent-live feed rows (#2579).
 */
export function summarizeProposedProvenance(
  provenanceMap: Record<string, PublicCropFieldProvenance | PublicCropProposedProvenance> | null | undefined,
): SummarizedProposalSource[] {
  if (!provenanceMap) return [];
  const bySignature = new Map<string, SummarizedProposalSource>();
  for (const [groupKey, entry] of Object.entries(provenanceMap)) {
    if (!entry) continue;
    const scope = (entry.scope ?? '').trim();
    const sources = entry.sources ?? [];
    if (sources.length === 0 && scope) {
      const signature = `scope::${scope}`;
      const existing = bySignature.get(signature);
      if (existing) {
        if (!existing.groups.includes(groupKey)) existing.groups.push(groupKey);
      } else {
        bySignature.set(signature, { title: '', url: '', scope, groups: [groupKey] });
      }
      continue;
    }
    for (const source of sources) {
      const title = (source.title ?? '').trim();
      const url = (source.url ?? '').trim();
      const note = (source.note ?? '').trim();
      if (!title && !url) continue;
      const signature = `${title}\u0000${url}\u0000${source.kind ?? ''}\u0000${note}\u0000${scope}`;
      const existing = bySignature.get(signature);
      if (existing) {
        if (!existing.groups.includes(groupKey)) existing.groups.push(groupKey);
      } else {
        bySignature.set(signature, {
          title,
          url,
          kind: source.kind,
          note: note || undefined,
          scope,
          groups: [groupKey],
        });
      }
    }
  }
  return [...bySignature.values()];
}

export function provenanceGroupFieldsForKey(groupKey: string): readonly (keyof PublicCrop)[] {
  const match = CURATABLE_PROVENANCE_GROUPS.find((descriptor) => descriptor.key === groupKey);
  return match ? match.fields : [groupKey as keyof PublicCrop];
}
