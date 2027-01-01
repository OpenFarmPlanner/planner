/**
 * Which beds change with the length of their parcel, and where they lie afterwards (#3358, #3364).
 *
 * Frontend twin of `farm/services/beds_follow_parcel.py` and `bed_positions.py`, pinned to them by
 * `tests/fixtures/beds_follow_parcel.json`. It only previews an edit in Graphic; the server decides.
 */
import type { Bed, BedLayoutEntry, Field, PlantingPlan } from '../api/types';
import { cropLayoutParent } from '../planting-plans/cropLayoutPlacement';
import {
  layoutIntersectsRect, layoutPartBounds, layoutRect, plantLayoutPieces,
} from '../planting-plans/plantLayouts';
import type { MetricRect } from '../components/hierarchy/utils/growingAreaGeometry';
import { storedBedUnitsPerMeter } from './graphicalAreaGeometry';
import type { Point } from './graphicalFieldsGeometry';

/** Half of 0.01 ft in nanometres: a length entered from its rounded display is the same length. */
const SAME_LENGTH_TOLERANCE_NM = 1_524_000;
const SAME_LENGTH_TOLERANCE_M = SAME_LENGTH_TOLERANCE_NM / 1e9;
const POSITION_TOLERANCE_M = 1e-6;
const MIN_BED_AREA_SQM = 0.01;
const AREA_ROUNDING_SQM = 0.05;

interface ParcelSize { lengthM: number; widthM: number }

export interface ParcelBed {
  id: number;
  lengthM: number | null;
  widthM: number | null;
  areaSqm: number | null;
  across: boolean;
  /** The saved place in metres from the parcel's origin; null while Graphic arranges the bed. */
  place: Point | null;
}

export interface ParcelCrops {
  /** Crop layouts drawn directly on the parcel: their bounds and whether a bed would cover them. */
  layouts: readonly { bounds: MetricRect; covers: (bed: MetricRect) => boolean }[];
  plants: readonly Point[];
}

export interface FollowedBed { lengthM: number | null; place: Point | null }

const nanometres = (value: number) => Math.round(value * 1e9);
const isLonger = (a: number, b: number) => nanometres(a) - nanometres(b) > SAME_LENGTH_TOLERANCE_NM;
const isSameLength = (a: number, b: number) => !isLonger(a, b) && !isLonger(b, a);
const positive = (value: number | null | undefined): value is number => Boolean(value && value > 0);

function reachesParcelEnd(lengthM: number, from: ParcelSize, to: ParcelSize): boolean {
  if (isSameLength(lengthM, from.lengthM)) return true;
  if (to.lengthM >= from.lengthM || !isLonger(lengthM, to.lengthM)) return false;
  // Longer than the parcel was, yet within its width: the bed runs across.
  return !(isLonger(lengthM, from.lengthM) && !isLonger(lengthM, from.widthM));
}

function follows(bed: ParcelBed, from: ParcelSize, to: ParcelSize): boolean {
  if (bed.across || !positive(bed.lengthM) || !positive(bed.widthM) || !reachesParcelEnd(bed.lengthM, from, to)) {
    return false;
  }
  const area = to.lengthM * bed.widthM;
  return area >= MIN_BED_AREA_SQM
    && (to.lengthM < from.lengthM || area <= to.lengthM * to.widthM + AREA_ROUNDING_SQM);
}

const overlap = (start: number, extent: number, other: number, otherExtent: number) =>
  start + extent > other + POSITION_TOLERANCE_M && other + otherExtent > start + POSITION_TOLERANCE_M;

