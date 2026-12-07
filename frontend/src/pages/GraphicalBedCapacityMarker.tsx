import { useTheme } from '@mui/material/styles';
import { Group, RegularPolygon, Text } from 'react-konva';

const MARKER_PX = 16;
const INSET_PX = 3;

interface Props {
  bedId: number;
  /** Bed size in canvas units. */
  width: number;
  height: number;
  scale: number;
}

/**
 * A screen-sized warning triangle in a bed's lower corner for a genuine firm over-allocation (#2313).
 * The bed target announces the same warning; the canvas glyph itself is decorative.
 */
export function GraphicalBedCapacityMarker({ bedId, width, height, scale }: Props) {
  const theme = useTheme();
  const size = Math.max(8, Math.min(MARKER_PX, width * scale - 2 * INSET_PX, height * scale - 2 * INSET_PX));
  const radius = size / 2;
  return (
    <Group x={width - (size + INSET_PX) / scale} y={height - (size + INSET_PX) / scale} scaleX={1 / scale} scaleY={1 / scale}
      listening={false} data-testid={`bed-capacity-warning-${bedId}`}>
      <RegularPolygon x={radius} y={radius + size * 0.08} sides={3} radius={radius * 1.15}
        fill={theme.palette.warning.main} stroke={theme.palette.background.paper} strokeWidth={1} />
      <Text width={size} height={size} y={size * 0.12} align="center" verticalAlign="middle" text="!"
        fontSize={size * 0.7} fontStyle="bold" fill={theme.palette.warning.contrastText} />
    </Group>
  );
}
