import { describe, expect, it } from 'vitest';
import { bulkApprovalBatches } from '../changeProposalBulk';

describe('bulkApprovalBatches', () => {
  it('keeps the changes of one entry in one request (#2936)', () => {
    const entryOf = (item: string): number => item.charCodeAt(0);

    expect(bulkApprovalBatches(['a1', 'b1', 'c1', 'b2'], entryOf, 2)).toEqual([['a1'], ['b1', 'b2'], ['c1']]);
    expect(bulkApprovalBatches(['a1', 'a2', 'a3'], entryOf, 2)).toEqual([['a1', 'a2'], ['a3']]);
  });
});
