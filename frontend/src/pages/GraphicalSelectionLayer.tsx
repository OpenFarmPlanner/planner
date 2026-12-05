import { useTheme } from '@mui/material/styles';
import { Circle, Group, Line, Rect } from 'react-konva';
import type { Rect as PlacementRect } from './graphicalLayoutUtils';

const MIN_RECT_PX = 10;
const STEM_RADIUS_PX = 8;
const drawingOrder = { location: 0, field: 1, bed: 2, layout: 3, stem: 4 } as const;

export interface GraphicalSelectionTarget {
  key: string;
  kind: keyof typeof drawingOrder;
  /** Exact world geometry. A stem supplies a zero-size rectangle at its centre. */
  rect: PlacementRect;
  outline?: number[];
  testId: string;
  invalid?: boolean;
}

function pad(rect: PlacementRect, dx: number, dy = dx): PlacementRect {
  return { x: rect.x - dx, y: rect.y - dy, width: rect.width + 2 * dx, height: rect.height + 2 * dy };
}

function markerBounds(target: GraphicalSelectionTarget, scale: number): PlacementRect {
  if (target.kind === 'stem') return pad(target.rect, STEM_RADIUS_PX / scale);
  const minimum = MIN_RECT_PX / scale;
  // Area borders and the crop/geometry strokes they surround stay visible inside the halo.
  return pad(target.rect, 3 / scale + Math.max(0, minimum - target.rect.width) / 2,
    3 / scale + Math.max(0, minimum - target.rect.height) / 2);
}

function selectionBounds(rects: readonly PlacementRect[]): PlacementRect | undefined {
  if (rects.length < 2) return undefined;
  const x = Math.min(...rects.map(rect => rect.x));
  const y = Math.min(...rects.map(rect => rect.y));
  const right = Math.max(...rects.map(rect => rect.x + rect.width));
  const bottom = Math.max(...rects.map(rect => rect.y + rect.height));
  // An ancestor that covers the other selected objects already outlines the group.
  if (rects.some(rect => rect.x === x && rect.y === y && rect.x + rect.width === right
    && rect.y + rect.height === bottom)) return undefined;
  return { x, y, width: right - x, height: bottom - y };
}

/** Drawn above the scene. None of these marks takes part in canvas hit testing. */
export function GraphicalSelectionLayer({ targets, scale }: {
  targets: readonly GraphicalSelectionTarget[];
  scale: number;
}) {
  const theme = useTheme();
  if (!targets.length) return null;
  const markers = [...targets].sort((a, b) => drawingOrder[a.kind] - drawingOrder[b.kind])
    .map(target => ({ target, rect: markerBounds(target, scale) }));
  const group = selectionBounds(markers.map(marker => marker.rect));
  const edge = { stroke: theme.palette.graphicSelection, strokeWidth: 3, strokeScaleEnabled: false };
  const halo = { stroke: theme.palette.common.white, strokeWidth: 6, strokeScaleEnabled: false };
  const invalid = { stroke: theme.palette.error.dark, strokeWidth: 2.5, strokeScaleEnabled: false, dash: [4 / scale, 4 / scale] };
  const corners = 3 / scale;

  return (
    <Group listening={false} data-testid="graphical-selection-layer">
      {group && (
        <Rect {...pad(group, 6 / scale)} cornerRadius={corners}
          stroke={edge.stroke} opacity={0.65} strokeWidth={1.5} strokeScaleEnabled={false}
          data-testid="graphical-selection-group-outline" />
      )}
      {markers.map(({ target, rect }) => {
        const testAttrs = { 'data-testid': target.testId, 'data-selection-key': target.key,
          'data-selection-kind': target.kind };
        if (target.kind === 'stem') {
          const point = { x: target.rect.x, y: target.rect.y };
          const radius = STEM_RADIUS_PX / scale;
          return (
            <Group key={target.key}>
              <Circle {...point} radius={radius} {...halo} />
              <Circle {...point} radius={radius} {...edge} {...testAttrs} />
              {target.invalid && <Circle {...point} radius={radius + 5 / scale} {...invalid}
                data-testid="graphical-selection-invalid-outline" />}
            </Group>
          );
        }
        if (target.outline) {
          return (
            <Group key={target.key}>
              <Line points={target.outline} closed lineJoin="round" {...halo} />
              <Line points={target.outline} closed lineJoin="round" {...edge} {...testAttrs} />
              {target.invalid && <Line points={target.outline} closed lineJoin="round" {...invalid}
                data-testid="graphical-selection-invalid-outline" />}
            </Group>
          );
        }
        return (
          <Group key={target.key}>
            <Rect {...rect} cornerRadius={corners} {...halo} />
            <Rect {...rect} cornerRadius={corners} {...edge} {...testAttrs} />
            {target.invalid && <Rect {...pad(rect, 5 / scale)} cornerRadius={corners} {...invalid}
              data-testid="graphical-selection-invalid-outline" />}
          </Group>
        );
      })}
    </Group>
  );
}
