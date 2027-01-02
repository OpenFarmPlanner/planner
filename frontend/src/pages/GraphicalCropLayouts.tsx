import { useEffect, useRef } from 'react';
import type Konva from 'konva';
import { Circle, Group, Line, Rect, Shape, Text, Transformer, type KonvaNodeEvents } from 'react-konva';
import { useTheme } from '@mui/material';
import { alpha } from '@mui/material/styles';
import type { PlantingPlan } from '../api/types';
import {
  lastLayoutRowPlantCount, layoutExceedsBed, layoutRect, layoutRowPattern, layoutRowSegments,
  plantLayoutPieces, rowFootprint, visibleLayoutPlantGrid,
  type LayoutRect, type LayoutRowPattern,
} from '../planting-plans/plantLayouts';
import { projectRectInParent, rotateRectBetweenSizes, type GraphicalRotation } from './graphicalLayoutUtils';
import { graphicalCropPhaseColor } from './graphicalDisplayStyle';
import { includesTasks, type BedCultivationEntry, type GraphicalDisplayMode } from './graphicalCultivation';
import type { PlacementDimensions } from './individualPlantGeometry';
import type { BedTaskSummary } from '../components/tasks/bedTaskUrgency';
import { bedTaskColors, BED_TASK_SYMBOLS } from './graphicalBedTaskStyle';
import type { CropLayoutGestureKind } from './useCropLayoutEdit';
import type { MoveSelection } from './useGraphicalMoveSelection';
import { displayedCropLayout, type CropLayoutDraft } from './graphicalCropLayoutGeometry';
import { hasShift } from './graphicalAreaDrag';
import { resizeCropRow, type CropLayoutSnapGesture } from './cropLayoutSnapping';
import { GRAPHICAL_HANDLE_NAME } from './useGraphicalObjectInteraction';
import { TASK_MARKER_FONT } from './graphicalLabelFonts';
import { useMetreGrid } from '../hooks/useMetreGrid';
import type { MetreGrid } from '../utils/metreGrid';

export interface CropLayoutEntry {
  plan: PlantingPlan & { id: number };
  phase: BedCultivationEntry['phase'];
  recordedHarvest?: boolean;
  taskOnly?: boolean;
  proposed?: boolean;
}

type DraftLayoutGesture = (rect: LayoutRect, motion: CropLayoutSnapGesture, bypass: boolean) => LayoutRect;
type LayoutGestureLifecycle = (
  phase: 'start' | 'end', kind: CropLayoutGestureKind, cancelled?: boolean, stop?: () => void,
) => void;

