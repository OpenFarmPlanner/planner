import { describe, expect, it } from 'vitest';
import type {
  PublicCropChangeProposal,
  PublicCropModerationSuggestion,
  PublicCropProposalGroupReview,
  PublicCropProposalReview,
} from '../../api/types';
import {
  EMPTY_QUEUE_FILTERS,
  aiSuggestionLabelKey,
  filterQueue,
  hasActiveQueueFilter,
  hasDeviatingAiSuggestion,
  isPartialAiSuggestion,
} from '../changeProposalBulk';
import { allRejectableGroupsRejected, suggestedGroupDecisions } from '../changeProposalReview';
import { isPublicHttpUrl } from '../provenanceGroups';

const group = (key: string, overrides: Partial<PublicCropProposalGroupReview> = {}): PublicCropProposalGroupReview => ({
  key,
  fields: [key],
  status: 'apply',
  base: {},
  current: {},
  proposed: {},
  changes: {},
  decidable: true,
  rejectable: true,
  ...overrides,
});

const review: PublicCropProposalReview = {
  proposal: 1,
  proposal_updated_at: '2026-12-20T09:00:00Z',
  proposal_revision: 1,
  kind: 'edit',
  status: 'conflict',
  base_status: 'recorded',
  base_version: 4,
  current_version: 5,
  bulk_eligible: false,
  groups: [
    group('notes'),
    group('row_spacing_m', { status: 'conflict' }),
    group('botanical_name', { rejectable: false }),
    group('color', { decidable: false }),
  ],
  inherited: {},
  inherits_from: null,
  identity_conflict: null,
  decisions: [],
};

const suggestion = (overrides: Partial<PublicCropModerationSuggestion> = {}): PublicCropModerationSuggestion => ({
  recommendation: 'approve',
  outdated: false,
  reason: '',
  group_decisions: [],
  sources: [],
  review_note_draft: '',
  proposal_revision: 1,
  entry_version: 5,
  submitted_at: '2026-12-20T09:00:00Z',
  connection_kind: 'api_token',
  connection_name: 'Triage',
  ...overrides,
});

describe('suggestedGroupDecisions (#2751)', () => {
  it('applies only the decisions each open group allows and keeps the defaults otherwise', () => {
    const drafts = suggestedGroupDecisions(review, suggestion({
      group_decisions: [
        { group: 'notes', decision: 'reject', note: 'Zu lang' },
        { group: 'row_spacing_m', decision: 'accept', note: '' },
        { group: 'botanical_name', decision: 'reject', note: '' },
        { group: 'color', decision: 'reject', note: '' },
        { group: 'unknown', decision: 'reject', note: '' },
      ],
    }));

    expect(drafts).toEqual({
      notes: { decision: 'reject', note: 'Zu lang' },
      row_spacing_m: { decision: 'reject', note: '' },
      botanical_name: { decision: 'accept', note: '' },
    });
  });

  it('never takes over a resolvable conflict (#2936)', () => {
    // Stored while the group was clean: the species entry changed afterwards,
    // which leaves the variety's version, so the suggestion is not outdated.
    const changed: PublicCropProposalReview = {
      ...review,
      groups: [group('row_spacing_m', { status: 'conflict', conflict_token: 'current-values' })],
    };

    const drafts = suggestedGroupDecisions(changed, suggestion({
      group_decisions: [{ group: 'row_spacing_m', decision: 'accept', note: '' }],
    }));

    expect(drafts.row_spacing_m.decision).toBe('reject');
  });

  it('marks every individually rejectable open group as rejected for a suggested rejection (#3164)', () => {
    const drafts = suggestedGroupDecisions(review, suggestion({
      recommendation: 'reject',
      group_decisions: [{ group: 'notes', decision: 'accept', note: 'Ignored' }],
    }));

    expect(drafts).toEqual({
      notes: { decision: 'reject', note: '' },
      row_spacing_m: { decision: 'reject', note: '' },
      botanical_name: { decision: 'accept', note: '' },
    });
    expect(allRejectableGroupsRejected(review, drafts)).toBe(true);
    expect(allRejectableGroupsRejected(review, {
      ...drafts,
      notes: { decision: 'accept', note: '' },
    })).toBe(false);
  });

  it('treats reviews without rejectable groups as having all rejectable groups rejected (#3164)', () => {
    const identityOnly: PublicCropProposalReview = {
      ...review,
      kind: 'new_publish',
      groups: [group('identity', { rejectable: false })],
    };

    const drafts = suggestedGroupDecisions(identityOnly, suggestion({ recommendation: 'reject' }));
    expect(drafts).toEqual({ identity: { decision: 'accept', note: '' } });
    expect(allRejectableGroupsRejected(identityOnly, drafts)).toBe(true);
  });
});

