/**
 * Filtering, selection and bulk approval of the moderation queue (#2394).
 *
 * The backend decides which selected proposals a bulk approval may take and
 * rechecks each one while approving it; this module only filters the loaded
 * queue and turns the reviewed preview into the approval request.
 */
import type {
  PublicCropBulkApprovalItem,
  PublicCropBulkApprovalPreviewItem,
  PublicCropChangeProposal,
  PublicCropChangeProposalKind,
} from '../api/types';

/** The backend's bound for one bulk approval request. */
export const BULK_APPROVAL_LIMIT = 50;

export type QueueSubmittedFilter = '' | 'last7' | 'last30' | 'older30';

export interface QueueFilters {
  /** A contributor's public label; `''` for every contributor. */
  contributor: string | null;
  kind: PublicCropChangeProposalKind | '';
  /** The entry's crop name; `''` for every crop. */
  crop: string;
  submitted: QueueSubmittedFilter;
}

export const EMPTY_QUEUE_FILTERS: QueueFilters = { contributor: null, kind: '', crop: '', submitted: '' };

const DAY_MS = 24 * 60 * 60 * 1000;

/** The contributor value of a row: anonymous contributors share the empty label. */
export const contributorKey = (proposal: PublicCropChangeProposal): string => proposal.proposed_by_label ?? '';

const matchesSubmitted = (proposal: PublicCropChangeProposal, filter: QueueSubmittedFilter, now: number): boolean => {
  if (!filter) return true;
  if (!proposal.created_at) return false;
  const ageDays = (now - new Date(proposal.created_at).getTime()) / DAY_MS;
  if (filter === 'last7') return ageDays <= 7;
  if (filter === 'last30') return ageDays <= 30;
  return ageDays > 30;
};

export function filterQueue(
  proposals: PublicCropChangeProposal[],
  filters: QueueFilters,
  now: number = Date.now(),
): PublicCropChangeProposal[] {
  return proposals.filter((proposal) => (
    (filters.contributor === null || contributorKey(proposal) === filters.contributor)
    && (!filters.kind || (proposal.kind ?? 'edit') === filters.kind)
    && (!filters.crop || proposal.public_crop_name === filters.crop)
    && matchesSubmitted(proposal, filters.submitted, now)
  ));
}

export function hasActiveQueueFilter(filters: QueueFilters): boolean {
  return filters.contributor !== null || Boolean(filters.kind || filters.crop || filters.submitted);
}

const sortedDistinct = (values: string[], locale?: string): string[] => (
  [...new Set(values)].sort((a, b) => a.localeCompare(b, locale))
);

export function queueFilterOptions(
  proposals: PublicCropChangeProposal[],
  locale?: string,
): { contributors: string[]; crops: string[] } {
  return {
    contributors: sortedDistinct(proposals.map(contributorKey), locale),
    crops: sortedDistinct(
      proposals.map((proposal) => proposal.public_crop_name ?? '').filter(Boolean),
      locale,
    ),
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
]);

/** The i18n key of why a proposal was left to single review; unknown codes read as a failure. */
export function bulkReasonKey(reason: string | null | undefined): string {
  return `library.moderation.contributions.bulk.reasons.${reason && KNOWN_REASONS.has(reason) ? reason : 'failed'}`;
}