function RowLayoutHandles({ rect, angle, scale, coarse, toCanvas, toLocal, corners, onDraft, onGesture, moveWithRegion }: {
  rect: LayoutRect;
  angle: number;
  scale: number;
  coarse: boolean;
  toCanvas: (rect: LayoutRect) => LayoutRect;
  toLocal: (rect: LayoutRect) => LayoutRect;
  corners: number[];
  onDraft: DraftLayoutGesture;
  onGesture?: LayoutGestureLifecycle;
  moveWithRegion?: boolean;
}) {
  const theme = useTheme();
  const grid = useMetreGrid();
  const drag = useRef<{ rect: LayoutRect; point: { x: number; y: number }; end?: 0 | 1 } | null>(null);
  const pressed = useRef<{ x: number; y: number } | null>(null);
  const footprint = rowFootprint(rect, angle);
  const ends = [0, rect.height].map(length => footprint.project(rect.x + rect.width / 2, rect.y + length));
  const pointer = (node: Konva.Node) => {
    const point = node.getParent()?.getRelativePointerPosition();
    return point && toLocal({ ...point, width: 0, height: 0 });
  };
  const report = (event: Konva.KonvaEventObject<Event>) => {
    const active = drag.current;
    const point = pointer(event.target);
    if (!active || !point) return;
    const delta = { x: point.x - active.point.x, y: point.y - active.point.y };
    const original = active.rect;
    if (active.end === undefined) {
      onDraft({ ...original, x: grid.round(original.x + delta.x), y: grid.round(original.y + delta.y) },
        { kind: 'move' }, hasShift(event.evt));
    } else {
      onDraft(resizeCropRow(original, angle, active.end, delta, grid), { kind: 'endpoint', end: active.end }, hasShift(event.evt));
    }
  };
  const events = (kind: CropLayoutGestureKind, end?: 0 | 1) => {
    const press = (event: Konva.KonvaEventObject<Event>) => { pressed.current = pointer(event.target) ?? null; };
    return {
      dragBoundFunc: function (this: Konva.Node) { return this.absolutePosition(); },
      onMouseDown: press, onTouchStart: press,
      onDragStart: (event: Konva.KonvaEventObject<Event>) => {
        const point = pressed.current ?? pointer(event.target);
        pressed.current = null;
        if (!point) return;
        drag.current = { rect, point, end };
        onGesture?.('start', kind, undefined, () => {
          drag.current = null;
          event.target.stopDrag();
        });
      },
      onDragMove: report,
      onDragEnd: (event: Konva.KonvaEventObject<Event>) => {
        const cancelled = !event.evt || event.evt.type.endsWith('cancel');
        if (!cancelled) report(event);
        drag.current = null;
        onGesture?.('end', kind, cancelled);
      },
    };
  };
  return <>
    <Line points={corners} closed fill="transparent" draggable name="graphical-editable" listening={!moveWithRegion}
      data-testid="crop-layout-drag-proxy" {...events('move')} />
    {ends.map((end, index) => {
      const { x, y } = toCanvas({ ...end, width: 0, height: 0 });
      return <Circle key={index} x={x} y={y} radius={(coarse ? 11 : 6) / scale}
        stroke={theme.palette.primary.main} fill={theme.palette.background.paper} strokeScaleEnabled={false}
        draggable name={`graphical-editable ${GRAPHICAL_HANDLE_NAME}`} data-testid={`crop-layout-row-handle-${index}`}
        {...events('resize', index === 0 ? 0 : 1)} />;
    })}
  </>;
}

interface Surface { x: number; y: number; width: number; height: number }

function localResizeEdges(anchor: string, rotation: GraphicalRotation): CropLayoutSnapGesture {
  const horizontal = anchor.includes('left') ? 'near' : anchor.includes('right') ? 'far' : undefined;
  const vertical = anchor.includes('top') ? 'near' : anchor.includes('bottom') ? 'far' : undefined;
  const invert = (side: 'near' | 'far' | undefined) => side && (side === 'near' ? 'far' : 'near');
  switch (rotation) {
    case 90: return { kind: 'resize', x: vertical, y: invert(horizontal) };
    case 180: return { kind: 'resize', x: invert(horizontal), y: invert(vertical) };
    case 270: return { kind: 'resize', x: invert(vertical), y: horizontal };
    default: return { kind: 'resize', x: horizontal, y: vertical };
  }
}

/** Rounds a dragged value and keeps a limit it reaches exact. */
function roundWithin(value: number, low: number, high: number, grid: MetreGrid): number {
  if (value >= high || high < low) return grid.trim(Math.max(low, high));
  return value <= low ? grid.trim(low) : grid.round(value);
}

function resizeAxis(origin: number, size: number, limit: number, delta: number, edge: 'near' | 'far' | undefined, grid: MetreGrid) {
  const smallest = grid.snappedStep;
  if (edge === 'near') {
    const offset = roundWithin(delta, -origin, size - smallest, grid);
    return { origin: grid.trim(origin + offset), size: grid.trim(size - offset) };
  }
  if (edge === 'far') return { origin, size: roundWithin(Math.max(smallest, size + delta), -Infinity, limit - origin, grid) };
  return { origin, size };
}
const ALL_ANCHORS = ['top-left', 'top-center', 'top-right', 'middle-left',
  'middle-right', 'bottom-left', 'bottom-center', 'bottom-right'];
const CORNER_ANCHORS = ['top-left', 'top-right', 'bottom-left', 'bottom-right'];

