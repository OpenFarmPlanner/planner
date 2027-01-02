import type { BulkLibraryFieldGroup, BulkLibraryGroupDecision, BulkLibraryPreviewItem } from '../api/types';
import { isGroupPullBlocked } from './publicCropSync';

/**
 * How many of the eligible crops the update changes with the current choice,
 * counted as the server counts "updated". `hidden` are the rounding-only groups,
 * which always take the library value.
 */
export function countChangingCrops(
  items: readonly BulkLibraryPreviewItem[],
  hidden: Readonly<Record<number, BulkLibraryFieldGroup[]>>,
  decisionFor: (cropId: number, groupName: string) => BulkLibraryGroupDecision,
): number {
  const changed = new Set<number>();
  // General crops first: a variety can change through the update of its crop.
  for (const item of [...items].sort((a, b) => Number(a.is_variety) - Number(b.is_variety))) {
    const parentChanges = item.parent_crop_id !== null && changed.has(item.parent_crop_id);
    const rounding = hidden[item.crop_id] ?? [];
    const changes = [...item.groups, ...rounding].some((group) => {
      if (group.classification === 'protected_pin') return false;
      if (group.classification !== 'conflict') return group.writes_library_value;
      const decision = rounding.includes(group)
        ? (isGroupPullBlocked(group) ? 'keep_local' : 'take_library')
        : decisionFor(item.crop_id, group.group);
      if (decision === 'keep_local_and_pin') return group.pinnable;
      return decision === 'take_library' && group.writes_library_value;
    });
    if (changes || (parentChanges && item.inherits_from_parent_update)) changed.add(item.crop_id);
  }
  return changed.size;
}
