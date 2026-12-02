import { useEffect, useRef } from 'react';
import type Konva from 'konva';
import { Group, Line, Rect, Shape, Text, Transformer, type KonvaNodeEvents } from 'react-konva';
import { useTheme } from '@mui/material';
import { alpha } from '@mui/material/styles';
import type { PlantingPlan } from '../api/types';
import {
  layoutExceedsBed, layoutRect, layoutRowPattern, layoutRowSegments, visibleLayoutPlantGrid,
  type LayoutRect, type LayoutRowPattern, type RowDirection,
} from '../planting-plans/plantLayouts';
import { projectRectInParent, rotateRectBetweenSizes, type GraphicalRotation } from './graphicalLayoutUtils';
import { graphicalCropPhaseColor } from './graphicalDisplayStyle';
import { includesTasks, type BedCultivationEntry, type GraphicalDisplayMode } from './graphicalCultivation';
import type { PlacementDimensions } from './individualPlantGeometry';
import type { BedTaskSummary } from '../components/tasks/bedTaskUrgency';
import { bedTaskColors, BED_TASK_SYMBOLS } from './graphicalBedTaskStyle';
import { formatCropDisplayName } from '../crops/cropDisplay';
import type { CropLayoutGestureKind } from './useCropLayoutEdit';
import type { MoveSelection } from './useGraphicalMoveSelection';

export interface CropLayoutEntry {
  plan: PlantingPlan & { id: number };
  phase: BedCultivationEntry['phase'];
  taskOnly?: boolean;
}

interface Surface { x: number; y: number; width: number; height: number }

/** Drawn layouts snap to whole centimetres. */
const SNAP_M = 0.01;
const snap = (value: number) => Number((Math.round(value / SNAP_M) * SNAP_M).toFixed(2));

/**
 * Drag and resize handles of the edited layout. They sit on a proxy without an
 * object key, so a drag moves the layout instead of panning the canvas, and
 * report the rectangle in bed metres, inside the bed and on a 1 cm grid.
 */
