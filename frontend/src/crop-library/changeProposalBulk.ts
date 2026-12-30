/**
 * Filtering, selection and bulk approval of the moderation queue (#2394).
 *
 * The backend decides which selected proposals a bulk approval may take and
 * rechecks each one while approving it; this module only filters the loaded
 * queue and turns the reviewed preview into the approval request.
 */
import type {
  ModerationSuggestionRecommendation,
  PublicCropBulkApprovalItem,
  PublicCropBulkApprovalPreviewItem,
  PublicCropBulkApprovalResult,
  PublicCropChangeProposal,
  PublicCropChangeProposalKind,
  PublicCropModerationSuggestion,
  PublicCropModerationSuggestionMarker,
} from '../api/types';

/** The backend's bound for one bulk approval request. */
export const BULK_APPROVAL_LIMIT = 50;

export type QueueSubmittedFilter = '' | 'last7' | 'last30' | 'older30';

/** A recommendation of an AI suggestion (`approve_partial` for partial approvals), or `none` for rows without one (#2751, #3165). */
export type QueueAiSuggestionFilter = '' | ModerationSuggestionRecommendation | 'approve_partial' | 'none';

export interface QueueFilters {
  /** A contributor's public label; `''` for every contributor. */
  contributor: string | null;
  kind: PublicCropChangeProposalKind | '';
  /** A crop option key (see `cropKey`); `''` for every crop. */
  crop: string;
  submitted: QueueSubmittedFilter;
  aiSuggestion: QueueAiSuggestionFilter;
}

export const EMPTY_QUEUE_FILTERS: QueueFilters = {
  contributor: null, kind: '', crop: '', submitted: '', aiSuggestion: '',
};

/** Whether a marker or full suggestion recommends approving only some field groups (#3165). */
export function isPartialAiSuggestion(
  marker: Pick<PublicCropModerationSuggestionMarker, 'recommendation' | 'partial'>
    & Partial<Pick<PublicCropModerationSuggestion, 'group_decisions'>>,
): boolean {
  if (marker.recommendation !== 'approve') return false;
  if (marker.partial !== undefined) return marker.partial;
  return Boolean(marker.group_decisions?.some((item) => item.decision === 'reject'));
}

/** The filter / label key for a suggestion marker or full suggestion (#3165). */
export function aiSuggestionLabelKey(
  marker: Pick<PublicCropModerationSuggestionMarker, 'recommendation' | 'partial'>
    & Partial<Pick<PublicCropModerationSuggestion, 'group_decisions'>>,
): Exclude<QueueAiSuggestionFilter, '' | 'none'> {
  return isPartialAiSuggestion(marker) ? 'approve_partial' : marker.recommendation;
}

/**
 * Whether a current (not outdated) AI suggestion differs from accepting the
 * whole contribution: partial approval, rejection or unclear (#3165).
 */
export function hasDeviatingAiSuggestion(proposal: PublicCropChangeProposal): boolean {
  const marker = proposal.ai_suggestion;
  if (!marker || marker.outdated) return false;
  return marker.recommendation !== 'approve' || isPartialAiSuggestion(marker);
}

