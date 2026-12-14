import { describe, expect, it } from 'vitest';
import type { CropLibraryContributionRouting } from '../../api/types';
import {
  CONTRIBUTOR_REVIEW_REASONS,
  LIVE_ROUTING_REASONS,
  MODERATOR_REVIEW_REASONS,
  extractRoutingReasons,
} from '../routingReasons';

describe('extractRoutingReasons', () => {
  it('collects whole-routing and matching group reasons without duplicates', () => {
    const routing: CropLibraryContributionRouting = {
      whole_review_reason: 'species_pending',
      groups: [
        { group: 'a', fields: ['a'], route: 'review', reason: 'protected' },
        { group: 'b', fields: ['b'], route: 'review', reason: 'protected' },
        { group: 'c', fields: ['c'], route: 'live', reason: 'own_unused_entry' },
      ],
    };
    expect(extractRoutingReasons(routing, MODERATOR_REVIEW_REASONS, 'review'))
      .toEqual(['species_pending', 'protected']);
    expect(extractRoutingReasons(routing, LIVE_ROUTING_REASONS, 'live'))
      .toEqual(['own_unused_entry']);
  });

  it('keeps internal trust reasons out of the contributor set', () => {
    const routing: CropLibraryContributionRouting = {
      whole_review_reason: 'account_review_required',
      groups: [],
    };
    expect(extractRoutingReasons(routing, CONTRIBUTOR_REVIEW_REASONS, 'review')).toEqual([]);
  });

  it.each([
    ['null', null],
    ['undefined', undefined],
    ['an empty legacy object', {}],
    ['missing groups', { whole_review_reason: null }],
    ['non-array groups', { groups: null } as unknown as CropLibraryContributionRouting],
    ['object groups', { groups: {} } as unknown as CropLibraryContributionRouting],
    ['malformed entries', { groups: [null, undefined] } as unknown as CropLibraryContributionRouting],
  ])('returns no reasons for %s', (_label, routing) => {
    expect(extractRoutingReasons(routing, MODERATOR_REVIEW_REASONS, 'review')).toEqual([]);
    expect(extractRoutingReasons(routing, LIVE_ROUTING_REASONS, 'live')).toEqual([]);
  });

  it('still returns the whole-routing reason when groups are missing', () => {
    expect(extractRoutingReasons({ whole_review_reason: 'species_pending' }, MODERATOR_REVIEW_REASONS, 'review'))
      .toEqual(['species_pending']);
  });
});
