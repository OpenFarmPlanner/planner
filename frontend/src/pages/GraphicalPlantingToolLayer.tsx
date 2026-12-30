import { useEffect, useRef } from 'react';
import type Konva from 'konva';
import { alpha, useTheme } from '@mui/material/styles';
import { Circle, Group, Label, Line, Rect, Tag, Text, Transformer } from 'react-konva';
import { useMetreGrid } from '../hooks/useMetreGrid';
import type { Rect as CanvasRect } from './graphicalLayoutUtils';
import type { ToolArea, ToolSegment } from './graphicalPlantingTools';
import { areaFromCorners, worldRectOf, type TargetFrame } from './individualPlantTools';

const LABEL_FONT_PX = 12;

/**
 * The live preview of the row and area tools on the main canvas (#2117): the drawn line or
 * rectangle, its plant points and a dimension and count label. The latest drawn area keeps move
 * and resize handles; changing it refills the area as one step.
 */
export function GraphicalPlantingToolLayer({
  frame, scale, segment, label, areas, editableArea, disabled, onAreaChange,
}: {
  frame: TargetFrame;
  scale: number;
  segment: ToolSegment | null;
  label: string | null;
  areas: readonly ToolArea[];
  editableArea: ToolArea | null;
  disabled: boolean;
  onAreaChange: (area: ToolArea, rect: CanvasRect) => void;
}) {
  const theme = useTheme();
  const grid = useMetreGrid();
  const stroke = theme.palette.primary.main;
  const invalid = Boolean(segment?.problem);
  const previewStroke = invalid ? theme.palette.error.main : stroke;
  const areaRef = useRef<Konva.Rect>(null);
  const transformerRef = useRef<Konva.Transformer>(null);
  const editableRect = editableArea ? worldRectOf(frame, editableArea.rect) : null;
  useEffect(() => {
    const transformer = transformerRef.current;
    if (!transformer) return;
    transformer.nodes(areaRef.current ? [areaRef.current] : []);
    transformer.getLayer()?.batchDraw();
  }, [editableArea, disabled]);

  const commit = (node: Konva.Rect) => {
    if (!editableArea) return;
    const width = node.width() * node.scaleX();
    const height = node.height() * node.scaleY();
    node.scale({ x: 1, y: 1 });
    const a = frame.toLocal({ x: node.x(), y: node.y() });
    const b = frame.toLocal({ x: node.x() + width, y: node.y() + height });
    const rect = areaFromCorners(a, b, grid.roundCorner);
    if (rect) onAreaChange(editableArea, rect);
    else if (editableRect) node.setAttrs({ ...editableRect });
  };

  const points = segment?.points.map(point => frame.toWorld(point)) ?? [];
  const start = segment && frame.toWorld(segment.start);
  const end = segment && frame.toWorld(segment.end);
  const drawnRect = segment?.rect ? worldRectOf(frame, segment.rect) : null;

  return (
    <Group data-testid="planting-tool-layer">
      {areas.map(area => (
        <Rect key={area.id} {...worldRectOf(frame, area.rect)} listening={false} stroke={stroke} strokeWidth={1}
          strokeScaleEnabled={false} dash={[6, 4]} data-testid="planting-tool-area" />
      ))}
      {editableArea && editableRect && !disabled && <>
        <Rect ref={areaRef} {...editableRect} draggable fill={alpha(stroke, 0.06)} name="planting-tool-area-handle"
          data-testid="planting-tool-area-handle"
          onDragEnd={event => commit(event.target as Konva.Rect)}
          onTransformEnd={event => commit(event.target as Konva.Rect)} />
        <Transformer ref={transformerRef} rotateEnabled={false} keepRatio={false} flipEnabled={false}
          anchorSize={10} borderStroke={stroke} anchorStroke={stroke} ignoreStroke />
      </>}
      {segment?.tool === 'row' && start && end && (
        <Line points={[start.x, start.y, end.x, end.y]} listening={false} stroke={previewStroke} strokeWidth={2}
          strokeScaleEnabled={false} dash={[6, 4]} data-testid="planting-tool-row"
          data-invalid={invalid ? 'true' : undefined} />
      )}
      {drawnRect && (
        <Rect {...drawnRect} listening={false} stroke={previewStroke} strokeWidth={2} strokeScaleEnabled={false}
          dash={[6, 4]} fill={alpha(previewStroke, 0.08)} data-testid="planting-tool-rect"
          data-invalid={invalid ? 'true' : undefined} />
      )}
      {points.map((point, index) => (
        <Circle key={index} {...point} radius={4 / scale} listening={false} fill={stroke}
          stroke={theme.palette.background.paper} strokeWidth={1} strokeScaleEnabled={false} />
      ))}
      {label && end && (
        <Label x={end.x} y={end.y} offsetY={-8} offsetX={-8} listening={false} scaleX={1 / scale} scaleY={1 / scale}>
          <Tag fill={theme.palette.background.paper}
            stroke={invalid ? theme.palette.error.main : theme.palette.divider} cornerRadius={3} />
          <Text text={label} padding={4} fontSize={LABEL_FONT_PX}
            fill={invalid ? theme.palette.error.main : theme.palette.text.primary}
            data-testid="planting-tool-label" data-invalid={invalid ? 'true' : undefined} />
        </Label>
      )}
    </Group>
  );
}