describe('the AI suggestion queue filter (#2751, #3165)', () => {
  const row = (
    id: number,
    marker?: PublicCropChangeProposal['ai_suggestion'],
  ): PublicCropChangeProposal => ({
    id,
    public_crop: id,
    summary: '',
    proposed_data: {},
    status: 'pending',
    ai_suggestion: marker ?? null,
  });
  const rows = [
    row(1, { recommendation: 'approve', outdated: false, partial: false }),
    row(2, { recommendation: 'approve', outdated: true }), // missing partial -> complete approval
    row(3, { recommendation: 'approve', outdated: false, partial: true }),
    row(4, { recommendation: 'approve', outdated: true, partial: true }),
    row(5, { recommendation: 'reject', outdated: false, partial: false }),
    row(6, { recommendation: 'unclear', outdated: false, partial: false }),
    row(7),
  ];

  it('separates complete and partial approvals, outdated or not, and rows without a suggestion', () => {
    const ids = (filter: typeof EMPTY_QUEUE_FILTERS['aiSuggestion']) => (
      filterQueue(rows, { ...EMPTY_QUEUE_FILTERS, aiSuggestion: filter }).map((item) => item.id)
    );

    expect(ids('')).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(ids('approve')).toEqual([1, 2]);
    expect(ids('approve_partial')).toEqual([3, 4]);
    expect(ids('reject')).toEqual([5]);
    expect(ids('unclear')).toEqual([6]);
    expect(ids('none')).toEqual([7]);
    expect(hasActiveQueueFilter({ ...EMPTY_QUEUE_FILTERS, aiSuggestion: 'approve_partial' })).toBe(true);
    expect(hasActiveQueueFilter({ ...EMPTY_QUEUE_FILTERS, aiSuggestion: 'none' })).toBe(true);
  });

  it('identifies partial suggestions and deviating current suggestions (#3165)', () => {
    expect(isPartialAiSuggestion({ recommendation: 'approve' })).toBe(false);
    expect(isPartialAiSuggestion({ recommendation: 'approve', partial: false })).toBe(false);
    expect(isPartialAiSuggestion({ recommendation: 'approve', partial: true })).toBe(true);
    expect(isPartialAiSuggestion({ recommendation: 'reject', partial: true })).toBe(false);
    expect(aiSuggestionLabelKey(suggestion({
      recommendation: 'approve',
      group_decisions: [{ group: 'notes', decision: 'reject', note: '' }],
    }))).toBe('approve_partial');
    expect(aiSuggestionLabelKey(suggestion({
      recommendation: 'approve',
      group_decisions: [{ group: 'notes', decision: 'accept', note: '' }],
    }))).toBe('approve');

    expect(rows.map(hasDeviatingAiSuggestion)).toEqual([
      false, // 1: complete approve
      false, // 2: outdated complete approve
      true,  // 3: current partial approve
      false, // 4: outdated partial approve
      true,  // 5: current reject
      true,  // 6: current unclear
      false, // 7: no suggestion
    ]);
  });
});

describe('source links (#2751)', () => {
  it('links AI suggestion sources only to public hosts', () => {
    for (const url of [
      'https://example.org/catalogue?id=1',
      'http://8.8.8.8/x',
      'https://[2001:4860:4860::8888]/',
      'https://172.32.0.1/',
      'http://[::ffff:8.8.8.8]/',
    ]) {
      expect(isPublicHttpUrl(url), url).toBe(true);
    }
    for (const url of [
      'http://localhost/admin/',
      'http://app.localhost/',
      'http://127.0.0.1:8000/admin/',
      'http://2130706433/',
      'http://10.0.0.1/',
      'http://172.16.0.1/',
      'http://192.168.1.1/',
      'http://169.254.169.254/latest/meta-data/',
      'http://[::1]/',
      'http://[::ffff:127.0.0.1]/',
      'http://[fd00::1]/',
      'http://[::ffff:192.168.0.1]/',
      'https://user:pw@example.org/x',
      'https://example.org@evil.example/x',
      'data:text/html,x',
    ]) {
      expect(isPublicHttpUrl(url), url).toBe(false);
    }
  });
});
