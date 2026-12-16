import type { BedTaskUrgency } from '../components/tasks/bedTaskUrgency';
import { BED_TASK_SYMBOLS } from './graphicalBedTaskStyle';
import type { GraphicalIndividualPlant } from './graphicalIndividualPlants';
import { AGGREGATE_TASK_MARKER_HEIGHT, measureTaskMarker } from './graphicalLabelFonts';
import type { Position, Rect, RectSize } from './graphicalLayoutUtils';
import { AGGREGATE_MIN_TASK_STEMS, aggregateDenseStems, isInViewport } from './individualPlantAggregation';

/** A task-count marker of an individually placed plan, centred on `point` (world pixels). */
export interface TaskMarker {
  planId: number;
  /** The plant the marker is drawn at; an aggregate marker names its anchor plant. */
  stemId: string;
  point: Position;
  /** Screen pixels: the marker keeps its size at every zoom level (#2562). */
  size: RectSize;
  aggregate: boolean;
}

export interface TaskMarkerOptions {
  /** The Tasks view draws one group marker per plan; other views draw one marker at the first visible plant. */
  tasksOnly: boolean;
  zoom: number;
  /** The visible world rectangle. */
  viewport?: Rect;
  /** A plan being placed is drawn from its draft and has no marker. */
  draftPlanId?: number | null;
  selectedStemIds: ReadonlySet<string>;
  summaries: ReadonlyMap<number, { outstanding: number; urgency: BedTaskUrgency | null }>;
  measureText: (value: string) => number;
}

/**
 * The task-count markers the individual-plants layer draws (#2562), one per plan: at the group centre
 * in the Tasks view when its plants are aggregated, otherwise at the plan's first visible plant. Dense
 * plans of the other views draw a plain count, which is no task marker. This follows the layer's rules
 * so labels can reserve exactly what is drawn (#2665).
 */
export function planTaskMarkers(plants: readonly GraphicalIndividualPlant[], options: TaskMarkerOptions): TaskMarker[] {
  const { tasksOnly, zoom, viewport, draftPlanId, selectedStemIds, summaries, measureText } = options;
  const drawn = plants.filter(plant => plant.plan.id !== draftPlanId);
  const canopyPlans = new Set(drawn.flatMap(({ plan }) => Number(plan.estimated_canopy_diameter_m ?? 0) > 0 ? [plan.id] : []));
  const aggregates = aggregateDenseStems(
    drawn.map(plant => ({ plant, planId: plant.plan.id, selected: selectedStemIds.has(plant.stemId) })),
    item => item.plant.rect, tasksOnly ? Math.min(zoom, 1) : zoom, planId => canopyPlans.has(planId),
    { preserveSelection: !tasksOnly, viewport,
      ...(tasksOnly && { minimum: AGGREGATE_MIN_TASK_STEMS, maximumSpacing: Infinity }) },
  );
  const markers: TaskMarker[] = [];
  const claimed = new Set<number>();
  for (const plant of drawn) {
    const planId = plant.plan.id;
    const summary = summaries.get(planId);
    if (claimed.has(planId) || !summary?.outstanding || !summary.urgency) continue;
    const text = `${BED_TASK_SYMBOLS[summary.urgency]} ${summary.outstanding}`;
    const aggregate = aggregates.get(planId);
    if (aggregate) {
      claimed.add(planId);
      if (tasksOnly) {
        markers.push({ planId, stemId: aggregate.stem.plant.stemId, point: aggregate.centre, aggregate: true,
          size: measureTaskMarker(text, measureText, AGGREGATE_TASK_MARKER_HEIGHT) });
      }
    } else if (isInViewport(plant.rect, viewport)) {
      claimed.add(planId);
      markers.push({ planId, stemId: plant.stemId, point: plant.rect, aggregate: false,
        size: measureTaskMarker(text, measureText) });
    }
  }
  return markers;
}

/** A marker's bounds in the coordinates of `project` (the screen, from the canvas origin). */
export function taskMarkerBounds(marker: TaskMarker, centre: Position): Rect {
  return { x: centre.x - marker.size.width / 2, y: centre.y - marker.size.height / 2, ...marker.size };
}
