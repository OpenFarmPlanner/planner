import { useRef, useState } from 'react';
import { useTheme } from '@mui/material/styles';
import { Circle, Group, Rect, Text } from 'react-konva';
import type Konva from 'konva';
import type { KonvaEventObject } from 'konva/lib/Node';
import type { StemCoordinates } from '../api/types';
import type { BedTaskUrgency } from '../components/tasks/bedTaskUrgency';
import { bedTaskColors, BED_TASK_SYMBOLS } from './graphicalBedTaskStyle';
import type { BedCultivationEntry } from './graphicalCultivation';
import { graphicalPlantColors } from './graphicalDisplayStyle';
import { FIELD_WORLD_PX_PER_METER } from './graphicalFieldsGeometry';
import { hasShift } from './graphicalAreaDrag';
import { canvasToStem, stemToCanvas, type PlacementDimensions } from './individualPlantGeometry';
import type { GraphicalRotation, Position, Rect as CanvasRect } from './graphicalLayoutUtils';
import type { PlantSnapResult } from './individualPlantSnapping';

export interface CanvasStem extends StemCoordinates {
  key: string;
  planId: number | null;
  canopy: number;
  selected: boolean;
  objectKey?: string;
  urgency?: BedTaskUrgency;
  phase?: BedCultivationEntry['phase'];
  phaseColor?: string;
  neutralCrop?: boolean;
  label?: { name: string; x: number; y: number; width: number; height: number };
}

type Press = KonvaEventObject<MouseEvent | TouchEvent>;

/** Fewer stems of a plan are always drawn one by one. */
const AGGREGATE_MIN_STEMS = 12;
/** Mean screen distance between a plan's stems below which they are drawn as one count. */
const AGGREGATE_MAX_SPACING_PX = 6;

interface StemAggregate {
  planId: number;
  count: number;
  centre: Position;
  bounds: CanvasRect;
  stem: CanvasStem;
}

/**
 * Dense genuine plants of one plan at low zoom (#1582): one marker with their count
 * instead of a pile of overlapping points. Only a display; nothing is stored, and a
 * plan being edited, dragged, saved or with a selected stem is always drawn in full.
 */
function aggregateDenseStems(stems: readonly CanvasStem[], toCanvas: (stem: CanvasStem) => Position | null,
  zoom: number, keepPlan: (planId: number) => boolean): Map<number, StemAggregate> {
  const byPlan = new Map<number, { stem: CanvasStem; point: Position }[]>();
  for (const stem of stems) {
    if (stem.planId === null) continue;
    const point = toCanvas(stem);
    if (!point) continue;
    const items = byPlan.get(stem.planId) ?? [];
    items.push({ stem, point });
    byPlan.set(stem.planId, items);
  }
  const result = new Map<number, StemAggregate>();
  for (const [planId, items] of byPlan) {
    if (items.length < AGGREGATE_MIN_STEMS || keepPlan(planId) || items.some(item => item.stem.selected)) continue;
    const xs = items.map(item => item.point.x);
    const ys = items.map(item => item.point.y);
    const bounds = { x: Math.min(...xs), y: Math.min(...ys), width: Math.max(...xs) - Math.min(...xs),
      height: Math.max(...ys) - Math.min(...ys) };
    // A single row has no area, so its length per plant bounds the spacing from below.
    const spacing = Math.max(Math.sqrt(bounds.width * bounds.height / items.length),
      Math.max(bounds.width, bounds.height) / items.length) * zoom;
    if (spacing >= AGGREGATE_MAX_SPACING_PX) continue;
    result.set(planId, {
      planId, count: items.length, bounds, stem: items[0].stem,
      centre: { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 },
    });
  }
  return result;
}

const setCursor = (event: KonvaEventObject<MouseEvent>, cursor: string) => {
  const container = event.target.getStage()?.container();
  if (container) container.style.cursor = cursor;
};

