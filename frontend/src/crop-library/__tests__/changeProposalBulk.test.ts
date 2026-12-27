import { describe, expect, it } from 'vitest';
import { bulkApprovalBatches, bulkReasonKey } from '../changeProposalBulk';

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
