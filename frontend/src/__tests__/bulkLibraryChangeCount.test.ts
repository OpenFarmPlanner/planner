import { describe, expect, it } from 'vitest';
import type { BulkLibraryFieldGroup, BulkLibraryPreviewItem } from '../api/types';
import { countChangingCrops } from '../crops/bulkLibraryChangeCount';

const group = (
  name: string, classification: BulkLibraryFieldGroup['classification'], writes = true,
): BulkLibraryFieldGroup => ({
  group: name, fields: [name], classification, conflict_reason: null, pinnable: true,
  pin_blocked_reason: null, local_inherited: false, writes_library_value: writes, changes: [],
});

const item = (
  cropId: number, groups: BulkLibraryFieldGroup[], overrides: Partial<BulkLibraryPreviewItem> = {},
) => ({
  crop_id: cropId, is_variety: false, parent_crop_id: null, inherits_from_parent_update: false,
  groups, ...overrides,
}) as BulkLibraryPreviewItem;

// The three crops of #3366: C has only an own description and a value that is skipped.
const ITEMS = [
  item(1, [group('growth', 'safe_update'), group('harvest', 'safe_update')]),
  item(2, [group('growth', 'safe_update'), group('depth', 'safe_update', false)]),
  item(3, [group('description', 'conflict'), group('depth', 'safe_update', false)]),
];

describe('countChangingCrops', () => {
  it('follows the choice, pinning included', () => {
    expect(countChangingCrops(ITEMS, {}, () => 'keep_local')).toBe(2);
    expect(countChangingCrops(ITEMS, {}, () => 'take_library')).toBe(3);
    expect(countChangingCrops(ITEMS, {}, () => 'keep_local_and_pin')).toBe(3);
  });

  it('counts a variety that changes through its crop and hidden rounding values', () => {
    const variety = item(4, [], { is_variety: true, parent_crop_id: 1, inherits_from_parent_update: true });
    const rounded = item(5, []);
    expect(countChangingCrops(
      [variety, ITEMS[0], rounded], { 5: [group('depth', 'conflict')] }, () => 'keep_local',
    )).toBe(3);
    expect(countChangingCrops([variety], {}, () => 'keep_local')).toBe(0);
  });
});
