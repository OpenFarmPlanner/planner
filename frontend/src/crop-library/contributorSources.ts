import type { TFunction } from 'i18next';
import type {
  Crop,
  PublicCrop,
  PublicCropFieldProvenance,
  PublicCropProposedProvenance,
  PublicCropProvenanceSourceKind,
  PublishInlineFieldUpdates,
} from '../api/types';
import { defaultGrowthDurationType, GROWTH_DURATION_FIELDS } from '../crops/growthDurations';
import { isEmptyPublicValue } from './components/publicCropLibrary/formatters';
import {
  CURATABLE_PROVENANCE_GROUPS,
  isSafeHttpUrl,
  provenanceGroupKeyForField,
} from './provenanceGroups';

/**
 * Source kinds a contributor can pick (#2629). `extension` and `trial` stay
 * valid stored kinds and moderator choices, but are no longer offered here.
 */
export type ContributorSourceKind = Extract<
  PublicCropProvenanceSourceKind,
  'community' | 'reference' | 'seed_supplier' | 'other'
>;

export const CONTRIBUTOR_SOURCE_KINDS: readonly ContributorSourceKind[] = [
  'community',
  'reference',
  'seed_supplier',
  'other',
];

/** Kinds that cite something outside the contributor's own work and so may carry a link. */
export function contributorSourceKindAllowsLink(kind: ContributorSourceKind | null): boolean {
  return kind !== null && kind !== 'community';
}

export const SOURCE_TITLE_MAX_LENGTH = 200;
export const SOURCE_URL_MAX_LENGTH = 500;

/** One optional source entered by a contributor: a kind, optionally with a description and a link. */
export interface ContributorSourceDraft {
  kind: ContributorSourceKind | null;
  title: string;
  url: string;
}

/**
 * The contributor's optional source (#2629): one source for every contributed
 * field group and, optionally, one more block that replaces it for the
 * selected groups. Stored per field group in `proposed_provenance` (#2418).
 */
export interface ContributorSourcesState {
  defaultSource: ContributorSourceDraft;
  /** The "source for specific values" block; `null` while it has not been added. */
  specificSource: ContributorSourceDraft | null;
  specificGroupKeys: string[];
}

/** One contributed field group eligible to carry contributor provenance. */
export interface ContributedProvenanceGroup {
  key: string;
  fields: string[];
}

export const EMPTY_CONTRIBUTOR_SOURCE: ContributorSourceDraft = {
  kind: null,
  title: '',
  url: '',
};

export function createEmptyContributorSourcesState(): ContributorSourcesState {
  return {
    defaultSource: { ...EMPTY_CONTRIBUTOR_SOURCE },
    specificSource: null,
    specificGroupKeys: [],
  };
}

/** A kind alone is a source; so is a link or a description alone. */
export function isContributorSourceEmpty(draft: ContributorSourceDraft | null | undefined): boolean {
  if (!draft) return true;
  return draft.kind === null && draft.title.trim() === '' && draft.url.trim() === '';
}

export function hasAnyContributorSource(state: ContributorSourcesState): boolean {
  return !isContributorSourceEmpty(state.defaultSource) || !isContributorSourceEmpty(state.specificSource);
}

export function countActiveContributorSources(state: ContributorSourcesState): number {
  return (isContributorSourceEmpty(state.defaultSource) ? 0 : 1)
    + (isContributorSourceEmpty(state.specificSource) ? 0 : 1);
}

/** Whether a source kind is selected anywhere, which is what makes a missing public name matter. */
export function hasSelectedContributorSourceKind(state: ContributorSourcesState): boolean {
  return state.defaultSource.kind !== null || Boolean(state.specificSource?.kind);
}

type Translate = TFunction<['crops', 'common']> | TFunction<'crops'>;

export function validateContributorSource(
  draft: ContributorSourceDraft | null | undefined,
  t: Translate,
): string | null {
  const url = draft?.url.trim() ?? '';
  return url && !isSafeHttpUrl(url) ? t('library.provenance.dialog.sourceUrlInvalid') : null;
}

export interface ContributorSourcesValidation {
  valid: boolean;
  defaultError: string | null;
  specificError: string | null;
  /** The extra block has content but no field group to apply it to. */
  specificNeedsGroups: boolean;
}

function selectedSpecificGroupKeys(
  state: ContributorSourcesState,
  groups: readonly ContributedProvenanceGroup[],
): string[] {
  const validKeys = new Set(groups.map((group) => group.key));
  return state.specificGroupKeys.filter((key) => validKeys.has(key));
}

export function validateContributorSourcesState(
  state: ContributorSourcesState,
  groups: readonly ContributedProvenanceGroup[],
  t: Translate,
): ContributorSourcesValidation {
  const defaultError = validateContributorSource(state.defaultSource, t);
  const specificError = validateContributorSource(state.specificSource, t);
  const specificNeedsGroups = !isContributorSourceEmpty(state.specificSource)
    && selectedSpecificGroupKeys(state, groups).length === 0;
  return {
    valid: defaultError === null && specificError === null && !specificNeedsGroups,
    defaultError,
    specificError,
    specificNeedsGroups,
  };
}