/** Keep pointer input separate from the snapped proxy, including at the end of a transform. */
function CropLayoutHandles({ rect, surface, size, rotation, coarse, onDraft, onGesture, moveWithRegion, cornersOnly}: {
  rect: LayoutRect;
  surface: Surface;
  size: { width: number; height: number };
  rotation: GraphicalRotation;
  coarse: boolean;
  onDraft: DraftLayoutGesture;
  onGesture?: LayoutGestureLifecycle;
  moveWithRegion?: boolean;
  cornersOnly: boolean;
}) {
  const theme = useTheme();
  const grid = useMetreGrid();
  const proxy = useRef<Konva.Rect | null>(null);
  const transformer = useRef<Konva.Transformer | null>(null);
  const gesture = useRef<{ rect: LayoutRect; point: { x: number; y: number }; motion: CropLayoutSnapGesture } | null>(null);
  const pressed = useRef<{ x: number; y: number } | null>(null);
  useEffect(() => {
    transformer.current?.nodes(proxy.current ? [proxy.current] : []);
    transformer.current?.getLayer()?.batchDraw();
  }, []);
  const inverse = ((360 - rotation) % 360) as GraphicalRotation;
  const pointer = () => {
    const point = proxy.current?.getParent()?.getRelativePointerPosition();
    return point && rotateRectBetweenSizes({ x: point.x - surface.x, y: point.y - surface.y, width: 0, height: 0 },
      surface, size, inverse);
  };
  const begin = (motion: CropLayoutSnapGesture) => {
    const point = (motion.kind === 'move' ? pressed.current : null) ?? pointer();
    pressed.current = null;
    if (!point) return;
    gesture.current = { rect, point, motion };
    onGesture?.('start', motion.kind === 'move' ? 'move' : 'resize', undefined, () => {
      gesture.current = null;
      transformer.current?.stopTransform();
      proxy.current?.stopDrag();
    });
  };
  const report = (event: Konva.KonvaEventObject<Event>) => {
    const active = gesture.current;
    const point = pointer();
    if (!active || !point || !proxy.current) return;
    const { motion, rect: origin } = active;
    const dx = point.x - active.point.x;
    const dy = point.y - active.point.y;
    const moved = motion.kind === 'move';
    const x = resizeAxis(origin.x, origin.width, size.width, dx, motion.kind === 'resize' ? motion.x : undefined, grid);
    const y = resizeAxis(origin.y, origin.height, size.height, dy, motion.kind === 'resize' ? motion.y : undefined, grid);
    const raw = moved ? { ...origin, x: roundWithin(origin.x + dx, 0, size.width - origin.width, grid),
      y: roundWithin(origin.y + dy, 0, size.height - origin.height, grid) }
      : { x: x.origin, y: y.origin, width: x.size, height: y.size };
    const shown = onDraft(raw, motion, hasShift(event.evt));
    proxy.current.setAttrs({ ...projectRectInParent(shown, size, surface, rotation), scaleX: 1, scaleY: 1 });
  };
  const end = (event: Konva.KonvaEventObject<Event>) => {
    const active = gesture.current;
    if (!active) return;
    const cancelled = !event.evt || event.evt.type.endsWith('cancel');
    if (!cancelled) report(event);
    gesture.current = null;
    onGesture?.('end', active.motion.kind === 'move' ? 'move' : 'resize', cancelled);
  };
  const press = () => { pressed.current = pointer() ?? null; };
  return <>
    <Rect ref={proxy} {...projectRectInParent(rect, size, surface, rotation)} fill="transparent" draggable
      listening={!moveWithRegion}
      name="graphical-editable" data-testid="crop-layout-drag-proxy" onMouseDown={press} onTouchStart={press}
      onDragStart={() => begin({ kind: 'move' })} onDragMove={report} onDragEnd={end} />
    <Transformer ref={transformer} name={GRAPHICAL_HANDLE_NAME} rotateEnabled={false} flipEnabled={false} keepRatio={false} ignoreStroke
      enabledAnchors={cornersOnly ? CORNER_ANCHORS : ALL_ANCHORS}
      anchorSize={coarse ? 22 : 11} anchorCornerRadius={2}
      borderStroke={theme.palette.primary.main} anchorStroke={theme.palette.primary.main}
      anchorFill={theme.palette.background.paper}
      boundBoxFunc={(oldBox, newBox) => (newBox.width < 4 || newBox.height < 4 ? oldBox : newBox)}
      onTransformStart={() => begin(localResizeEdges(transformer.current?.getActiveAnchor() ?? '', rotation))}
      onTransform={report} onTransformEnd={end} />
  </>;
}

