import { rectsOverlap, type Position, type Rect, type RectSize } from './graphicalLayoutUtils';
import { annotationLabelHeight, AREA_ANNOTATION_FONTS, type GraphicalLabelFont } from './graphicalLabelFonts';

/** One complete text a label may show, with its width measured in the label's font. */
export interface AnnotationText {
  text: string;
  width: number;
}

export interface AreaAnnotationBadge {
  text: string;
  width: number;
  testId?: string;
}

export interface AreaAnnotationSubject {
  key: string;
  testId: string;
  kind: 'location' | 'field' | 'layout';
  /**
   * Complete texts in order of preference, such as crop and variety before the crop alone:
   * the first one with room is shown, otherwise none (#2347). Names are never cut.
   */
  texts: readonly AnnotationText[];
  /** Optional inline chip shown right beside the label text (e.g. unmeasured parcel placeholder, #2631). */
  badge?: AreaAnnotationBadge;
  footprint: Rect;
  gaps: readonly Rect[];
  parentKeys?: readonly string[];
  /** Effective typography used to measure and draw this label (#2562). */
  font?: GraphicalLabelFont;
  /** Selected subjects get higher placement priority within their kind without forcing overlap (#2562). */
  selected?: boolean;
}

export interface AreaAnnotationObstacle {
  rect: Rect;
  /** A parcel's label may sit inside that parcel, provided its contents are clear. */
  owner?: string;
}

export interface AreaAnnotation {
  subject: AreaAnnotationSubject;
  text: string;
  rect: Rect;
  placement: 'inside' | 'gap' | 'outside';
  leader?: [Position, Position];
}

const CELL_SIZE = 64;
/** Text inset within a label box; the box adds one pixel so a measured text never touches its edge. */
export const ANNOTATION_TEXT_INSET = { x: 6, y: 4 } as const;
export const ANNOTATION_BADGE_GAP = 6;
export const ANNOTATION_BADGE_PADDING_X = 6;
const LABEL_INSET = 6;
const LEADER_LENGTH = 9;
/** Site and parcel names claim their space before crop labels. */
const KIND_PRIORITY: Record<AreaAnnotationSubject['kind'], number> = { location: 0, field: 1, layout: 2 };
const CLEARANCE = 2;

function containsRect(container: Rect, item: Rect, margin = 0): boolean {
  return item.x >= container.x + margin && item.y >= container.y + margin
    && item.x + item.width <= container.x + container.width - margin
    && item.y + item.height <= container.y + container.height - margin;
}

function clipRect(a: Rect, b: Rect): Rect | null {
  const x = Math.max(a.x, b.x);
  const y = Math.max(a.y, b.y);
  const width = Math.min(a.x + a.width, b.x + b.width) - x;
  const height = Math.min(a.y + a.height, b.y + b.height) - y;
  return width > 0 && height > 0 ? { x, y, width, height } : null;
}

function collisionIndex(view: Rect) {
  const cells = new Map<string, AreaAnnotationObstacle[]>();
  const large: AreaAnnotationObstacle[] = [];
  const cellsFor = (rect: Rect, padding = 0) => {
    const bounds = clipRect(view, {
      x: rect.x - padding, y: rect.y - padding, width: rect.width + 2 * padding, height: rect.height + 2 * padding,
    });
    if (!bounds) return [];
    const indices: string[] = [];
    for (let column = Math.floor(bounds.x / CELL_SIZE); column <= Math.floor((bounds.x + bounds.width) / CELL_SIZE); column += 1) {
      for (let row = Math.floor(bounds.y / CELL_SIZE); row <= Math.floor((bounds.y + bounds.height) / CELL_SIZE); row += 1) {
        indices.push(`${column}:${row}`);
      }
    }
    return indices;
  };
  return {
    add(obstacle: AreaAnnotationObstacle) {
      const keys = cellsFor(obstacle.rect, CLEARANCE);
      if (keys.length > 16) {
        large.push(obstacle);
        return;
      }
      for (const key of keys) {
        const entries = cells.get(key);
        if (entries) entries.push(obstacle);
        else cells.set(key, [obstacle]);
      }
    },
    overlaps(rect: Rect, subject: AreaAnnotationSubject) {
      const collides = (other: AreaAnnotationObstacle) => other.owner !== subject.key
        && !(other.owner && subject.parentKeys?.includes(other.owner)) && rectsOverlap(rect, other.rect, CLEARANCE);
      return large.some(collides) || cellsFor(rect).some(key => cells.get(key)?.some(collides));
    },
  };
}

function labelCandidates(container: Rect, size: RectSize, inset: number): Rect[] {
  if (container.width < size.width + 2 * inset || container.height < size.height + 2 * inset) return [];
  const left = container.x + inset;
  const top = container.y + inset;
  const right = container.x + container.width - inset - size.width;
  const bottom = container.y + container.height - inset - size.height;
  const middleX = (left + right) / 2;
  const middleY = (top + bottom) / 2;
  return [[left, top], [middleX, top], [right, top], [middleX, middleY], [left, middleY],
    [right, middleY], [left, bottom], [middleX, bottom], [right, bottom]]
    .map(([x, y]) => ({ x, y, ...size }));
}