/** The free start between 0 and `room` nearest to the bed; the smaller one of two. */
function nearestStart(bed: MetricRect, obstacles: readonly MetricRect[], room: number): number | null {
  const target = Math.min(Math.max(bed.y, 0), room);
  let below = target;
  let above = target;
  const blocked = obstacles.map(item => ({ start: item.y - bed.height, end: item.y + item.height }));
  for (const { start, end } of [...blocked].sort((a, b) => a.start - b.start)) {
    if (start + POSITION_TOLERANCE_M < above && above < end - POSITION_TOLERANCE_M) above = end;
  }
  for (const { start, end } of blocked.sort((a, b) => b.end - a.end)) {
    if (start + POSITION_TOLERANCE_M < below && below < end - POSITION_TOLERANCE_M) below = start;
  }
  const free = [below, above].filter(start => start >= -POSITION_TOLERANCE_M && start <= room + POSITION_TOLERANCE_M);
  if (!free.length) return null;
  const nearest = free.reduce((best, start) => (Math.abs(start - bed.y) < Math.abs(best - bed.y) ? start : best));
  return Math.min(Math.max(nearest, 0), room);
}

/** Moves the beds that stick out to their free places, the one nearest to the origin first. */
function moveInside(
  beds: Map<number, MetricRect>, movable: ReadonlySet<number>, obstacles: readonly MetricRect[], parcelLengthM: number,
): void {
  const sticking = [...movable].flatMap(id => {
    const bed = beds.get(id)!;
    const free = parcelLengthM - bed.height;
    const room = Math.max(free, 0);
    const inside = bed.y >= -POSITION_TOLERANCE_M && bed.y <= room + POSITION_TOLERANCE_M;
    return free < -SAME_LENGTH_TOLERANCE_M || inside ? [] : [{ id, bed, room }];
  }).sort((a, b) => a.bed.y - b.bed.y || a.id - b.id);
  for (const { id, bed, room } of sticking) {
    const beside = (other: MetricRect) => overlap(bed.x, bed.width, other.x, other.width);
    const others = [...beds].flatMap(([key, other]) => (key !== id && beside(other) ? [other] : []));
    const start = nearestStart(bed, [...others, ...obstacles.filter(beside)], room);
    if (start !== null) beds.set(id, { ...bed, y: start });
  }
}

function arrange(
  beds: readonly ParcelBed[], following: ReadonlySet<number>, crops: ParcelCrops, shortens: boolean, to: ParcelSize,
): Map<number, MetricRect> {
  const rects = new Map<number, MetricRect>();
  const movable = new Set<number>();
  for (const bed of beds) {
    const lengthM = following.has(bed.id) ? to.lengthM : bed.lengthM;
    if (!bed.place || !positive(lengthM) || !positive(bed.widthM)) continue;
    const size = bed.across ? { width: lengthM, height: bed.widthM } : { width: bed.widthM, height: lengthM };
    rects.set(bed.id, { ...bed.place, ...size });
    if (!bed.across && (shortens || following.has(bed.id))) movable.add(bed.id);
  }
  moveInside(rects, movable, [
    ...crops.layouts.map(layout => layout.bounds), ...crops.plants.map(plant => ({ ...plant, width: 0, height: 0 })),
  ], to.lengthM);
  return rects;
}

/** A longer parcel never fails because of its beds: those that cannot grow stay. */
function withRoom(
  beds: readonly ParcelBed[], following: ReadonlySet<number>, crops: ParcelCrops, to: ParcelSize,
): ReadonlySet<number> {
  let growing = following;
  if (crops.layouts.length) {
    const rects = arrange(beds, following, crops, false, to);
    growing = new Set([...following].filter(id => {
      const rect = rects.get(id);
      return rect && !crops.layouts.some(layout => layout.covers(rect));
    }));
  }
  const total = beds.reduce((sum, bed) => sum + (positive(bed.lengthM) && positive(bed.widthM)
    ? (growing.has(bed.id) ? to.lengthM : bed.lengthM) * bed.widthM : bed.areaSqm ?? 0), 0);
  return total > to.lengthM * to.widthM + POSITION_TOLERANCE_M ? new Set() : growing;
}

