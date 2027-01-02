/**
 * Field-group decisions of a crop-library proposal review (#2415).
 *
 * The backend decides which groups are open and whether each may be
 * rejected; this module only keeps the moderator's choices and turns them
 * into the approval request.
 */
import type { TFunction } from 'i18next';
import type {
  CultivationType,
  PublicCropEarlierDeclinedDecision,
  PublicCropModerationSuggestion,
  PublicCropModeratorNote,
  PublicCropProposalGroupDecision,
  PublicCropProposalGroupDecisionValue,
  PublicCropProposalGroupReview,
  PublicCropProposalReview,
} from '../api/types';
import { getCropFieldLabel } from '../pages/cropsHistoryUtils';
import type { Measurements } from '../utils/measurements';

export interface GroupDecisionDraft {
  decision: PublicCropProposalGroupDecisionValue;
  note: string;
}

export type GroupDecisionDrafts = Record<string, GroupDecisionDraft>;

/** Review statuses whose proposal can only be rejected as a whole. */
const NOT_APPROVABLE_STATUSES = new Set(['invalid', 'identity_conflict', 'dependency_pending', 'not_pending']);

export function openGroups(review: PublicCropProposalReview): PublicCropProposalGroupReview[] {
  return review.groups.filter((group) => group.decidable);
}

/** Every open group starts accepted, except a conflict, which keeps the current value. */
export function initialGroupDecisions(review: PublicCropProposalReview): GroupDecisionDrafts {
  return Object.fromEntries(openGroups(review).map((group) => [
    group.key,
    { decision: group.status === 'conflict' ? 'reject' : 'accept', note: '' },
  ]));
}

/**
 * The field-group decisions an AI suggestion proposes, ready for the moderator
 * to check (#2751, #3164). For a suggested rejection every group that can be
 * rejected on its own starts rejected so the form shows the recommendation;
 * non-rejectable groups keep their defaults and "Reject" still decides the
 * contribution as a whole without sending group decisions.
 */
export function suggestedGroupDecisions(
  review: PublicCropProposalReview,
  suggestion: PublicCropModerationSuggestion,
): GroupDecisionDrafts {
  const drafts = initialGroupDecisions(review);
  if (suggestion.recommendation === 'reject') {
    openGroups(review).forEach((group) => {
      if (canRejectGroup(group)) {
        drafts[group.key] = { decision: 'reject', note: '' };
      }
    });
    return drafts;
  }
  const groups = new Map(openGroups(review).map((group) => [group.key, group]));
  suggestion.group_decisions.forEach((item) => {
    const group = groups.get(item.group);
    if (!group) return;
    // Only the moderator takes over a conflicting value, never a suggestion.
    const allowed = item.decision === 'accept' ? group.status !== 'conflict' : canRejectGroup(group);
    if (allowed) drafts[group.key] = { decision: item.decision, note: item.note ?? '' };
  });
  return drafts;
}

/** Whether every open group that can be rejected on its own is currently rejected (#3164). */
export function allRejectableGroupsRejected(
  review: PublicCropProposalReview,
  decisions: GroupDecisionDrafts,
): boolean {
  return openGroups(review)
    .filter(canRejectGroup)
    .every((group) => decisions[group.key]?.decision === 'reject');
}

export function canAcceptGroup(group: PublicCropProposalGroupReview): boolean {
  return group.status !== 'conflict' || isResolvableConflict(group);
}

/** A conflict the moderator may resolve towards the proposed value (#2936). */
export function isResolvableConflict(group: PublicCropProposalGroupReview): boolean {
  return group.status === 'conflict' && Boolean(group.conflict_token);
}

export function hasRejectedGroup(
  review: PublicCropProposalReview,
  decisions: GroupDecisionDrafts,
): boolean {
  return openGroups(review).some((group) => decisions[group.key]?.decision === 'reject');
}

export function canRejectGroup(group: PublicCropProposalGroupReview): boolean {
  return group.rejectable;
}

export interface GroupDecisionCounts {
  accepted: number;
  rejected: number;
  conflicts: number;
  noOps: number;
}

export function countGroupDecisions(
  review: PublicCropProposalReview,
  decisions: GroupDecisionDrafts,
): GroupDecisionCounts {
  const open = openGroups(review);
  return {
    accepted: open.filter((group) => decisions[group.key]?.decision === 'accept').length,
    rejected: open.filter((group) => decisions[group.key]?.decision === 'reject').length,
    conflicts: open.filter((group) => group.status === 'conflict').length,
    noOps: review.groups.length - open.length,
  };
}

/**
 * The group decisions to send, or `undefined` when every open group is
 * accepted and none conflicts: the proposal is then approved as a whole.
 * An accepted conflict echoes the reviewed token (#2936).
 */
export function groupDecisionsPayload(
  review: PublicCropProposalReview,
  decisions: GroupDecisionDrafts,
): PublicCropProposalGroupDecision[] | undefined {
  const open = openGroups(review);
  const decided = open.map((group): PublicCropProposalGroupDecision => {
    const decision = decisions[group.key]?.decision ?? 'accept';
    return {
      group: group.key,
      decision,
      note: (decisions[group.key]?.note ?? '').trim(),
      ...(decision === 'accept' && group.status === 'conflict' && group.conflict_token
        ? { conflict_token: group.conflict_token } : {}),
    };
  });
  return decided.some((item) => item.decision === 'reject' || item.conflict_token) ? decided : undefined;
}

/** Why the review cannot be approved with these decisions, or `null` when it can. */
export function approvalBlocker(
  review: PublicCropProposalReview,
  decisions: GroupDecisionDrafts,
): 'notApprovable' | 'noGroupAccepted' | null {
  if (NOT_APPROVABLE_STATUSES.has(review.status)) return 'notApprovable';
  const counts = countGroupDecisions(review, decisions);
  if (review.kind === 'edit' && counts.accepted === 0 && counts.rejected > 0) return 'noGroupAccepted';
  return null;
}

/**
 * A group's name: the labels of the fields it was proposed for, or of all its
 * fields, without repeating a label that several fields share (#2629).
 */
export function groupLabel(
  fields: readonly string[],
  t: TFunction<'crops'>,
  measurements: Measurements,
  types?: readonly CultivationType[],
): string {
  return [...new Set(fields.map((field) => getCropFieldLabel(field, t, measurements, types)))].join(' / ');
}

export function proposedGroupFields(group: PublicCropProposalGroupReview): string[] {
  return group.fields.filter((field) => field in group.proposed);
}

/**
 * Groups earlier general notes from `earlier_declined_values` by identical text
 * in the display order of `openFields` (#3432), matching the contributor's sync
 * panel (`readable_decision_notes`).
 */
export function collectEarlierGeneralNotes(
  openFields: readonly string[],
  earlierDeclinedByField: Readonly<Record<string, PublicCropEarlierDeclinedDecision>> | undefined,
): { notes: PublicCropModeratorNote[]; markedCount: number } {
  if (!earlierDeclinedByField) {
    return { notes: [], markedCount: 0 };
  }
  const grouped = new Map<string, string[]>();
  let markedCount = 0;
  for (const field of openFields) {
    const decision = earlierDeclinedByField[field];
    if (!decision) continue;
    markedCount += 1;
    const generalNote = (decision.general_note ?? '').trim();
    if (!generalNote) continue;
    const existing = grouped.get(generalNote);
    if (existing) {
      existing.push(field);
    } else {
      grouped.set(generalNote, [field]);
    }
  }
  return {
    notes: Array.from(grouped, ([note, fields]) => ({ note, fields })),
    markedCount,
  };
}