/** Why the contribution cannot be submitted yet because of its sources, or an empty string. */
export function contributorSourcesBlockedReason(
  validation: ContributorSourcesValidation,
  t: Translate,
): string {
  return validation.specificNeedsGroups ? t('library.provenance.contributor.specificNeedsGroups') : '';
}

function draftToProposedProvenance(draft: ContributorSourceDraft | null | undefined): PublicCropProposedProvenance | null {
  if (!draft || isContributorSourceEmpty(draft)) return null;
  return {
    sources: [{
      title: draft.title.trim(),
      url: draft.url.trim(),
      ...(draft.kind ? { kind: draft.kind } : {}),
    }],
    scope: '',
  };
}

/**
 * Expands the contributor's sources into the per-field-group
 * `proposed_provenance` map expected by the backend: the specific block's
 * source for its selected groups, the first source for every other group.
 * Returns `undefined` when no source was entered so unsourced contributions
 * send no extra payload.
 */
export function buildContributorProposedProvenance(
  state: ContributorSourcesState,
  groups: readonly ContributedProvenanceGroup[],
): Record<string, PublicCropProposedProvenance> | undefined {
  const defaultEntry = draftToProposedProvenance(state.defaultSource);
  const specificEntry = draftToProposedProvenance(state.specificSource);
  const specificKeys = new Set(specificEntry ? selectedSpecificGroupKeys(state, groups) : []);
  const result: Record<string, PublicCropProposedProvenance> = {};
  for (const group of groups) {
    const entry = specificKeys.has(group.key) ? specificEntry : defaultEntry;
    if (entry) {
      result[group.key] = { sources: entry.sources.map((src) => ({ ...src })), scope: entry.scope };
    }
  }
  return Object.keys(result).length > 0 ? result : undefined;
}

const VARIETY_ONLY_PROVENANCE_FIELDS = new Set(['seed_type']);

/** Orders canonical provenance group keys according to `CURATABLE_PROVENANCE_GROUPS`. */
export function contributedGroupsFromKeys(
  groupKeys: Iterable<string>,
): ContributedProvenanceGroup[] {
  const requested = new Set(groupKeys);
  if (requested.size === 0) return [];
  const result: ContributedProvenanceGroup[] = [];
  const seen = new Set<string>();
  for (const descriptor of CURATABLE_PROVENANCE_GROUPS) {
    if (requested.has(descriptor.key)) {
      result.push({ key: descriptor.key, fields: descriptor.fields.map(String) });
      seen.add(descriptor.key);
    }
  }
  for (const key of requested) {
    if (!seen.has(key)) {
      seen.add(key);
      result.push({ key, fields: [key] });
    }
  }
  return result;
}

/**
 * Resolves the ordered provenance groups contributed by a publication (#2706).
 *
 * Uses the backend's `contributed_provenance_groups` from the publishing check
 * whenever available, merged with any non-empty inline publish edits. Without a
 * backend list (e.g. while preview is loading or failed), inspects only the
 * crop's own non-pinned values without falling back to inherited `effective_values`.
 */
export function contributedGroupsForCrop(
  crop: Crop | undefined,
  inlineUpdates?: PublishInlineFieldUpdates,
  options?: {
    publishAsGeneral?: boolean;
    backendGroupKeys?: readonly string[];
  },
): ContributedProvenanceGroup[] {
  if (!crop) return [];
  // The publishing check asks for one duration, the default cultivation type's (#3500).
  const { growth_duration_days: growthDuration, ...otherUpdates } = inlineUpdates ?? {};
  const updates: Record<string, unknown> = {
    ...otherUpdates,
    ...(growthDuration !== undefined && {
      [GROWTH_DURATION_FIELDS[defaultGrowthDurationType(crop)]]: growthDuration,
    }),
  };
  if (options?.backendGroupKeys !== undefined) {
    const groupKeys = new Set<string>(options.backendGroupKeys);
    for (const [field, value] of Object.entries(updates)) {
      if (!isEmptyPublicValue(value)) {
        groupKeys.add(provenanceGroupKeyForField(field));
      }
    }
    return contributedGroupsFromKeys(groupKeys);
  }
  const publishAsGeneral = options?.publishAsGeneral ?? !(crop.variety ?? '').trim();
  const pinnedFields = new Set(crop.library_pinned_fields ?? []);
  const row = crop as unknown as Record<string, unknown>;
  const result: ContributedProvenanceGroup[] = [];
  for (const descriptor of CURATABLE_PROVENANCE_GROUPS) {
    const populated = descriptor.fields.some((field) => {
      const key = String(field);
      if (publishAsGeneral && VARIETY_ONLY_PROVENANCE_FIELDS.has(key)) {
        return false;
      }
      if (pinnedFields.has(key)) {
        return false;
      }
      const value = key in updates ? updates[key] : row[key];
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
      if (!title && !url && !source.kind) continue;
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
