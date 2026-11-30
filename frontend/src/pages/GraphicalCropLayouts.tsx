import { Group, Line, Rect } from 'react-konva';
import { useTheme } from '@mui/material';
import { alpha } from '@mui/material/styles';
import type { PlantingPlan } from '../api/types';
import { layoutRect, layoutRowSegments } from '../planting-plans/plantLayouts';
import { rotateRectBetweenSizes, type GraphicalRotation } from './graphicalLayoutUtils';
import { graphicalCropPhaseColor } from './graphicalDisplayStyle';
import type { BedCultivationEntry } from './graphicalCultivation';
import type { PlacementDimensions } from './individualPlantGeometry';

export interface CropLayoutEntry {
  plan: PlantingPlan & { id: number };
  phase: BedCultivationEntry['phase'];
}

interface Surface { x: number; y: number; width: number; height: number }

/**
 * Placed crop layouts of one bed (#1582) in the bed's rendered frame. Planting
 * details draws the generated rows at their real spacing; the crop modes show
 * only the simplified region. Rows are never individual, selectable plants.
 */
export function GraphicalCropLayouts({ entries, bed, surface, rotation, detailed, scale }: {
  entries: readonly CropLayoutEntry[];
  bed: PlacementDimensions;
  surface: Surface;
  rotation: GraphicalRotation;
  detailed: boolean;
  scale: number;
}) {
  const theme = useTheme();
  const size = { width: Number(bed.width_m), height: Number(bed.length_m) };
  if (!(size.width > 0 && size.height > 0)) return null;
  const toCanvas = (rect: { x: number; y: number; width: number; height: number }) => {
    const mapped = rotateRectBetweenSizes(rect, size, surface, rotation);
    return { ...mapped, x: mapped.x + surface.x, y: mapped.y + surface.y };
  };
  return <>{entries.map(({ plan, phase }) => {
    if (!plan.layout) return null;
    const color = phase ? graphicalCropPhaseColor(theme, phase, plan.crop_display_color)
      : plan.crop_display_color || theme.palette.success.main;
    const region = toCanvas(layoutRect(plan.layout));
    const rows = detailed && plan.layout.kind === 'rows' && plan.layout_spacing
      ? layoutRowSegments(plan.layout, plan.layout_spacing) : [];
    return (
      <Group key={plan.id} listening={false} data-testid={`crop-layout-${plan.id}`}>
        <Rect {...region} fill={alpha(color, detailed ? 0.18 : 0.4)} stroke={alpha(color, 0.9)}
          strokeWidth={1.5 / scale} dash={plan.layout.kind === 'area' ? [6 / scale, 4 / scale] : undefined}
          data-testid={`crop-layout-region-${plan.id}`} data-layout-kind={plan.layout.kind} />
        {rows.map((row, index) => {
          const start = toCanvas({ x: row.x1, y: row.y1, width: 0, height: 0 });
          const end = toCanvas({ x: row.x2, y: row.y2, width: 0, height: 0 });
          return <Line key={index} points={[start.x, start.y, end.x, end.y]} stroke={alpha(color, 0.95)}
            strokeWidth={2 / scale} lineCap="round" data-testid={`crop-layout-row-${plan.id}`} />;
        })}
      </Group>
    );
  })}</>;
}
