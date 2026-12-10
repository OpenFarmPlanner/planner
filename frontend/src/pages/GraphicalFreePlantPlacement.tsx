import { useRef } from 'react';
import { alpha, useTheme } from '@mui/material/styles';
import { Circle, Group, Rect } from 'react-konva';
import type { KonvaEventObject } from 'konva/lib/Node';
import type { GraphicPlacementResolution } from './graphicalPlantPlacement';
import type { Position, Rect as CanvasRect, RectSize } from './graphicalLayoutUtils';
import type { ViewportState } from './graphicalViewport';
import { hasShift } from './graphicalAreaDrag';
import type { PlantingTool } from './individualPlantTools';

type Press = KonvaEventObject<MouseEvent | TouchEvent>;
const DRAG_DISTANCE = 8;

/** Positive for the clockwise order of a canvas rectangle (y grows downwards). */
const signedArea = (points: readonly Position[]) => points.reduce((sum, point, index) => {
  const next = points[(index + 1) % points.length];
  return sum + point.x * next.y - next.x * point.y;
}, 0);

/**
 * The canvas surface of the planting tools (#2117). Single places a plant per click or tap. Row and
 * Area take two points: a mouse drag draws from press to release; a click, tap or Enter without a
 * drag sets the first point and the next one finishes. One-finger touch drags keep panning.
 */
export function GraphicalFreePlantPlacement({
  viewport, size, surface, preview, targetOutline, point, pointInvalid = false, tool = 'add', canStart = true, anchor = null, holes, onPreview, onPlace,
  onAnchor, onSegment,
}: {
  viewport: ViewportState;
  size: RectSize;
  surface?: CanvasRect;
  preview: GraphicPlacementResolution | null;
  /** The area a row or area joins (#2351), outlined instead of the area under the pointer. */
  targetOutline?: CanvasRect | null;
  point: Position | null;
  /** Whether the cursor or live gesture is currently in an invalid placement state (#2500). */
  pointInvalid?: boolean;
  tool?: PlantingTool;
  canStart?: boolean;
  /** The first point of a row or area, in world coordinates. */
  anchor?: Position | null;
  /**
   * World outlines left to the shapes below until a row or area is started: the layouts of a new
   * plan and their handles stay editable while the tool draws the next one (#2299).
   */
  holes?: readonly (readonly Position[])[];
  onPreview: (point: Position | null, bypass?: boolean) => void;
  onPlace: (point: Position, bypass?: boolean) => void;
  onAnchor?: (point: Position | null) => boolean | void;
  onSegment?: (start: Position, end: Position) => void;
}) {
  const theme = useTheme();
  const press = useRef<Position | null>(null);
  const drawing = useRef<Position | null>(null);
  const twoPoint = tool !== 'add';
  const begin = (event: Press) => {
    const stage = event.target.getStage();
    const singlePress = 'touches' in event.evt ? event.evt.touches.length === 1 : event.evt.button === 0;
    press.current = singlePress && canStart ? stage?.getPointerPosition() ?? null : null;
    drawing.current = null;
    onPreview(singlePress ? stage?.getRelativePointerPosition() ?? null : null, hasShift(event.evt));
  };
  const move = (event: Press) => {
    const stage = event.target.getStage();
    if ('touches' in event.evt && event.evt.touches.length !== 1) {
      press.current = null;
      onPreview(null);
      return;
    }
    const pointer = stage?.getPointerPosition();
    const world = stage?.getRelativePointerPosition() ?? null;
    if (press.current && pointer && Math.hypot(press.current.x - pointer.x, press.current.y - pointer.y) > DRAG_DISTANCE) {
      // A mouse drag draws a row or an area; any other drag stays a pan.
      const mouseDraw = twoPoint && !('touches' in event.evt) && !drawing.current && !anchor;
      if (mouseDraw && stage) {
        const start = stage.getTransform().copy().invert().point(press.current);
        if (onAnchor?.(start) !== false) drawing.current = start;
      }
      press.current = null;
    }
    onPreview(world, hasShift(event.evt));
  };
  const release = (event: Press) => {
    const start = drawing.current;
    drawing.current = null;
    const world = event.target.getStage()?.getRelativePointerPosition();
    if (!start || !world) return;
    event.cancelBubble = true;
    onSegment?.(start, world);
  };
  const place = (event: Press) => {
    const stage = event.target.getStage();
    const start = press.current;
    press.current = null;
    const pixel = stage?.getPointerPosition();
    const world = stage?.getRelativePointerPosition();
    if (!start || !world || !pixel || Math.hypot(start.x - pixel.x, start.y - pixel.y) > DRAG_DISTANCE) return;
    event.cancelBubble = true;
    if (!twoPoint) onPlace(world, hasShift(event.evt));
    else if (anchor) onSegment?.(anchor, world);
    else onAnchor?.(world);
  };
  const outline = targetOutline !== undefined ? targetOutline : preview && 'frame' in preview ? preview.frame.world : null;
  const target = surface ?? { x: -viewport.x / viewport.scale, y: -viewport.y / viewport.scale,
    width: size.width / viewport.scale, height: size.height / viewport.scale };
  const invalidDot = pointInvalid || Boolean(preview && 'error' in preview);

  return <Group>
    {outline && <Rect {...outline} listening={false} data-testid="planting-target-outline"
      fill={alpha(theme.palette.primary.main, 0.12)} stroke={theme.palette.primary.main}
      strokeWidth={2} strokeScaleEnabled={false} />}
    {point && <Circle {...point} radius={6 / viewport.scale} listening={false}
      fill={invalidDot ? theme.palette.error.main : theme.palette.primary.main}
      stroke={theme.palette.background.paper} strokeWidth={2} strokeScaleEnabled={false}
      data-testid="planting-cursor-dot" data-invalid={invalidDot ? 'true' : undefined} />}
    <Rect {...target} hitFunc={holes?.length ? (context, shape) => {
      // Konva draws a hit region in the shape's own coordinates, which start at its corner.
      context.beginPath();
      context.rect(0, 0, target.width, target.height);
      if (!press.current && !drawing.current && !anchor) {
        for (const hole of holes) {
          // Wound against the surface, so the non-zero rule leaves the hole out of the hit region.
          const points = signedArea(hole) > 0 ? [...hole].reverse() : hole;
          points.forEach((corner, index) => {
            const x = corner.x - target.x;
            const y = corner.y - target.y;
            if (index) context.lineTo(x, y);
            else context.moveTo(x, y);
          });
          context.closePath();
        }
      }
      context.fillStrokeShape(shape);
    } : undefined}
      fill="transparent" name="individual-placement-surface" data-testid="individual-free-placement-surface"
      onMouseDown={begin} onMouseMove={move} onMouseUp={release}
      onMouseLeave={() => {
        press.current = null;
        if (drawing.current) {
          drawing.current = null;
          onAnchor?.(null);
        }
        onPreview(null);
      }}
      onTouchStart={begin} onTouchMove={move}
      onTouchCancel={() => { press.current = null; onPreview(null); }} onClick={place} onTap={place} />
  </Group>;
}