/** Whether a contribution has at least one internal moderator note (#3166). */
export function hasInternalNotes(proposal: PublicCropChangeProposal): boolean {
  return (proposal.internal_note_count ?? 0) > 0;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** The crop value of a row: the species, or the stored name of an entry without one (#2757). */
export const cropKey = (proposal: PublicCropChangeProposal): string => (
  typeof proposal.public_crop_species_id === 'number'
    ? `species:${proposal.public_crop_species_id}`
    : `name:${proposal.public_crop_name ?? ''}`
);

export interface QueueCropOption {
  key: string;
  label: string;
}

export interface QueueContributorOption {
  key: string;
  label: string;
}

/**
 * The contributor filter key of a row (#3159):
 * - Existing account -> `account:<id>`, separating anonymous accounts.
 * - Deleted account (`contributor_id === null`) -> `deleted`.
 * - Missing id (legacy/fallback fixture) -> `name:<label>` or `''`.
 */
export const contributorKey = (proposal: PublicCropChangeProposal): string => {
  if (typeof proposal.contributor_id === 'number') return `account:${proposal.contributor_id}`;
  if (proposal.contributor_id === null) return 'deleted';
  const label = proposal.proposed_by_label?.trim();
  return label ? `name:${label}` : '';
};

const matchesSubmitted = (proposal: PublicCropChangeProposal, filter: QueueSubmittedFilter, now: number): boolean => {
  if (!filter) return true;
  if (!proposal.created_at) return false;
  const ageDays = (now - new Date(proposal.created_at).getTime()) / DAY_MS;
  if (filter === 'last7') return ageDays <= 7;
  if (filter === 'last30') return ageDays <= 30;
  return ageDays > 30;
};

/** An outdated suggestion still counts under its recommendation; its row marks it outdated. */
const matchesAiSuggestion = (proposal: PublicCropChangeProposal, filter: QueueAiSuggestionFilter): boolean => {
  if (!filter) return true;
  const marker = proposal.ai_suggestion;
  if (filter === 'none') return !marker?.recommendation;
  if (!marker?.recommendation) return false;
  return aiSuggestionLabelKey(marker) === filter;
};

export function filterQueue(
  proposals: PublicCropChangeProposal[],
  filters: QueueFilters,
  now: number = Date.now(),
): PublicCropChangeProposal[] {
  return proposals.filter((proposal) => (
    (filters.contributor === null || contributorKey(proposal) === filters.contributor)
    && (!filters.kind || (proposal.kind ?? 'edit') === filters.kind)
    && (!filters.crop || cropKey(proposal) === filters.crop)
    && matchesSubmitted(proposal, filters.submitted, now)
    && matchesAiSuggestion(proposal, filters.aiSuggestion)
  ));
}

export function hasActiveQueueFilter(filters: QueueFilters): boolean {
  return filters.contributor !== null
    || Boolean(filters.kind || filters.crop || filters.submitted || filters.aiSuggestion);
}

export function queueFilterOptions(
  proposals: PublicCropChangeProposal[],
  locale?: string,
  formatContributorLabel: (proposal: PublicCropChangeProposal) => string = (proposal) => proposal.proposed_by_label ?? '',
): { contributors: QueueContributorOption[]; crops: QueueCropOption[] } {
  const contributors = new Map<string, string>();
  const crops = new Map<string, string>();
  proposals.forEach((proposal) => {
    const key = contributorKey(proposal);
    if (!contributors.has(key)) contributors.set(key, formatContributorLabel(proposal));
    const label = proposal.public_crop_species_name || proposal.public_crop_name || '';
    if (label && !crops.has(cropKey(proposal))) crops.set(cropKey(proposal), label);
  });
  return {
    contributors: [...contributors].map(([key, label]) => ({ key, label }))
      .sort((a, b) => a.label.localeCompare(b.label, locale) || a.key.localeCompare(b.key, locale)),
    crops: [...crops].map(([key, label]) => ({ key, label }))
      .sort((a, b) => a.label.localeCompare(b.label, locale)),
  };
}

/**
 * The options plus the chosen ones no loaded row has anymore, so a decision
 * never blanks a filter the moderator set (#2935).
 */
export function keepChosenOptions(
  options: { contributors: QueueContributorOption[]; crops: QueueCropOption[] },
  filters: QueueFilters,
  cropLabel: string,
  contributorLabel: string = '',
): { contributors: QueueContributorOption[]; crops: QueueCropOption[] } {
  const { contributor, crop } = filters;
  return {
    contributors: contributor === null || options.contributors.some((option) => option.key === contributor)
      ? options.contributors
      : [...options.contributors, { key: contributor, label: contributorLabel || contributor }],
    crops: !crop || options.crops.some((option) => option.key === crop)
      ? options.crops
      : [...options.crops, { key: crop, label: cropLabel }],
  };
}

/** Splits ids or items into requests of at most `BULK_APPROVAL_LIMIT` (a package may hold more, #2931). */
export function inBulkBatches<T>(values: T[], size: number = BULK_APPROVAL_LIMIT): T[][] {
  const batches: T[][] = [];
  for (let start = 0; start < values.length; start += size) batches.push(values.slice(start, start + size));
  return batches;
}

/**
 * The items with those of one entry ranked among their own places, so a
 * re-sorted selection never approves an older change on top of a newer one.
 */
export function orderWithinEntries<T>(
  items: T[],
  entryOf: (item: T) => number,
  rankOf: (item: T) => number,
): T[] {
  const byEntry = new Map<number, T[]>();
  for (const item of items) byEntry.set(entryOf(item), [...(byEntry.get(entryOf(item)) ?? []), item]);
  for (const group of byEntry.values()) group.sort((a, b) => rankOf(a) - rankOf(b));
  return items.map((item) => byEntry.get(entryOf(item))!.shift()!);
}

/**
 * Approval requests that keep the items of one entry together: only within a
 * request can a second change of an entry follow the first (#2936).
 */
export function bulkApprovalBatches<T>(
  items: T[],
  entryOf: (item: T) => number,
  size: number = BULK_APPROVAL_LIMIT,
): T[][] {
  const byEntry = new Map<number, T[]>();
  for (const item of items) byEntry.set(entryOf(item), [...(byEntry.get(entryOf(item)) ?? []), item]);
  const batches: T[][] = [];
  for (const group of byEntry.values()) {
    const last = batches[batches.length - 1];
    if (last && last.length + group.length <= size) last.push(...group);
    else batches.push(...inBulkBatches(group, size));
  }
  return batches;
}

/** One bulk result for several requests, in request order. */
export function mergeBulkResults(results: PublicCropBulkApprovalResult[]): PublicCropBulkApprovalResult {
  return {
    results: results.flatMap((result) => result.results),
    approved: results.reduce((sum, result) => sum + result.approved, 0),
    skipped: results.reduce((sum, result) => sum + result.skipped, 0),
    failed: results.reduce((sum, result) => sum + result.failed, 0),
  };
}

/** The approval request: each eligible proposal exactly in the reviewed state shown. */
export function bulkApprovalItems(previews: PublicCropBulkApprovalPreviewItem[]): PublicCropBulkApprovalItem[] {
  return previews.flatMap((preview) => (preview.eligible && preview.review ? [{
    proposal: preview.proposal,
    expected_version: preview.review.current_version,
    expected_proposal_updated_at: preview.review.proposal_updated_at,
    expected_proposal_revision: preview.review.proposal_revision ?? 1,
  }] : []));
}

const KNOWN_REASONS = new Set([
  'not_pending', 'conflict', 'invalid', 'unknown_base', 'identity_conflict',
  'dependency_pending', 'parent_changed', 'protected', 'possible_duplicate', 'stale',
  // An open question or an unread reply keeps a contribution in single review (#2753).
  'question_open', 'reply_unread',
  // A prepared species correction that also renames the variety, a change
  // deselected in a package review (#2931), a current AI suggestion that
  // differs from approving the whole contribution (#3165), internal moderator
  // notes (#3166), or invalid saved parent link/pin fields (#3160).
  'identity_change', 'deselected', 'ai_suggestion_deviates', 'internal_notes', 'parent_fields_invalid',
]);

/** The i18n key of why a proposal was left to single review; unknown codes read as a failure. */
export function bulkReasonKey(reason: string | null | undefined): string {
  return `library.moderation.contributions.bulk.reasons.${reason && KNOWN_REASONS.has(reason) ? reason : 'failed'}`;
}
