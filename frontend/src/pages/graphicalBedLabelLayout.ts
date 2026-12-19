import type { BedTaskUrgency } from '../components/tasks/bedTaskUrgency';
import { BED_TASK_SYMBOLS } from './graphicalBedTaskStyle';
import { includesCrops, type BedCultivationEntry, type GraphicalRenderMode } from './graphicalCultivation';
import { rectsOverlap, type Rect, type RectSize } from './graphicalLayoutUtils';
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
  /** A small dot stands for the bed's tasks when the badge has no room. */
  badgeDot: boolean;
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

type BadgeChoice = 'default' | 'symbol' | 'dot' | 'none';
type DetailChoice = 'all' | 'crop' | 'none';
type NameChoice = 'natural' | 'top' | 'bottom';
/** Space kept between the label and a task-count marker, matching the annotation layout. */
const OBSTACLE_CLEARANCE = 2;
const NAME_EDGE_OFFSET = 4;

interface ComposedBedLabel {
  geometry: BedLabelGeometry;
  /** The reserved bounds of the badge or dot, and of the name and rows. */
  parts: { badge: Rect[]; text: Rect[] };
}

/** The name, badge and rows in one form; with no choice made, the preferred one for a bed nothing is in the way of. */
function composeBedLabel(
  bed: RectSize, scale: number, content: BedLabelContent, measureBadge: ((value: string) => number) | undefined,
  choice: { badge: BadgeChoice; details: DetailChoice; name: NameChoice; nameHidden?: boolean },
): ComposedBedLabel {
  const width = bed.width * scale;
  const height = bed.height * scale;
  const { cropCount, taskCount, urgency } = content;
  const showTasks = content.tasksShown && taskCount > 0 && urgency && urgency !== 'completed';
  const symbol = showTasks ? BED_TASK_SYMBOLS[urgency] : null;
  const badgeText = symbol && (choice.badge === 'symbol' || width < 64 ? symbol : `${symbol} ${taskCount}`);
  const measuredBadge = badgeText
    ? Math.ceil(measureBadge ? measureBadge(badgeText) : Array.from(badgeText).length * 8.1) + 8
    : 0;
  const badgeWidth = choice.badge !== 'dot' && choice.badge !== 'none' && badgeText && width >= 44 && height >= 20
    ? measuredBadge : 0;
  const badgeDot = Boolean(showTasks) && badgeWidth === 0 && choice.badge !== 'none';
  const label = choice.nameHidden ? null : getBedLabelLayout({ ...bed, width: bed.width - badgeWidth / scale }, scale);
  const detailRows = width >= 64 && choice.details !== 'none' ? Math.max(0, Math.floor((height - 20) / 15)) : 0;
  const cropRow = Boolean(label) && detailRows >= 1 && cropCount > 0;
  const available = detailRows - Number(cropRow);
  let taskRows = 0;
  let moreTasksRow = false;
  if (choice.details === 'all' && available > 0 && width >= 150 && showTasks) {
    const needsMoreRow = taskCount > Math.min(2, available);
    taskRows = Math.min(taskCount, Math.max(0, Math.min(2, available - Number(needsMoreRow))));
    moreTasksRow = taskRows > 0 && needsMoreRow;
  }
  const rows = label ? Number(cropRow) + taskRows + Number(moreTasksRow) : 0;
  const top = !label ? 0 : rows || choice.name === 'top' ? NAME_EDGE_OFFSET
    : choice.name === 'bottom' ? height - NAME_EDGE_OFFSET - label.fontSize : label.y * scale;
  const name = label ? { ...label, top } : null;
  const badge: Rect[] = badgeWidth
    ? [{ x: width - badgeWidth, y: BED_TASK_BADGE_TOP, width: badgeWidth, height: BED_TASK_BADGE_HEIGHT }]
    : badgeDot ? [{ x: width - 8, y: 0, width: 8, height: 8 }] : [];
  // A bed label is always a horizontal line (`getBedLabelLayout` returns rotation 0), so these strips are what is drawn.
  const text: Rect[] = [];
  if (name) text.push({ x: 4, y: name.top, width: name.width, height: name.fontSize });
  if (rows) text.push({ x: 4, y: BED_DETAIL_ROW_TOP, width: width - 8, height: (rows - 1) * BED_DETAIL_ROW_HEIGHT + 12 });
  return {
    geometry: { badgeText, badgeWidth, badgeDot, name, cropRow, taskRows, moreTasksRow, reserved: [...badge, ...text] },
    parts: { badge, text },
  };
}

const isClear = (rects: readonly Rect[], obstacles: readonly Rect[]) =>
  !rects.some(rect => obstacles.some(obstacle => rectsOverlap(rect, obstacle, OBSTACLE_CLEARANCE)));

const TEXT_FORMS: ReadonlyArray<{ details: DetailChoice; name: NameChoice; nameHidden?: boolean }> = [
  { details: 'all', name: 'natural' }, { details: 'crop', name: 'natural' }, { details: 'none', name: 'natural' },
  { details: 'none', name: 'top' }, { details: 'none', name: 'bottom' }, { details: 'none', name: 'natural', nameHidden: true },
];

/**
 * Lays out a bed's name, task badge and rows. `obstacles` are task-count markers of individual
 * plantings in screen pixels from the bed's top left corner. Each part keeps clear of them by
 * showing less (fewer rows, the symbol alone, a dot), moving the name, and finally hiding (#2665).
 */
export function getBedLabelGeometry(
  bed: RectSize,
  scale: number,
  content: BedLabelContent,
  measureBadge?: (value: string) => number,
  obstacles: readonly Rect[] = [],
): BedLabelGeometry {
  const compose = (choice: Parameters<typeof composeBedLabel>[4]) => composeBedLabel(bed, scale, content, measureBadge, choice);
  const full = { details: 'all', name: 'natural' } as const;
  if (!obstacles.length) return compose({ badge: 'default', ...full }).geometry;
  const badges: BadgeChoice[] = ['default', 'symbol', 'dot', 'none'];
  const badge = badges.find(choice => isClear(compose({ badge: choice, ...full }).parts.badge, obstacles)) ?? 'none';
  const forms = TEXT_FORMS.map(form => compose({ badge, ...form }));
  return (forms.find(form => isClear(form.parts.text, obstacles)) ?? forms[forms.length - 1]).geometry;
}
