import type { BulkLibraryFieldGroup, CropBulkLibraryUpdatePreview } from '../api/types';
import type { Measurements } from '../utils/measurements';
import { splitRoundingDifferences } from './cropMeasurements';

export interface BulkLibraryPreviewSplit {
  /** The preview without groups that read the same on both sides. */
  shown: CropBulkLibraryUpdatePreview;
  /** The hidden groups by crop id; applying the update aligns them with the library. */
  hidden: Readonly<Record<number, BulkLibraryFieldGroup[]>>;
}

/**
 * Hides groups whose values only differ by the rounding of converted
 * measurements, and counts the preview without them.
 */
export function splitBulkLibraryRounding(
  preview: CropBulkLibraryUpdatePreview,
  measurements: Measurements,
): BulkLibraryPreviewSplit {
  const hidden: Record<number, BulkLibraryFieldGroup[]> = {};
  if (measurements.system === 'metric') return { shown: preview, hidden };
  const isRounding = (group: BulkLibraryFieldGroup) => (
    group.changes.length > 0 && splitRoundingDifferences(group.changes, measurements).visible.length === 0
  );
  const items = preview.items.map((item) => {
    const groups = item.groups.filter(isRounding);
    if (groups.length === 0) return item;
    hidden[item.crop_id] = groups;
    const count = (classification: BulkLibraryFieldGroup['classification']) => (
      groups.filter((group) => group.classification === classification).length
    );
    return {
      ...item,
      groups: item.groups.filter((group) => !groups.includes(group)),
      safe_update_count: item.safe_update_count - count('safe_update'),
      safe_fill_count: item.safe_fill_count - count('safe_fill'),
      protected_pin_count: item.protected_pin_count - count('protected_pin'),
      conflict_count: item.conflict_count - count('conflict'),
    };
  });
  const removed = (field: 'safe_update_count' | 'safe_fill_count' | 'protected_pin_count' | 'conflict_count') => (
    preview.items.reduce((total, item, index) => total + item[field] - items[index][field], 0)
  );
  const { summary } = preview;
  return {
    shown: {
      ...preview,
      items,
      summary: {
        ...summary,
        safe_update_count: summary.safe_update_count - removed('safe_update_count'),
        safe_fill_count: summary.safe_fill_count - removed('safe_fill_count'),
        protected_pin_count: summary.protected_pin_count - removed('protected_pin_count'),
        conflict_count: summary.conflict_count - removed('conflict_count'),
        crops_with_conflicts_count: items.filter((item) => item.conflict_count > 0).length,
      },
    },
    hidden,
  };
}