const ROW_GAP_PX = 5;
const PLANT_GAP_PX = 10;
const MAX_VISIBLE_POINTS = 24_000;
const MAX_VISIBLE_ROWS = 1_600;

interface PlantPointGrid {
  start: { x: number; y: number };
  rowStep: { x: number; y: number };
  plantStep: { x: number; y: number };
  rowCount: number;
  plantsPerRow: number;
  lastRowPlants: number;
  radius: number;
}

function rowDetail(
  pattern: LayoutRowPattern,
  visible: LayoutRect | undefined,
  toCanvas: (rect: LayoutRect) => LayoutRect,
  scale: number,
  pointLimit: number,
) {
  const { alongLength, rows, plants } = pattern;
  const projectPatternPoint = (row: number, plant: number) => toCanvas(
    { x: alongLength ? row : plant, y: alongLength ? plant : row, width: 0, height: 0 },
  );
  const origin = projectPatternPoint(rows.first, plants.first);
  const nextRow = projectPatternPoint(rows.first + rows.spacing, plants.first);
  const nextPlant = projectPatternPoint(rows.first, plants.first + plants.spacing);
  const rowStep = { x: nextRow.x - origin.x, y: nextRow.y - origin.y };
  const plantStep = { x: nextPlant.x - origin.x, y: nextPlant.y - origin.y };
  const rowGap = Math.hypot(rowStep.x, rowStep.y) * scale;
  const plantGap = Math.hypot(plantStep.x, plantStep.y) * scale;
  if (rowGap < ROW_GAP_PX) return null;

  if (Math.min(rowGap, plantGap) + 1e-8 >= PLANT_GAP_PX) {
    const radius = Math.min(3, Math.min(rowGap, plantGap) * 0.23) / scale;
    // Keep circles crossing the viewport edge until the entire dot leaves it.
    const margin = radius * Math.max(rows.spacing * scale / rowGap, plants.spacing * scale / plantGap);
    const padded = visible && { x: visible.x - margin, y: visible.y - margin,
      width: visible.width + margin * 2, height: visible.height + margin * 2 };
    const grid = visibleLayoutPlantGrid(pattern, padded);
    if (!grid.rows.count || !grid.plants.count) return null;
    const rowStart = Math.round((grid.rows.first - rows.first) / rows.spacing);
    const plantStart = Math.round((grid.plants.first - plants.first) / plants.spacing);
    const lastRowPlants = rowStart + grid.rows.count === rows.count
      ? Math.max(0, Math.min(grid.plants.count, lastLayoutRowPlantCount(pattern) - plantStart))
      : grid.plants.count;
    const count = (grid.rows.count - 1) * grid.plants.count + lastRowPlants;
    if (!count) return null;
    if (count <= pointLimit) {
      return { points: { start: projectPatternPoint(grid.rows.first, grid.plants.first),
        rowStep, plantStep, rowCount: grid.rows.count, plantsPerRow: grid.plants.count, lastRowPlants, radius } };
    }
  }

  if (visibleLayoutPlantGrid(pattern, visible).rows.count > MAX_VISIBLE_ROWS) return null;
  const segments = layoutRowSegments(pattern, visible);
  return segments.length ? { segments } : null;
}