/** Every bed after the change, or null when the length of the parcel stays. */
export function followParcelLength(
  from: ParcelSize, to: ParcelSize, beds: readonly ParcelBed[], crops: ParcelCrops,
): Map<number, FollowedBed> | null {
  if (isSameLength(from.lengthM, to.lengthM)) return null;
  const shortens = to.lengthM < from.lengthM;
  let following: ReadonlySet<number> = new Set(beds.filter(bed => follows(bed, from, to)).map(bed => bed.id));
  if (!shortens && following.size) following = withRoom(beds, following, crops, to);
  const rects = arrange(beds, following, crops, shortens, to);
  return new Map(beds.map(bed => {
    const rect = rects.get(bed.id);
    return [bed.id, {
      lengthM: following.has(bed.id) ? to.lengthM : bed.lengthM,
      place: rect ? { x: rect.x, y: rect.y } : bed.place,
    }];
  }));
}

/** The crops of the loaded season that are placed directly on the parcel. */
export function directParcelCrops(parcelId: number, plans: readonly PlantingPlan[]): ParcelCrops {
  const direct = plans.filter(plan => plan.parcel === parcelId);
  return {
    layouts: direct.flatMap(plan => {
      const parent = cropLayoutParent(plan);
      if (!plan.layout || parent?.kind !== 'field' || parent.id !== parcelId) return [];
      return plantLayoutPieces(plan.layout).map(piece => ({
        bounds: layoutPartBounds(piece),
        covers: (bed: MetricRect) => layoutIntersectsRect(
          layoutRect(piece), bed, piece.angle_deg === undefined ? undefined : Number(piece.angle_deg),
        ),
      }));
    }),
    plants: direct.flatMap(plan => (plan.individual_positions ?? []).map(stem => ({ x: stem.x_m, y: stem.y_m }))),
  };
}

export interface ParcelBedPreview {
  lengths: ReadonlyMap<number, number>;
  layouts: Readonly<Record<number, BedLayoutEntry>>;
}

/** The beds of a parcel as they would be drawn with its edited size, always from the saved state. */
export function previewParcelBeds(
  parcel: Field, size: ParcelSize, beds: readonly Bed[], layouts: Readonly<Record<number, BedLayoutEntry>>,
  crops: ParcelCrops,
): ParcelBedPreview | null {
  const { length_m: lengthM, width_m: widthM } = parcel;
  if (!positive(lengthM) || !positive(widthM) || !positive(size.lengthM) || !positive(size.widthM)) return null;
  const before = storedBedUnitsPerMeter(parcel);
  const after = storedBedUnitsPerMeter({ ...parcel, length_m: size.lengthM, width_m: size.widthM });
  if (!before || !after) return null;
  const followed = followParcelLength({ lengthM, widthM }, size, beds.flatMap(bed => {
    if (bed.id === undefined || bed.field !== parcel.id) return [];
    const saved = layouts[bed.id];
    const measured = (bed.geometry?.measurement_basis ?? 'dimensions') === 'dimensions';
    return [{
      id: bed.id, lengthM: measured ? bed.length_m ?? null : null, widthM: measured ? bed.width_m ?? null : null,
      areaSqm: Number(bed.area_sqm ?? 0), across: Boolean(saved?.runs_across_parcel),
      place: saved ? { x: saved.x / before.x, y: saved.y / before.y } : null,
    }];
  }), crops);
  if (!followed) return null;
  const lengths = new Map<number, number>();
  const moved: Record<number, BedLayoutEntry> = {};
  for (const [id, bed] of followed) {
    if (bed.lengthM !== null) lengths.set(id, bed.lengthM);
    if (bed.place) moved[id] = { ...layouts[id], x: bed.place.x * after.x, y: bed.place.y * after.y };
  }
  return { lengths, layouts: moved };
}

/** The beds with the lengths of a preview. */
export function withPreviewedLengths(beds: Bed[], preview: ParcelBedPreview | null): Bed[] {
  if (!preview) return beds;
  return beds.map(bed => {
    const lengthM = bed.id === undefined ? undefined : preview.lengths.get(bed.id);
    return lengthM === undefined || lengthM === bed.length_m ? bed
      : { ...bed, length_m: lengthM, area_sqm: lengthM * (bed.width_m ?? 0) };
  });
}