function outsideCandidates(area: Rect, size: RectSize, shown: Rect): Array<{ rect: Rect; leader: [Position, Position] }> {
  const result: Array<{ rect: Rect; leader: [Position, Position] }> = [];
  const right = area.x + area.width;
  const bottom = area.y + area.height;
  const add = (x: number, y: number, start: Position, end: Position) => {
    result.push({ rect: { x, y, ...size }, leader: [start, end] });
  };
  for (const fraction of [0.5, 0.25, 0.75]) {
    const x = shown.x + fraction * shown.width;
    add(x - size.width / 2, area.y - LEADER_LENGTH - size.height, { x, y: area.y }, { x, y: area.y - LEADER_LENGTH });
    add(x - size.width / 2, bottom + LEADER_LENGTH, { x, y: bottom }, { x, y: bottom + LEADER_LENGTH });
  }
  for (const fraction of [0.5, 0.25, 0.75]) {
    const y = shown.y + fraction * shown.height;
    add(right + LEADER_LENGTH, y - size.height / 2, { x: right, y }, { x: right + LEADER_LENGTH, y });
    add(area.x - LEADER_LENGTH - size.width, y - size.height / 2, { x: area.x, y }, { x: area.x - LEADER_LENGTH, y });
  }
  return result;
}

function leaderBounds([start, b]: [Position, Position], trimStart = false): Rect {
  const fraction = trimStart ? (CLEARANCE + 1) / LEADER_LENGTH : 0;
  const a = { x: start.x + (b.x - start.x) * fraction, y: start.y + (b.y - start.y) * fraction };
  return { x: Math.min(a.x, b.x) - 0.5, y: Math.min(a.y, b.y) - 0.5,
    width: Math.abs(a.x - b.x) + 1, height: Math.abs(a.y - b.y) + 1 };
}

type CollisionIndex = ReturnType<typeof collisionIndex>;

function placeAnnotation(
  subject: AreaAnnotationSubject, size: RectSize, shown: Rect, view: Rect, collisions: CollisionIndex,
): Pick<AreaAnnotation, 'rect' | 'placement' | 'leader'> | null {
  const clear = (rect: Rect) => containsRect(view, rect, 4) && !collisions.overlaps(rect, subject);
  const findOutside = () => outsideCandidates(subject.footprint, size, shown)
    .find(candidate => clear(candidate.rect) && clear(leaderBounds(candidate.leader, true)));
  const edge = subject.kind === 'layout' ? findOutside() : undefined;
  const interior = edge ? undefined : labelCandidates(subject.footprint, size, LABEL_INSET).find(clear)
    ?? labelCandidates(shown, size, LABEL_INSET).find(clear);
  const nearbyGaps = edge || interior ? [] : subject.gaps.filter(gap => clipRect(gap, view))
    .sort((a, b) => b.width * b.height - a.width * a.height || a.y - b.y || a.x - b.x).slice(0, 20);
  const gap = nearbyGaps.flatMap(space => labelCandidates(clipRect(space, view) ?? space, size, CLEARANCE + 2))
    .find(candidate => containsRect(subject.footprint, candidate, CLEARANCE) && clear(candidate));
  const outside = edge ?? (interior || gap || subject.kind === 'layout' ? undefined : findOutside());
  const rect = outside?.rect ?? interior ?? gap;
  if (!rect) return null;
  return { rect, placement: outside ? 'outside' : interior ? 'inside' : 'gap', leader: outside?.leader };
}

/** Names are laid out in screen pixels. None of the input footprints are changed. */
export function layoutAreaAnnotations(
  subjects: readonly AreaAnnotationSubject[], obstacles: readonly AreaAnnotationObstacle[], viewport: RectSize,
): AreaAnnotation[] {
  const view = { x: 0, y: 0, ...viewport };
  const collisions = collisionIndex(view);
  obstacles.forEach(collisions.add);
  const placed: AreaAnnotation[] = [];
  const ordered = [...subjects].sort((a, b) => KIND_PRIORITY[a.kind] - KIND_PRIORITY[b.kind]
    || Number(Boolean(b.selected)) - Number(Boolean(a.selected))
    || a.key.localeCompare(b.key, 'en'));
  for (const subject of ordered) {
    const shown = clipRect(subject.footprint, view);
    if (!shown || shown.width < 4 || shown.height < 4) continue;
    const labelHeight = annotationLabelHeight(subject.font ?? AREA_ANNOTATION_FONTS[subject.kind], ANNOTATION_TEXT_INSET.y);
    const badgeExtraWidth = subject.badge
      ? ANNOTATION_BADGE_GAP + Math.ceil(subject.badge.width) + 2 * ANNOTATION_BADGE_PADDING_X
      : 0;
    for (const { text, width } of subject.texts) {
      if (!text.trim()) continue;
      const size = {
        width: Math.ceil(width) + badgeExtraWidth + 2 * ANNOTATION_TEXT_INSET.x + 1,
        height: labelHeight,
      };
      // A crop label is shown only while its layout's visible footprint is at least as large as the
      // label, so a zoomed-out or tiny layout keeps its colored geometry free (#2347).
      if (subject.kind === 'layout' && size.width * size.height > shown.width * shown.height) continue;
      const placement = placeAnnotation(subject, size, shown, view, collisions);
      if (!placement) continue;
      placed.push({ subject, text, ...placement });
      collisions.add({ rect: placement.rect });
      if (placement.leader) collisions.add({ rect: leaderBounds(placement.leader) });
      break;
    }
  }
  return placed;
}