function CropLayoutPlantPoints({ planId, points, region, fill }: {
  planId: number;
  points: PlantPointGrid;
  region: Surface;
  fill: string;
}) {
  const { start, rowStep, plantStep, rowCount, plantsPerRow, lastRowPlants, radius } = points;
  return <Shape {...region} fill={fill} listening={false} perfectDrawEnabled={false}
    data-testid={`crop-layout-points-${planId}`}
    sceneFunc={(context, shape) => {
      context.beginPath();
      for (let row = 0; row < rowCount; row += 1) {
        const rowX = start.x - region.x + row * rowStep.x;
        const rowY = start.y - region.y + row * rowStep.y;
        const rowPlants = row === rowCount - 1 ? lastRowPlants : plantsPerRow;
        for (let plant = 0; plant < rowPlants; plant += 1) {
          const x = rowX + plant * plantStep.x;
          const y = rowY + plant * plantStep.y;
          context.moveTo(x + radius, y);
          context.arc(x, y, radius, 0, 2 * Math.PI);
        }
      }
      context.fillShape(shape);
    }} />;
}

/**
 * Placed crop layouts in the parent's rendered frame. Crop views show rows and
 * planned plant centres at their real spacing. The pattern never owns hits.
 * With `objectKey`, a layout is a click target of its bed (the bed is still
 * selected) that names its plan in `data-crop-layout-plan`, so the canvas can
 * open it for editing; the edited one draws its draft.
 */
