import { GRAPHICAL_DRAG_DISTANCE, isAdditiveClick } from './useGraphicalObjectInteraction';
import { useMemo, useRef } from 'react';
import { useTheme } from '@mui/material/styles';
import { Circle, Group, Rect, Text } from 'react-konva';
import type Konva from 'konva';
import type { KonvaEventObject } from 'konva/lib/Node';
import { useMetreGrid } from '../hooks/useMetreGrid';
import type { StemCoordinates } from '../api/types';
import type { BedTaskUrgency } from '../components/tasks/bedTaskUrgency';
import { bedTaskColors, BED_TASK_SYMBOLS } from './graphicalBedTaskStyle';
import type { BedCultivationEntry, GraphicalRenderMode } from './graphicalCultivation';
import { graphicalPlantColors } from './graphicalDisplayStyle';
import { FIELD_WORLD_PX_PER_METER } from './graphicalFieldsGeometry';
import { hasShift } from './graphicalAreaDrag';
import { canvasToStem, displayedStemPoint, stemToCanvas, type PlacementDimensions } from './individualPlantGeometry';
import { AGGREGATE_MIN_TASK_STEMS, aggregateDenseStems, aggregateZoomTarget, isInViewport } from './individualPlantAggregation';
import type { GraphicalRotation, Position, Rect as CanvasRect } from './graphicalLayoutUtils';
import type { PlantSnapResult } from './individualPlantSnapping';
import {
  AGGREGATE_COUNT_FONT, AGGREGATE_TASK_MARKER_HEIGHT, createCanvasTextMeasurer, measureTaskMarker,
  PLANT_LABEL_PADDING_X, PLANT_LABEL_PADDING_Y, plantLabelFont, TASK_MARKER_FONT, type GraphicalLabelFont,
} from './graphicalLabelFonts';

export interface CanvasStem extends StemCoordinates {
  key: string;
  planId: number | null;
  canopy: number;
  selected: boolean;
  movable?: boolean;
  previewOffset?: Position;
  draft?: boolean;
  objectKey?: string;
  urgency?: BedTaskUrgency;
  taskCount?: number;
  phase?: BedCultivationEntry['phase'];
  phaseColor?: string;
  neutralCrop?: boolean;
  label?: { name: string; x: number; y: number; width: number; height: number };
}

type Press = KonvaEventObject<MouseEvent | TouchEvent>;

const setCursor = (event: KonvaEventObject<MouseEvent>, cursor: string) => {
  const container = event.target.getStage()?.container();
  if (container) container.style.cursor = cursor;
};

