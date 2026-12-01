import { useEffect, useRef } from 'react';
import type Konva from 'konva';
import { Group, Line, Rect, Transformer } from 'react-konva';
import { useTheme } from '@mui/material';
import { alpha } from '@mui/material/styles';
import type { PlantingPlan } from '../api/types';
import { layoutRect, layoutRowSegments, type LayoutRect, type RowDirection } from '../planting-plans/plantLayouts';
import { projectRectInParent, rotateRectBetweenSizes, type GraphicalRotation } from './graphicalLayoutUtils';
import { graphicalCropPhaseColor } from './graphicalDisplayStyle';
import type { BedCultivationEntry } from './graphicalCultivation';
import type { PlacementDimensions } from './individualPlantGeometry';

export interface CropLayoutEntry {
  plan: PlantingPlan & { id: number };
  phase: BedCultivationEntry['phase'];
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
  onGesture?: (phase: 'start' | 'end') => void;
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
    <Rect ref={proxy} {...region} fill="transparent" draggable data-testid="crop-layout-drag-proxy"
      onDragStart={() => onGesture?.('start')} onDragMove={report}
      onDragEnd={() => { report(); onGesture?.('end'); }} />
    <Transformer ref={transformer} rotateEnabled={false} flipEnabled={false} keepRatio={false} ignoreStroke
      anchorSize={coarse ? 22 : 11} anchorCornerRadius={2}
      borderStroke={theme.palette.primary.main} anchorStroke={theme.palette.primary.main}
      anchorFill={theme.palette.background.paper}
      boundBoxFunc={(oldBox, newBox) => (newBox.width < 4 || newBox.height < 4 ? oldBox : newBox)}
      onTransformStart={() => onGesture?.('start')} onTransform={report}
      onTransformEnd={() => { report(); onGesture?.('end'); }} />
  </>;
}

/**
 * Placed crop layouts of one bed (#1582) in the bed's rendered frame. Planting
 * details draws the generated rows at their real spacing; the crop modes show
 * only the simplified region. Rows are never individual, selectable plants.
 * With `objectKey`, a layout is a click target of its bed (the bed is still
 * selected) that names its plan in `data-crop-layout-plan`, so the canvas can
 * open it for editing; the edited one draws its draft.
 */
export function GraphicalCropLayouts({
  entries, bed, surface, rotation, detailed, scale, selected, highlightedPlanId, objectKey, onDraft, onGesture, coarse = false,
}: {
  entries: readonly CropLayoutEntry[];
  bed: PlacementDimensions;
  surface: Surface;
  rotation: GraphicalRotation;
  detailed: boolean;
  scale: number;
  highlightedPlanId?: number;
  /** The layout being edited and its unsaved rectangle in metres, if complete. */
  selected?: { planId: number; rect: LayoutRect | null; direction?: RowDirection;
    spacing?: PlantingPlan['layout_spacing']; marginM?: number | null } | null;
  /** The bed's graphical object key; set only where layouts can be selected. */
  objectKey?: string;
  /** Lets the edited layout be dragged and resized on the canvas. */
  onDraft?: (rect: LayoutRect) => void;
  onGesture?: (phase: 'start' | 'end') => void;
  coarse?: boolean;
}) {
  const theme = useTheme();
  const size = { width: Number(bed.width_m), height: Number(bed.length_m) };
  if (!(size.width > 0 && size.height > 0)) return null;
  const toCanvas = (rect: LayoutRect) => projectRectInParent(rect, size, surface, rotation);
  const activeId = selected?.planId ?? highlightedPlanId;
  const active = entries.find(entry => entry.plan.id === activeId);
  const renderOrder = active ? [...entries.filter(entry => entry !== active), active] : entries;
  return <>{renderOrder.map(({ plan, phase }) => {
    if (!plan.layout) return null;
    const color = phase ? graphicalCropPhaseColor(theme, phase, plan.crop_display_color)
      : plan.crop_display_color || theme.palette.success.main;
    const isSelected = selected?.planId === plan.id;
    const highlighted = isSelected || highlightedPlanId === plan.id;
    const draft = isSelected && selected.rect;
    const layout = draft ? {
      ...plan.layout, direction: selected.direction, margin_m: selected.marginM ?? null,
      x_m: draft.x, y_m: draft.y, width_m: draft.width, length_m: draft.height,
    } : plan.layout;
    const region = toCanvas(layoutRect(layout));
    const spacing = isSelected ? selected.marginM === null ? null : selected.spacing : plan.layout_spacing;
    const rows = detailed && layout.kind === 'rows' && spacing ? layoutRowSegments(layout, spacing) : [];
    return (
      <Group key={plan.id} listening={Boolean(objectKey)} data-testid={`crop-layout-${plan.id}`}>
        <Rect {...region} fill={alpha(color, detailed ? 0.18 : 0.4)}
          stroke={highlighted ? theme.palette.primary.main : alpha(color, 0.9)}
          strokeWidth={(highlighted ? 3 : 1.5) / scale} dash={layout.kind === 'area' ? [6 / scale, 4 / scale] : undefined}
          data-graphical-object-key={objectKey} data-crop-layout-plan={plan.id}
          data-testid={`crop-layout-region-${plan.id}`} data-layout-kind={layout.kind}
          data-selected={highlighted || undefined} />
        {rows.map((row, index) => {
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
