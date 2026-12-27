import { describe, expect, it } from 'vitest';
import type { PublicCropChangeProposal } from '../../api/types';
import {
  EMPTY_QUEUE_FILTERS,
  bulkApprovalBatches,
  bulkReasonKey,
  contributorKey,
  filterQueue,
  keepChosenOptions,
  queueFilterOptions,
} from '../changeProposalBulk';

const makeProposal = (overrides: Partial<PublicCropChangeProposal>): PublicCropChangeProposal => ({
  id: 1,
  public_crop: 10,
  kind: 'edit',
  summary: '',
  proposed_data: {},
  status: 'pending',
  proposed_by_label: '',
  ...overrides,
});

describe('bulkApprovalBatches', () => {
  it('keeps the changes of one entry in one request (#2936)', () => {
    const entryOf = (item: string): number => item.charCodeAt(0);

    expect(bulkApprovalBatches(['a1', 'b1', 'c1', 'b2'], entryOf, 2)).toEqual([['a1'], ['b1', 'b2'], ['c1']]);
    expect(bulkApprovalBatches(['a1', 'a2', 'a3'], entryOf, 2)).toEqual([['a1', 'a2'], ['a3']]);
  });
});

describe('bulkReasonKey', () => {
  it('maps parent_fields_invalid to its own localized reason (#3160)', () => {
    expect(bulkReasonKey('parent_fields_invalid')).toBe(
      'library.moderation.contributions.bulk.reasons.parent_fields_invalid',
    );
    expect(bulkReasonKey('unknown_reason')).toBe(
      'library.moderation.contributions.bulk.reasons.failed',
    );
  });
});

describe('queue contributor filtering (#3159)', () => {
  it('separates anonymous accounts and deleted accounts by stable account key', () => {
    const p1 = makeProposal({ id: 1, contributor_id: 412, proposed_by_label: '' });
    const p2 = makeProposal({ id: 2, contributor_id: 413, proposed_by_label: '' });
    const p3 = makeProposal({ id: 3, contributor_id: 412, proposed_by_label: '' });
    const pDeleted = makeProposal({ id: 4, contributor_id: null, proposed_by_label: '' });
    const pNamed = makeProposal({ id: 5, contributor_id: 99, proposed_by_label: 'Mara' });

    expect(contributorKey(p1)).toBe('account:412');
    expect(contributorKey(p2)).toBe('account:413');
    expect(contributorKey(p3)).toBe('account:412');
    expect(contributorKey(pDeleted)).toBe('deleted');
    expect(contributorKey(pNamed)).toBe('account:99');

    const options = queueFilterOptions(
      [p1, p2, p3, pDeleted, pNamed],
      'de',
      (p) => (p.proposed_by_label || (p.contributor_id === null ? 'Gelöschtes Konto' : `Anonym #${p.contributor_id}`)),
    );
    expect(options.contributors).toEqual([
      { key: 'account:412', label: 'Anonym #412' },
      { key: 'account:413', label: 'Anonym #413' },
      { key: 'deleted', label: 'Gelöschtes Konto' },
      { key: 'account:99', label: 'Mara' },
    ]);

    expect(filterQueue([p1, p2, p3, pDeleted, pNamed], { ...EMPTY_QUEUE_FILTERS, contributor: 'account:412' }).map((p) => p.id))
      .toEqual([1, 3]);
    expect(filterQueue([p1, p2, p3, pDeleted, pNamed], { ...EMPTY_QUEUE_FILTERS, contributor: 'deleted' }).map((p) => p.id))
      .toEqual([4]);

    const kept = keepChosenOptions(
      { contributors: [{ key: 'account:413', label: 'Anonym #413' }], crops: [] },
      { ...EMPTY_QUEUE_FILTERS, contributor: 'account:412' },
      '',
      'Anonym #412',
    );
    expect(kept.contributors).toEqual([
      { key: 'account:413', label: 'Anonym #413' },
      { key: 'account:412', label: 'Anonym #412' },
    ]);
  });
});