function CropLayoutHandles({ region, surface, size, rotation, coarse, onDraft, onGesture }: {
  region: Surface;
  surface: Surface;
  size: { width: number; height: number };
  rotation: GraphicalRotation;
  /** Larger handles for touch. */
  coarse: boolean;
  onDraft: (rect: LayoutRect) => void;
  /** A drag or resize starts or ends, so it can count as one undo step (#1780). */
  onGesture?: (phase: 'start' | 'end', kind: CropLayoutGestureKind, cancelled?: boolean) => void;
}) {
  const theme = useTheme();
  const proxy = useRef<Konva.Rect | null>(null);
  const transformer = useRef<Konva.Transformer | null>(null);
  useEffect(() => {
    transformer.current?.nodes(proxy.current ? [proxy.current] : []);
    transformer.current?.getLayer()?.batchDraw();
  }, []);
  const inverse = ((360 - rotation) % 360) as GraphicalRotation;
  const report = () => {
    const node = proxy.current;
    if (!node) return;
    const width = Math.min(surface.width, Math.max(1, node.width() * node.scaleX()));
    const height = Math.min(surface.height, Math.max(1, node.height() * node.scaleY()));
    const x = Math.min(Math.max(node.x(), surface.x), surface.x + surface.width - width);
    const y = Math.min(Math.max(node.y(), surface.y), surface.y + surface.height - height);
    node.setAttrs({ x, y, width, height, scaleX: 1, scaleY: 1 });
    const metres = rotateRectBetweenSizes({ x: x - surface.x, y: y - surface.y, width, height }, surface, size, inverse);
    const rect = {
      width: Math.max(SNAP_M, Math.min(size.width, snap(metres.width))),
      height: Math.max(SNAP_M, Math.min(size.height, snap(metres.height))),
      x: 0, y: 0,
    };
    rect.x = snap(Math.max(0, Math.min(size.width - rect.width, metres.x)));
    rect.y = snap(Math.max(0, Math.min(size.height - rect.height, metres.y)));
    onDraft(rect);
  };
  return <>
    <Rect ref={proxy} {...region} fill="transparent" draggable name="graphical-editable" data-testid="crop-layout-drag-proxy"
      onDragStart={() => onGesture?.('start', 'move')} onDragMove={report}
      onDragEnd={event => {
        const cancelled = !event.evt || event.evt.type.endsWith('cancel');
        if (!cancelled) report();
        onGesture?.('end', 'move', cancelled);
      }} />
    <Transformer ref={transformer} rotateEnabled={false} flipEnabled={false} keepRatio={false} ignoreStroke
      anchorSize={coarse ? 22 : 11} anchorCornerRadius={2}
      borderStroke={theme.palette.primary.main} anchorStroke={theme.palette.primary.main}
      anchorFill={theme.palette.background.paper}
      boundBoxFunc={(oldBox, newBox) => (newBox.width < 4 || newBox.height < 4 ? oldBox : newBox)}
      onTransformStart={() => onGesture?.('start', 'resize')} onTransform={report}
      onTransformEnd={() => { report(); onGesture?.('end', 'resize'); }} />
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
    const count = grid.rows.count * grid.plants.count;
    if (!count) return null;
    if (count <= pointLimit) {
      return { points: { start: projectPatternPoint(grid.rows.first, grid.plants.first),
        rowStep, plantStep, rowCount: grid.rows.count, plantsPerRow: grid.plants.count, radius } };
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
  const { start, rowStep, plantStep, rowCount, plantsPerRow, radius } = points;
  return <Shape {...region} fill={fill} listening={false} perfectDrawEnabled={false}
    data-testid={`crop-layout-points-${planId}`}
    sceneFunc={(context, shape) => {
      context.beginPath();
      for (let row = 0; row < rowCount; row += 1) {
        const rowX = start.x - region.x + row * rowStep.x;
        const rowY = start.y - region.y + row * rowStep.y;
        for (let plant = 0; plant < plantsPerRow; plant += 1) {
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
 * Placed crop layouts of one bed (#1582) in the bed's rendered frame. Planting
 * details draws row lines or planned plant centres at their real spacing.
 * The crop modes show the simplified region. The pattern never owns hits.
 * With `objectKey`, a layout is a click target of its bed (the bed is still
 * selected) that names its plan in `data-crop-layout-plan`, so the canvas can
 * open it for editing; the edited one draws its draft.
 */
export function GraphicalCropLayouts({
  entries, bed, surface, rotation, mode, taskSummaries, visibleRect, scale, selected, highlightedPlanId, timeRange,
  objectKey, onDraft, onGesture, moveSelection, moveEvents, coarse = false,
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
  selected?: { planId: number; rect: LayoutRect | null; direction?: RowDirection;
    spacing?: PlantingPlan['layout_spacing']; marginM?: number | null } | null;
  /** The bed's graphical object key; set only where layouts can be selected. */
  objectKey?: string;
  /** Lets the edited layout be dragged and resized on the canvas. */
  onDraft?: (rect: LayoutRect) => void;
  onGesture?: (phase: 'start' | 'end', kind: CropLayoutGestureKind, cancelled?: boolean) => void;
  moveSelection?: MoveSelection<'layout'> | null;
  moveEvents?: (planId: number, selected: boolean) => KonvaNodeEvents;
  coarse?: boolean;
}) {
  const theme = useTheme();
  const size = { width: Number(bed.width_m), height: Number(bed.length_m) };
  if (!(size.width > 0 && size.height > 0)) return null;
  const detailed = mode === 'areas';
  const taskLayer = includesTasks(mode);
  const toCanvas = (rect: LayoutRect) => projectRectInParent(rect, size, surface, rotation);
  const inverse = ((360 - rotation) % 360) as GraphicalRotation;
  const visible = visibleRect && rotateRectBetweenSizes({
    ...visibleRect, x: visibleRect.x - surface.x, y: visibleRect.y - surface.y,
  }, surface, size, inverse);
  // Successive layouts can overlap in a date range. Share the drawing
  // budget between their patterns so a dense season stays responsive.
  const rowLayouts = timeRange ? entries.filter(entry => entry.plan.layout?.kind === 'rows').length : 1;
  const pointLimit = Math.floor(MAX_VISIBLE_POINTS / Math.max(1, rowLayouts));
  const activeId = selected?.planId ?? highlightedPlanId;
  const movingItems = new Map(moveSelection?.items.map(item => [item.id, item]));
  const isHighlighted = (id: number) => id === activeId || movingItems.has(id);
  const renderOrder = movingItems.size || activeId !== undefined
    ? [...entries.filter(entry => !isHighlighted(entry.plan.id)), ...entries.filter(entry => isHighlighted(entry.plan.id))]
    : entries;
  return <>{renderOrder.map(({ plan, phase, taskOnly }) => {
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
    const highlighted = isHighlighted(plan.id);
    const succession = timeRange && !isSelected;
    const draft = isSelected && selected.rect;
    const layout = draft ? {
      ...plan.layout, direction: selected.direction, margin_m: selected.marginM ?? null,
      x_m: draft.x, y_m: draft.y, width_m: draft.width, length_m: draft.height,
    } : plan.layout;
    const movingLayout = moving && moveSelection && (moveSelection.dx || moveSelection.dy)
      ? { ...layout, x_m: moving.x + moveSelection.dx, y_m: moving.y + moveSelection.dy,
        width_m: moving.width, length_m: moving.height } : layout;
    const region = toCanvas(layoutRect(movingLayout));
    const spacing = isSelected && selected.marginM === null ? null : isSelected ? selected.spacing : plan.layout_spacing;
    const validDraft = !isSelected || (draft && !layoutExceedsBed(draft, size));
    const pattern = detailed && layout.kind === 'rows' && spacing && validDraft
      ? layoutRowPattern(movingLayout, spacing) : null;
    const detail = pattern && rowDetail(pattern, visible, toCanvas, scale, pointLimit);
    const taskLabel = urgency && task ? `${BED_TASK_SYMBOLS[urgency]} ${task.outstanding}` : '';
    const label = mode === 'tasks' || taskOnly ? taskLabel : formatCropDisplayName(plan);
    const showLabel = label && region.width * scale >= (mode === 'tasks' || taskOnly ? 30 : 54)
      && region.height * scale >= 20 && !isSelected && (!detailed || !detail);
    const events = moveEvents?.(plan.id, Boolean(moving));
    const draggable = Boolean(events?.onDragStart);
    return (
      <Group key={plan.id} listening={Boolean(objectKey)} data-testid={`crop-layout-${plan.id}`}>
        <Rect {...region} fill={taskColors?.fill ?? alpha(color, succession ? 0.08 : detailed || taskLayer ? 0.18 : 0.4)}
          {...events} draggable={draggable} name={draggable ? 'graphical-editable' : undefined}
          dragBoundFunc={draggable ? function (this: Konva.Node) { return this.absolutePosition(); } : undefined}
          stroke={highlighted ? theme.palette.primary.main : alpha(color, 0.9)}
          strokeWidth={(highlighted ? 3 : 1.5) / scale}
          dash={layout.kind === 'area' || succession ? [6 / scale, 4 / scale] : undefined}
          data-graphical-object-key={objectKey} data-crop-layout-plan={plan.id}
          data-testid={`crop-layout-region-${plan.id}`} data-layout-kind={layout.kind}
          data-task-urgency={urgency ?? undefined} data-task-count={urgency ? task?.outstanding : undefined}
          data-selected={highlighted || undefined} />
        {showLabel && <Text x={region.x} y={region.y} width={region.width} height={region.height}
          fontSize={12 / scale} padding={4 / scale} align="center" verticalAlign="middle" wrap="none" ellipsis
          text={label} fill={taskColors?.glyph ?? theme.palette.text.primary} listening={false} />}
        {detail?.points && <CropLayoutPlantPoints planId={plan.id} points={detail.points}
          region={region} fill={alpha(color, 0.95)} />}
        {detail?.segments?.map((row, index) => {
          const start = toCanvas({ x: row.x1, y: row.y1, width: 0, height: 0 });
          const end = toCanvas({ x: row.x2, y: row.y2, width: 0, height: 0 });
          return <Line key={index} points={[start.x, start.y, end.x, end.y]} stroke={alpha(color, 0.95)}
            strokeWidth={2 / scale} lineCap="round" listening={false} data-testid={`crop-layout-row-${plan.id}`} />;
        })}
        {isSelected && onDraft && (
          <CropLayoutHandles region={region} surface={surface} size={size} rotation={rotation}
            coarse={coarse} onDraft={onDraft} onGesture={onGesture} />
        )}
      </Group>
    );
  })}</>;
}
