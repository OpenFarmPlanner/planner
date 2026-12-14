import type {
  CropLibraryContributionRouteReason,
  CropLibraryContributionRouting,
} from '../api/types';

/** Review reasons explained to moderators in the review dialog (#2419, #2578). */
export const MODERATOR_REVIEW_REASONS = new Set<CropLibraryContributionRouteReason>([
  'protected',
  'changes_existing_value',
  'overrides_inherited',
  'removes_value',
  'cultivation_methods',
  'risky_group',
  'sources_need_review',
  'identity',
  'account_review_required',
  'api_token',
  'declared_agent',
  'direct_publication_paused',
  'new_general_entry',
  'species_pending',
  'possible_duplicate',
  'identity_ambiguous',
  'entry_not_published',
]);

/**
 * Contributor-facing review reasons: excludes internal trust classifications
 * (`account_review_required`) which stay visible to moderators only (#2528).
 */
export const CONTRIBUTOR_REVIEW_REASONS = new Set<CropLibraryContributionRouteReason>([
  'protected',
  'changes_existing_value',
  'overrides_inherited',
  'removes_value',
  'cultivation_methods',
  'risky_group',
  'sources_need_review',
  'identity',
  'api_token',
  'declared_agent',
  'direct_publication_paused',
  'new_general_entry',
  'species_pending',
  'possible_duplicate',
  'identity_ambiguous',
  'entry_not_published',
]);

/** Live-routing reasons surfaced explicitly in contribution views (#2578). */
export const LIVE_ROUTING_REASONS = new Set<CropLibraryContributionRouteReason>([
  'own_unused_entry',
]);

/** Extract unique routing reasons matching `routeKind` and `allowed`. */
export function extractRoutingReasons(
  routing: CropLibraryContributionRouting | null | undefined,
  allowed: ReadonlySet<CropLibraryContributionRouteReason>,
  routeKind: 'live' | 'review',
): CropLibraryContributionRouteReason[] {
  if (!routing) return [];
  const wholeReason = routeKind === 'review'
    ? routing.whole_review_reason
    : routing.whole_live_reason;
  const reasons: CropLibraryContributionRouteReason[] = [
    ...(wholeReason ? [wholeReason] : []),
    ...(Array.isArray(routing.groups) ? routing.groups : [])
      .filter((group) => group?.route === routeKind)
      .map((group) => group.reason),
  ];
  return [...new Set(reasons)].filter((reason) => allowed.has(reason));
}