export function GraphicalCropLayouts({
  entries, bed, surface, rotation, mode, taskSummaries, visibleRect, scale, selected, highlightedPlanId, timeRange,
  objectKey, onDraft, onGesture, onSelectPart, moveSelection, moveEvents, moveWithRegion = false, coarse = false,
}: {
  entries: readonly CropLayoutEntry[];
  bed: PlacementDimensions;
  surface: Surface;
  rotation: GraphicalRotation;
  mode: GraphicalDisplayMode;
  taskSummaries: ReadonlyMap<number, BedTaskSummary>;
  visibleRect?: LayoutRect;
  scale: number;
  timeRange?: boolean;
  highlightedPlanId?: number;
  /** The layout being edited and its unsaved rectangle in metres, if complete. */
  selected?: CropLayoutDraft | null;
  /** The bed's graphical object key; set only where layouts can be selected. */
  objectKey?: string;
  /** Lets the edited layout be dragged and resized on the canvas. */
  onDraft?: DraftLayoutGesture;
  onGesture?: LayoutGestureLifecycle;
  /** Selects another layout of the edited plan when it was drawn as several (#2299). */
  onSelectPart?: (part: number) => void;
  moveSelection?: MoveSelection<'layout'> | null;
  moveEvents?: (entry: CropLayoutEntry, selected: boolean) => KonvaNodeEvents;
  /**
   * A directly edited layout (#2349) moves with the region's checked move, which can change its bed
   * (#2295); its handles only resize and step aside while it moves.
   */
  moveWithRegion?: boolean;
  coarse?: boolean;
}) {
  const theme = useTheme();
  const size = { width: Number(bed.width_m), height: Number(bed.length_m) };
  if (!(size.width > 0 && size.height > 0)) return null;
  const detailed = mode !== 'tasks';
  const taskLayer = includesTasks(mode);
  const toCanvas = (rect: LayoutRect) => projectRectInParent(rect, size, surface, rotation);
  const inverse = ((360 - rotation) % 360) as GraphicalRotation;
  // A directly edited layout (#2349) too small on screen for its handles stays draggable as a whole;
  // its exact values remain in the inspector, and zooming in brings the handles back.
    const handleSet = (region: LayoutRect, row: boolean): 'all' | 'corners' | 'none' => {
    if (!moveWithRegion) return 'all';
    const anchor = coarse ? 22 : 11;
    const side = (row ? Math.max(region.width, region.height) : Math.min(region.width, region.height)) * scale;
    if (side >= 3 * anchor) return 'all';
    return coarse && !row && side >= 2 * anchor ? 'corners' : 'none';
  };
  const visible = visibleRect && rotateRectBetweenSizes({
    ...visibleRect, x: visibleRect.x - surface.x, y: visibleRect.y - surface.y,
  }, surface, size, inverse);
  // Successive layouts can overlap in a date range. Share the drawing
  // budget between their patterns so a dense season stays responsive.
  const rowLayouts = timeRange ? entries.filter(entry => !entry.taskOnly && entry.plan.layout?.kind === 'rows').length : 1;
  const pointLimit = Math.floor(MAX_VISIBLE_POINTS / Math.max(1, rowLayouts));
  const activeId = selected?.planId ?? highlightedPlanId;
  const movingItems = new Map(moveSelection?.items.map(item => [item.id, item]));
  const isHighlighted = (id: number) => id === activeId || movingItems.has(id);
  const renderOrder = movingItems.size || activeId !== undefined
    ? [...entries.filter(entry => !isHighlighted(entry.plan.id)), ...entries.filter(entry => isHighlighted(entry.plan.id))]
    : entries;
  return <>{renderOrder.map(entry => {
    const { plan, phase, taskOnly, proposed } = entry;
    if (!plan.layout) return null;
    const task = taskSummaries.get(plan.id);
    const urgency = taskLayer && task?.outstanding ? task.urgency : null;
    if (mode === 'tasks' && !urgency) return null;
    const taskColors = urgency ? bedTaskColors(theme, urgency) : undefined;
    const color = taskLayer ? taskColors?.glyph ?? theme.palette.text.secondary
      : phase ? graphicalCropPhaseColor(theme, phase, plan.crop_display_color)
      : plan.crop_display_color || theme.palette.success.main;
    const isSelected = selected?.planId === plan.id;
    const moving = movingItems.get(plan.id);
    const translating = Boolean(moving && (moveSelection?.dx || moveSelection?.dy));
    const highlighted = isHighlighted(plan.id);
    const succession = timeRange && !isSelected;
    const draft = isSelected && selected.rect;
    const displayed = displayedCropLayout(plan.layout, isSelected ? selected : undefined, moving, moveSelection);
    // A plan drawn as several layouts (#2299) shows each one; handles belong to the selected one.
    const pieces = plantLayoutPieces(displayed);
    const multiPart = pieces.length > 1;
    const activePart = isSelected ? Math.min(selected.activePart ?? 0, pieces.length - 1) : -1;
    const spacing = isSelected && selected.marginM === null ? null : isSelected ? selected.spacing : plan.layout_spacing;
    const patternColor = taskColors?.glyph ?? theme.palette.text.primary;
    const taskLabel = urgency && task ? `${BED_TASK_SYMBOLS[urgency]} ${task.outstanding}` : '';
    const events = moveEvents?.(entry, Boolean(moving));
    const draggable = Boolean(events?.onDragStart);
    const selectable = isSelected && multiPart && onSelectPart;
    // The edited plan keeps its handles while the drawing tool stays on for its next layout (#2299).
    const editable = isSelected && (onDraft || selectable);
    return (
      <Group key={plan.id} listening={Boolean(objectKey || editable)} data-testid={`crop-layout-${plan.id}`}>
        {pieces.map((layout, part) => {
          const rect = layoutRect(layout);
          const angle = layout.angle_deg === undefined ? undefined : Number(layout.angle_deg);
          const footprint = rowFootprint(rect, angle);
          const region = toCanvas(footprint.bounds);
          const projectPattern = (point: LayoutRect) => toCanvas({ ...point, ...footprint.project(point.x, point.y) });
          const corners = angle === undefined ? null : footprint.corners.flatMap(corner => {
            const point = toCanvas({ ...corner, width: 0, height: 0 });
            return [point.x, point.y];
          });
          const validDraft = !isSelected || (draft && !layoutExceedsBed(footprint.bounds, size));
          const pattern = detailed && !taskOnly && layout.kind === 'rows' && spacing && validDraft
            ? layoutRowPattern(layout, spacing) : null;
          const detail = pattern && rowDetail(pattern, corners ? undefined : visible, projectPattern, scale, pointLimit);
          // Crop names share the collision-aware annotation layer, including while editing.
          const showTaskLabel = part === 0 && (mode === 'tasks' || taskOnly) && taskLabel
            && region.width * scale >= 34 && region.height * scale >= 22;
          const choosesPart = selectable && part !== activePart;
                    const handles = handleSet(region, Boolean(corners));
          const regionProps = {
            fill: taskColors?.fill ?? alpha(color, succession ? 0.08 : taskLayer ? 0.18 : 0.4),
            ...(choosesPart ? { onClick: () => onSelectPart(part), onTap: () => onSelectPart(part) } : events),
            draggable: draggable && !choosesPart, name: draggable || choosesPart ? 'graphical-editable' : undefined,
            dragBoundFunc: draggable && !choosesPart ? function (this: Konva.Node) { return this.absolutePosition(); } : undefined,
            stroke: alpha(color, 0.9), strokeWidth: (highlighted && (!multiPart || part === activePart || !isSelected) ? 3 : 1.5) / scale,
            dash: proposed ? [1 / scale, 3 / scale] : layout.kind === 'area' || succession ? [6 / scale, 4 / scale] : undefined,
            // Choosing another layout of the edited plan is not a click on its bed.
            'data-graphical-object-key': choosesPart ? undefined : objectKey, 'data-crop-layout-plan': plan.id,
            'data-crop-layout-part': multiPart ? part : undefined,
            'data-testid': multiPart ? `crop-layout-region-${plan.id}-part-${part}` : `crop-layout-region-${plan.id}`,
            'data-layout-kind': layout.kind,
            'data-task-urgency': urgency ?? undefined, 'data-task-count': urgency ? task?.outstanding : undefined,
            'data-selected': (highlighted && (!isSelected || part === activePart || !multiPart)) || undefined,
          };
          return <Group key={part}>
            {corners ? <Line points={corners} closed {...regionProps} /> : <Rect {...region} {...regionProps} />}
            {detail?.points && <CropLayoutPlantPoints planId={plan.id} points={detail.points}
              region={region} fill={patternColor} />}
            {detail?.segments?.map((row, index) => {
              const start = projectPattern({ x: row.x1, y: row.y1, width: 0, height: 0 });
              const end = projectPattern({ x: row.x2, y: row.y2, width: 0, height: 0 });
              return <Line key={index} points={[start.x, start.y, end.x, end.y]} stroke={patternColor}
                strokeWidth={2 / scale} lineCap="round" listening={false} data-testid={`crop-layout-row-${plan.id}`} />;
            })}
            {showTaskLabel && <Text x={region.x} y={region.y} width={region.width} height={region.height}
              fontSize={TASK_MARKER_FONT.fontSize / scale} fontFamily={TASK_MARKER_FONT.fontFamily}
              fontStyle={TASK_MARKER_FONT.fontStyle} padding={4 / scale} align="center" verticalAlign="middle"
              wrap="none" ellipsis text={taskLabel} fill={taskColors?.glyph ?? theme.palette.text.primary}
              listening={false} data-testid={`crop-layout-label-${plan.id}`} />}
                        {part === activePart && onDraft && !(moveWithRegion && translating) && handles !== 'none'
              && (corners && angle !== undefined
              ? <RowLayoutHandles key={multiPart ? `part-${part}` : undefined} rect={rect} angle={angle} scale={scale}
                coarse={coarse} toCanvas={toCanvas}
                toLocal={point => rotateRectBetweenSizes({ ...point, x: point.x - surface.x, y: point.y - surface.y },
                  surface, size, inverse)}
                corners={corners} onDraft={onDraft} onGesture={onGesture} moveWithRegion={moveWithRegion} />
              : (
              <CropLayoutHandles key={multiPart ? `part-${part}` : undefined} rect={rect} surface={surface} size={size}
                                rotation={rotation} coarse={coarse} onDraft={onDraft} onGesture={onGesture} moveWithRegion={moveWithRegion}cornersOnly={handles === 'corners'} />
              ))}
          </Group>;
        })}
      </Group>
    );
  })}</>;
}
