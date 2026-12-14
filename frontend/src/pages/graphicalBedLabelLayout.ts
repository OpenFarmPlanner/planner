import type { BedTaskUrgency } from '../components/tasks/bedTaskUrgency';
import { BED_TASK_SYMBOLS } from './graphicalBedTaskStyle';
import { includesCrops, type BedCultivationEntry, type GraphicalRenderMode } from './graphicalCultivation';
import type { Rect, RectSize } from './graphicalLayoutUtils';
import { getBedLabelLayout } from './graphicalViewport';

export interface BedLabelContent {
  /** Crops listed in the bed's own crop row. */
  cropCount: number;
  /** Open tasks of the bed marker. */
  taskCount: number;
  urgency?: BedTaskUrgency | null;
  /** Whether the display mode shows tasks. */
  tasksShown: boolean;
}

/** Where a bed draws its name, task badge and detail rows, in screen pixels from its top left corner. */
export interface BedLabelGeometry {
  badgeText: string | null;
  badgeWidth: number;
  name: ReturnType<typeof getBedLabelLayout> & { top: number } | null;
  cropRow: boolean;
  taskRows: number;
  moreTasksRow: boolean;
  /** The bounds of everything the bed writes, which crop labels leave free (#2347). */
  reserved: Rect[];
}

/** The crops a bed names in its own crop row. */
export function bedCropRowEntries(crops: readonly BedCultivationEntry[], mode: GraphicalRenderMode): BedCultivationEntry[] {
  return includesCrops(mode) ? crops.filter(({ plan }) => plan.name || plan.crop !== null) : [];
}

export const BED_DETAIL_ROW_TOP = 19;
export const BED_DETAIL_ROW_HEIGHT = 15;
export const BED_TASK_BADGE_TOP = 3;
export const BED_TASK_BADGE_HEIGHT = 16;

export function getBedLabelGeometry(
  bed: RectSize,
  scale: number,
  content: BedLabelContent,
  measureBadge?: (value: string) => number,
): BedLabelGeometry {
  const width = bed.width * scale;
  const height = bed.height * scale;
  const { cropCount, taskCount, urgency } = content;
  const showTasks = content.tasksShown && taskCount > 0 && urgency && urgency !== 'completed';
  const badge = showTasks ? BED_TASK_SYMBOLS[urgency] : null;
  const badgeText = badge && width >= 64 ? `${badge} ${taskCount}` : badge;
  const measuredBadge = badgeText
    ? Math.ceil(measureBadge ? measureBadge(badgeText) : Array.from(badgeText).length * 8.1) + 8
    : 0;
  const badgeWidth = badgeText && width >= 44 && height >= 20 ? measuredBadge : 0;
  const label = getBedLabelLayout({ ...bed, width: bed.width - badgeWidth / scale }, scale);
  const detailRows = width >= 64 ? Math.max(0, Math.floor((height - 20) / 15)) : 0;
  const cropRow = detailRows >= 1 && cropCount > 0;
  const available = detailRows - Number(cropRow);
  let taskRows = 0;
  let moreTasksRow = false;
  if (available > 0 && width >= 150 && showTasks) {
    const needsMoreRow = taskCount > Math.min(2, available);
    taskRows = Math.min(taskCount, Math.max(0, Math.min(2, available - Number(needsMoreRow))));
    moreTasksRow = taskRows > 0 && needsMoreRow;
  }
  const rows = label ? Number(cropRow) + taskRows + Number(moreTasksRow) : 0;
  const name = label ? { ...label, top: rows ? 4 : label.y * scale } : null;
  const reserved: Rect[] = [];
  if (badgeWidth) reserved.push({ x: width - badgeWidth, y: BED_TASK_BADGE_TOP, width: badgeWidth, height: BED_TASK_BADGE_HEIGHT });
  else if (showTasks) reserved.push({ x: width - 8, y: 0, width: 8, height: 8 });
  if (name) reserved.push({ x: 4, y: name.top, width: name.width, height: name.fontSize });
  if (rows) reserved.push({ x: 4, y: BED_DETAIL_ROW_TOP, width: width - 8, height: (rows - 1) * BED_DETAIL_ROW_HEIGHT + 12 });
  return { badgeText, badgeWidth, name, cropRow, taskRows, moreTasksRow, reserved };
}