export function GraphicalIndividualPlantsLayer({
  field, surface, rotation, stems, zoom, mode = 'cropsAndTasks', canDragDraft, onSelect, onMove, onMoveWorld, onDragPreview,
  resolveDragPoint, onDragReapply, claimDrag, onDraftDragStart, shouldCancelDrag, visibleRect, activeDragKey, onZoomTo, onOpenPlan, labelFont,
}: {
  field: PlacementDimensions;
  surface: CanvasRect;
  rotation: GraphicalRotation;
  stems: CanvasStem[];
  zoom: number;
  mode?: GraphicalRenderMode;
  visibleRect?: CanvasRect;
  activeDragKey?: string;
  canDragDraft: boolean;
  /** `additive`: Shift or Ctrl/⌘ held, to add the stem to a selection of draft stems (#1779). */
  onSelect?: (stem: CanvasStem, additive: boolean, touch: boolean) => void;
  onMove: (key: string, position: StemCoordinates) => void;
  onMoveWorld?: (key: string, point: Position) => void;
  onDragPreview?: (key: string, point: Position | null) => void;
  resolveDragPoint?: (stem: CanvasStem, raw: Position, previous: string | null, bypass: boolean) => PlantSnapResult;
  onDragReapply?: (apply: ((bypass: boolean) => void) | null) => void;
  claimDrag?: (stem: CanvasStem, event: KonvaEventObject<Event>) => boolean;
  onDraftDragStart?: () => void;
  shouldCancelDrag?: () => boolean;
  /** Zooms to a world rectangle; a dense plan's count marker zooms to its plants. */
  onZoomTo?: (rect: CanvasRect) => void;
  onOpenPlan?: (planId: number) => void;
  /** Effective crop-label typography matching measurement (#2562). */
  labelFont?: GraphicalLabelFont;
}) {
  const theme = useTheme();
  const grid = useMetreGrid();
  const effectiveLabelFont = labelFont ?? plantLabelFont(zoom);
  const measureTaskText = useMemo(() => createCanvasTextMeasurer(TASK_MARKER_FONT), []);
  const measureCountText = useMemo(() => createCanvasTextMeasurer(AGGREGATE_COUNT_FONT), []);
  const press = useRef<{ target: Press['target']; position: Position } | null>(null);
  const drag = useRef<{ key: string; target: string | null; apply: (bypass: boolean) => void } | null>(null);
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
      && Math.hypot(end.x - start.position.x, end.y - start.position.y) <= GRAPHICAL_DRAG_DISTANCE) {
      event.cancelBubble = true;
      onClick();
    }
  };
  const move = (event: Press) => {
    const current = event.target.getStage()?.getPointerPosition();
    const start = press.current?.position;
    if (('touches' in event.evt && event.evt.touches.length !== 1)
      || (start && current && Math.hypot(current.x - start.x, current.y - start.y) > GRAPHICAL_DRAG_DISTANCE)) {
      press.current = null;
    }
  };

  const draftPlanId = stems.find(stem => stem.draft)?.planId;
  const canopyPlans = new Set(stems.flatMap(stem => stem.canopy > 0 && stem.planId !== null ? [stem.planId] : []));
  const detail = mode !== 'tasks';
  // The Tasks view keeps group badges compact as the map is magnified.
  const aggregates = aggregateDenseStems(stems, stem => stemToCanvas(stem, field, surface, rotation),
    detail ? zoom : Math.min(zoom, 1), planId => planId === draftPlanId || canopyPlans.has(planId),
    { preserveSelection: detail, viewport: visibleRect,
      ...(mode === 'tasks' && { minimum: AGGREGATE_MIN_TASK_STEMS, maximumSpacing: Infinity }) });
  const shownTaskBadges = new Set<number>();
  const markerMargin = 48 / zoom;

  return (
    <Group>
      {[...aggregates.values()].map(aggregate => {
        const { stem } = aggregate;
        const urgency = stem.urgency;
        const colors = graphicalPlantColors(theme, stem.phaseColor, urgency ? bedTaskColors(theme, urgency) : null, stem.neutralCrop);
        const isTaskAggregate = Boolean(mode === 'tasks' && urgency);
        const text = isTaskAggregate && urgency ? `${BED_TASK_SYMBOLS[urgency]} ${stem.taskCount ?? ''}` : String(aggregate.count);
        const taskPill = isTaskAggregate ? measureTaskMarker(text, measureTaskText, AGGREGATE_TASK_MARKER_HEIGHT) : null;
        const radius = taskPill ? 0 : Math.max(13, Math.ceil(measureCountText(text) / 2) + 6);
        const openPlan = mode === 'geometry' ? undefined : onOpenPlan;
        const activate = openPlan || onZoomTo ? (event: Press) => {
          event.cancelBubble = true;
          if (openPlan) {
            openPlan(aggregate.planId);
            return;
          }
          const area = (event.currentTarget as Konva.Group).findOne('.aggregate-bounds');
          const layer = event.currentTarget.getLayer();
          if (area && layer) onZoomTo?.(aggregateZoomTarget(area.getClientRect({ relativeTo: layer, skipStroke: true })));
        } : undefined;
        return <Group key={`aggregate-${aggregate.planId}`} onClick={activate} onTap={activate}
          onContextMenu={event => { event.evt.preventDefault(); event.cancelBubble = true; }}
          data-testid={`individual-aggregate-${aggregate.planId}`} data-count={aggregate.count}
          data-task-urgency={urgency} data-task-count={stem.taskCount}>
          <Rect name="aggregate-bounds" {...aggregate.bounds} listening={false} />
          <Group {...aggregate.centre} scaleX={1 / zoom} scaleY={1 / zoom}>
            {taskPill ? <>
              <Rect x={-taskPill.width / 2} y={-taskPill.height / 2} width={taskPill.width} height={taskPill.height}
                cornerRadius={taskPill.height / 2} fill={colors.stem} stroke={theme.palette.common.white} strokeWidth={2}
                data-testid={`individual-aggregate-marker-${aggregate.planId}`}
                listening={Boolean(activate)} />
              <Text x={-taskPill.width / 2} y={-taskPill.height / 2} width={taskPill.width} height={taskPill.height}
                text={text} {...TASK_MARKER_FONT} align="center" verticalAlign="middle"
                fill={theme.palette.common.white} listening={false} />
            </> : <>
              <Circle radius={radius} fill={colors.stem} stroke={theme.palette.common.white} strokeWidth={2}
                data-testid={`individual-aggregate-marker-${aggregate.planId}`}
                listening={Boolean(activate)} />
              <Text x={-radius} y={-7} width={radius * 2} height={14} text={text} {...AGGREGATE_COUNT_FONT}
                align="center" verticalAlign="middle" fill={theme.palette.common.white} listening={false} />
            </>}
          </Group>
        </Group>;
      })}
      {stems.map(stem => {
        if (stem.planId !== null && aggregates.has(stem.planId)) return null;
        const point = displayedStemPoint(stem, field, surface, rotation);
        if (!point) return null;
        const canopyRadius = stem.canopy > 0 ? stem.canopy * FIELD_WORLD_PX_PER_METER / 2 : 0;
        const extent = canopyRadius + markerMargin;
        // Keep the canopy visible at an edge even when its stem has left the viewport.
        if (visibleRect && !stem.selected && activeDragKey !== stem.key
          && (point.x + extent < visibleRect.x || point.x - extent > visibleRect.x + visibleRect.width
            || point.y + extent < visibleRect.y || point.y - extent > visibleRect.y + visibleRect.height)) return null;
        const canDrag = Boolean(stem.draft ? canDragDraft : stem.movable);
        const freeDrag = canDrag ? onMoveWorld : undefined;
        const selectStem = stem.draft && onSelect ? (event: Press) => onSelect(stem,
          isAdditiveClick(event.evt), 'touches' in event.evt) : undefined;
        const taskColors = stem.urgency ? bedTaskColors(theme, stem.urgency) : null;
        const colors = graphicalPlantColors(theme, stem.phaseColor, taskColors, stem.neutralCrop);
        const taskBadge = stem.urgency && isInViewport(point, visibleRect) && stem.planId !== null && !shownTaskBadges.has(stem.planId)
          ? stem.urgency : null;
        if (taskBadge && stem.planId !== null) shownTaskBadges.add(stem.planId);
        const radius = stem.urgency || stem.selected ? 6 : 4.5;
        const taskLabel = taskBadge && `${BED_TASK_SYMBOLS[taskBadge]} ${stem.taskCount}`;
        const taskMarker = taskLabel ? measureTaskMarker(taskLabel, measureTaskText) : null;
        const label = stem.label;
        return <Group key={stem.key} {...point} draggable={canDrag} dragDistance={GRAPHICAL_DRAG_DISTANCE}
          // Only the listening stem hits this group. The canopy follows without intercepting gestures.
          name={canDrag ? 'graphical-editable' : undefined}
          data-graphical-drag-key={stem.objectKey}
          onDragStart={canDrag ? event => {
            event.cancelBubble = true;
            press.current = null;
            if (stem.draft) onDraftDragStart?.();
            else if (!claimDrag?.(stem, event)) event.currentTarget.stopDrag();
          } : undefined}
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
            const current = drag.current?.key === stem.key ? drag.current : null;
            if (!canceled) current?.apply(hasShift(event.evt));
            drag.current = null;
            onDragReapply?.(null);
            const drop = !canceled && current ? node.position() : null;
            const stage = drop && node.getStage();
            const world = stage && freeDrag ? node.getAbsolutePosition(stage) : null;
            // Reset the shared drag transform. React applies the confirmed rounded position to both shapes.
            node.position(point);
            node.getLayer()?.batchDraw();
            onDragPreview?.(stem.key, null);
            if (!drop) return;
            const position = canvasToStem(drop, field, surface, rotation, grid);
            if (world && freeDrag) freeDrag(stem.key, world);
            else if (position) onMove(stem.key, position);
          } : undefined}>
          {canopyRadius > 0 && <Circle listening={false}
            radius={canopyRadius}
            data-testid={`individual-canopy-${stem.key}`}
            fill={colors.canopyFill} stroke={colors.canopyOutline}
            strokeWidth={1} strokeScaleEnabled={false} />}
          <Circle radius={radius / zoom} fill={colors.stem}
            stroke={theme.palette.common.white}
            strokeWidth={2} strokeScaleEnabled={false}
            listening={Boolean(stem.objectKey || selectStem || canDrag)} hitStrokeWidth={(stem.draft && canDrag ? 26 : 16) / zoom}
            data-graphical-object-key={stem.objectKey} data-draft-stem={stem.draft || undefined} data-task-urgency={taskBadge} data-task-count={taskBadge ? stem.taskCount : undefined}
            data-selected={stem.selected || undefined}
            data-crop-phase={stem.phase ?? undefined}
            data-testid={`individual-stem-${stem.key}`} data-x-m={stem.x_m} data-y-m={stem.y_m}
            onMouseDown={selectStem ? beginPress : undefined}
            onTouchStart={selectStem ? beginPress : undefined}
            onTouchMove={selectStem ? move : undefined}
            onMouseEnter={canDrag ? event => setCursor(event, 'move') : undefined}
            onMouseLeave={canDrag ? event => setCursor(event, '') : undefined}
            onClick={selectStem ? event => click(event, () => selectStem(event)) : undefined}
            onTap={selectStem ? event => click(event, () => selectStem(event)) : undefined} />
          {taskLabel && taskMarker && <Group x={-taskMarker.width / (2 * zoom)} y={-taskMarker.height / (2 * zoom)}
            listening={false} scaleX={1 / zoom} scaleY={1 / zoom}>
            <Rect width={taskMarker.width} height={taskMarker.height} cornerRadius={taskMarker.height / 2} fill={colors.stem} />
            <Text width={taskMarker.width} height={taskMarker.height} text={taskLabel} {...TASK_MARKER_FONT}
              align="center" verticalAlign="middle" fill={theme.palette.common.white}
              data-testid={`individual-task-count-${stem.planId}`} />
          </Group>}
          {label && <Group x={label.x / zoom} y={label.y / zoom} scaleX={1 / zoom} scaleY={1 / zoom}
            listening={false} data-testid={`individual-label-${stem.key}`}>
            <Rect width={label.width} height={label.height} cornerRadius={3} fill={theme.palette.background.paper}
              stroke={theme.palette.divider} strokeWidth={1} />
            <Text x={PLANT_LABEL_PADDING_X} y={PLANT_LABEL_PADDING_Y}
              width={label.width - 2 * PLANT_LABEL_PADDING_X} height={effectiveLabelFont.fontSize + 1}
              text={label.name} {...effectiveLabelFont} wrap="none" ellipsis fill={theme.palette.text.primary} />
          </Group>}
        </Group>;
      })}
    </Group>
  );
}