export function GraphicalIndividualPlantsLayer({
  field, surface, rotation, stems, zoom, editablePlanId, draggablePlanIds, captureStems, onSelect, onMove, onMoveWorld, onDragPreview,
  resolveDragPoint, onDragReapply, shouldCancelDrag, visibleRect, activeDragKey, pendingPlanIds, onZoomTo,
}: {
  field: PlacementDimensions;
  surface: CanvasRect;
  rotation: GraphicalRotation;
  stems: CanvasStem[];
  zoom: number;
  visibleRect?: CanvasRect;
  activeDragKey?: string;
  editablePlanId?: number | null;
  /** Saved plans whose stems can be dragged directly, in graphic edit mode (#1579). */
  draggablePlanIds?: ReadonlySet<number>;
  /** Saved plans whose move is being saved; a dropped stem stays where it was dropped meanwhile (#1787). */
  pendingPlanIds?: ReadonlySet<number>;
  /**
   * Every stem takes its own pointer gestures, even while it cannot be dragged (a move is
   * saving or the plan has a panel draft), so they never reach the bed or parcel below.
   */
  captureStems?: boolean;
  onSelect?: (stem: CanvasStem) => void;
  onMove: (key: string, position: StemCoordinates) => void;
  onMoveWorld?: (key: string, point: Position) => void;
  onDragPreview?: (key: string, point: Position | null) => void;
  resolveDragPoint?: (stem: CanvasStem, raw: Position, previous: string | null, bypass: boolean) => PlantSnapResult;
  onDragReapply?: (apply: ((bypass: boolean) => void) | null) => void;
  shouldCancelDrag?: () => boolean;
  /** Zooms to a world rectangle; a dense plan's count marker zooms to its plants. */
  onZoomTo?: (rect: CanvasRect) => void;
}) {
  const theme = useTheme();
  const press = useRef<{ target: Press['target']; position: Position } | null>(null);
  const drag = useRef<{ key: string; target: string | null; apply: (bypass: boolean) => void } | null>(null);
  // Where a saved stem was dropped, shown until its plan's save settles: the confirmed
  // data then takes over, or the restored one after a failure. No frame at the old place.
  const [dropped, setDropped] = useState<Record<string, { planId: number; position: Position }>>({});
  const [settledPending, setSettledPending] = useState(pendingPlanIds);
  if (settledPending !== pendingPlanIds) {
    setSettledPending(pendingPlanIds);
    if (Object.values(dropped).some(item => !pendingPlanIds?.has(item.planId))) {
      setDropped(Object.fromEntries(Object.entries(dropped).filter(([, item]) => pendingPlanIds?.has(item.planId))));
    }
  }

  const beginPress = (event: Press) => {
    const position = event.target.getStage()?.getPointerPosition();
    press.current = position
      && (!('touches' in event.evt) ? event.evt.button === 0 : event.evt.touches.length === 1)
      ? { target: event.target, position } : null;
  };
  const click = (event: Press, onClick: () => void) => {
    const start = press.current;
    const end = event.target.getStage()?.getPointerPosition();
    press.current = null;
    if (start?.target === event.target && end
      && Math.hypot(end.x - start.position.x, end.y - start.position.y) <= 8) {
      event.cancelBubble = true;
      onClick();
    }
  };
  const move = (event: Press) => {
    const current = event.target.getStage()?.getPointerPosition();
    const start = press.current?.position;
    if (('touches' in event.evt && event.evt.touches.length !== 1)
      || (start && current && Math.hypot(current.x - start.x, current.y - start.y) > 8)) {
      press.current = null;
    }
  };

  const dragKeyPlan = stems.find(stem => stem.key === activeDragKey)?.planId ?? null;
  const aggregates = aggregateDenseStems(stems, stem => stemToCanvas(stem, field, surface, rotation), zoom,
    planId => planId === editablePlanId || planId === dragKeyPlan || Boolean(draggablePlanIds?.has(planId))
      || Boolean(pendingPlanIds?.has(planId)));

  return (
    <Group>
      {[...aggregates.values()].map(aggregate => {
        const colors = graphicalPlantColors(theme, aggregate.stem.phaseColor, null, aggregate.stem.neutralCrop);
        const zoomTo = onZoomTo ? (event: Press) => {
          event.cancelBubble = true;
          const area = (event.currentTarget as Konva.Group).findOne('.aggregate-bounds');
          const layer = event.currentTarget.getLayer();
          if (area && layer) onZoomTo(area.getClientRect({ relativeTo: layer, skipStroke: true }));
        } : undefined;
        return <Group key={`aggregate-${aggregate.planId}`} onClick={zoomTo} onTap={zoomTo}
          data-testid={`individual-aggregate-${aggregate.planId}`} data-count={aggregate.count}>
          <Rect name="aggregate-bounds" {...aggregate.bounds} listening={false} />
          <Group {...aggregate.centre} scaleX={1 / zoom} scaleY={1 / zoom}>
            <Circle radius={12} fill={colors.stem} stroke={theme.palette.common.white} strokeWidth={2}
              listening={Boolean(onZoomTo)} />
            <Text x={-12} y={-6} width={24} height={12} text={String(aggregate.count)} fontSize={10}
              fontStyle="bold" align="center" fill={theme.palette.common.white} listening={false} />
          </Group>
        </Group>;
      })}
      {stems.map(stem => {
        if (stem.planId !== null && aggregates.has(stem.planId)) return null;
        const stored = stemToCanvas(stem, field, surface, rotation);
        if (!stored) return null;
        const drop = stem.planId !== null && pendingPlanIds?.has(stem.planId) ? dropped[stem.key] : undefined;
        const point = drop?.position ?? stored;
        const canopyRadius = stem.canopy > 0 ? stem.canopy * FIELD_WORLD_PX_PER_METER / 2 : 0;
        // Keep the canopy visible at an edge even when its stem has left the viewport.
        if (visibleRect && !stem.selected && activeDragKey !== stem.key
          && (point.x + canopyRadius < visibleRect.x || point.x - canopyRadius > visibleRect.x + visibleRect.width
            || point.y + canopyRadius < visibleRect.y || point.y - canopyRadius > visibleRect.y + visibleRect.height)) return null;
        const canDrag = (editablePlanId !== undefined && editablePlanId === stem.planId)
          || (stem.planId !== null && Boolean(draggablePlanIds?.has(stem.planId)));
        const freeDrag = canDrag ? onMoveWorld : undefined;
        const selectStem = !stem.objectKey && onSelect ? () => onSelect(stem) : undefined;
        const capturePress = captureStems && !canDrag;
        const taskColors = stem.urgency ? bedTaskColors(theme, stem.urgency) : null;
        const colors = graphicalPlantColors(theme, stem.phaseColor, taskColors, stem.neutralCrop);
        const radius = stem.urgency || stem.selected ? 6 : 4.5;
        const label = stem.label;
        return <Group key={stem.key} {...point} draggable={canDrag} dragDistance={8}
          // Only the listening stem hits this group. The canopy follows without intercepting gestures.
          name={canDrag ? 'graphical-editable' : undefined}
          onDragStart={canDrag ? event => { event.cancelBubble = true; press.current = null; } : undefined}
          onDragMove={canDrag ? event => {
            event.cancelBubble = true;
            if (shouldCancelDrag?.()) return;
            if (!freeDrag) {
              const { x, y } = event.currentTarget.position();
              event.currentTarget.position({
                x: Math.max(surface.x, Math.min(surface.x + surface.width, x)),
                y: Math.max(surface.y, Math.min(surface.y + surface.height, y)),
              });
            }
            const node = event.currentTarget;
            const stage = node.getStage();
            const parent = node.getParent();
            if (!stage || !parent) return;
            const raw = node.getAbsolutePosition(stage);
            const session = {
              key: stem.key,
              target: drag.current?.key === stem.key ? drag.current.target : null,
              apply: (bypass: boolean) => {
                const result = resolveDragPoint?.(stem, raw, session.target, bypass);
                const point = result?.point ?? raw;
                session.target = result?.target ?? null;
                node.position(parent.getAbsoluteTransform(stage).copy().invert().point(point));
                onDragPreview?.(stem.key, point);
                node.getLayer()?.batchDraw();
              },
            };
            drag.current = session;
            onDragReapply?.(session.apply);
            session.apply(hasShift(event.evt));
          } : undefined}
          onDragEnd={canDrag ? event => {
            event.cancelBubble = true;
            const node = event.currentTarget;
            const canceled = shouldCancelDrag?.() || !event.evt || ['touchcancel', 'pointercancel'].includes(event.evt.type);
            if (!canceled && drag.current?.key === stem.key) drag.current.apply(hasShift(event.evt));
            drag.current = null;
            onDragReapply?.(null);
            const stage = node.getStage();
            const world = stage && freeDrag ? node.getAbsolutePosition(stage) : null;
            const droppedAt = node.position();
            const position = canvasToStem(droppedAt, field, surface, rotation);
            // Reset the shared drag transform. React applies the confirmed rounded position to both shapes.
            node.position(point);
            onDragPreview?.(stem.key, null);
            if (canceled) return;
            // A saved stem keeps its drop position while the move saves; a draft updates at once.
            if (stem.planId !== null && editablePlanId !== stem.planId) {
              setDropped({ [stem.key]: { planId: stem.planId, position: droppedAt } });
            }
            if (world && freeDrag) freeDrag(stem.key, world);
            else if (position) onMove(stem.key, position);
          } : undefined}>
          {canopyRadius > 0 && <Circle listening={false}
            radius={canopyRadius}
            data-testid={`individual-canopy-${stem.key}`}
            fill={colors.canopyFill} stroke={colors.canopyOutline}
            strokeWidth={1} strokeScaleEnabled={false} />}
          <Circle radius={radius / zoom} fill={colors.stem}
            stroke={stem.selected ? theme.palette.primary.dark : theme.palette.common.white}
            strokeWidth={2} strokeScaleEnabled={false}
            listening={Boolean(stem.objectKey || onSelect || canDrag || captureStems)} hitStrokeWidth={canDrag ? 26 / zoom : 10 / zoom}
            data-graphical-object-key={stem.objectKey} data-task-urgency={stem.urgency} data-crop-phase={stem.phase ?? undefined}
            data-testid={`individual-stem-${stem.key}`} data-x-m={stem.x_m} data-y-m={stem.y_m}
            onMouseDown={selectStem || capturePress ? event => {
              if (capturePress) event.cancelBubble = true;
              beginPress(event);
            } : undefined}
            onTouchStart={selectStem || capturePress ? event => {
              if (capturePress && event.evt.touches.length === 1) event.cancelBubble = true;
              beginPress(event);
            } : undefined}
            onTouchMove={selectStem ? move : undefined}
            onMouseEnter={canDrag ? event => setCursor(event, 'move') : undefined}
            onMouseLeave={canDrag ? event => setCursor(event, '') : undefined}
            onClick={selectStem ? event => click(event, selectStem) : undefined}
            onTap={selectStem ? event => click(event, selectStem) : undefined} />
          {stem.urgency && <Text x={-radius / zoom} y={-4 / zoom} width={radius * 2} height={8}
            text={BED_TASK_SYMBOLS[stem.urgency]} fontSize={8} fontStyle="bold" align="center"
            fill={theme.palette.common.white} listening={false} scaleX={1 / zoom} scaleY={1 / zoom} />}
          {label && <Group x={label.x / zoom} y={label.y / zoom} scaleX={1 / zoom} scaleY={1 / zoom}
            listening={false} data-testid={`individual-label-${stem.key}`}>
            <Rect width={label.width} height={label.height} cornerRadius={3} fill={theme.palette.background.paper}
              stroke={theme.palette.divider} strokeWidth={1} />
            <Text x={5} y={3} width={label.width - 10} height={12} text={label.name} fontSize={11} fontFamily="Arial, sans-serif"
              wrap="none" ellipsis fill={theme.palette.text.primary} />
          </Group>}
        </Group>;
      })}
    </Group>
  );
}
