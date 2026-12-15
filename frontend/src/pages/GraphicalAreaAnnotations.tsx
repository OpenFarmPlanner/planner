import { alpha, useTheme } from '@mui/material/styles';
import { Group, Layer, Line, Rect, Text } from 'react-konva';
import { ANNOTATION_TEXT_INSET, type AreaAnnotation } from './graphicalAnnotationLayout';
import { AREA_ANNOTATION_FONTS } from './graphicalLabelFonts';
import type { ViewportState } from './graphicalViewport';

export function GraphicalAreaAnnotations({ labels, viewport }: { labels: readonly AreaAnnotation[]; viewport: ViewportState }) {
  const theme = useTheme();
  if (!labels.length) return null;
  return (
    <Layer listening={false} data-testid="growing-area-annotations">
      <Group x={-viewport.x / viewport.scale} y={-viewport.y / viewport.scale}
        scaleX={1 / viewport.scale} scaleY={1 / viewport.scale}>
        {labels.map(({ subject, text, rect, leader, placement }) => {
          const font = subject.font ?? AREA_ANNOTATION_FONTS[subject.kind];
          return (
            <Group key={subject.key}>
              {leader && <Line points={leader.flatMap(point => [point.x, point.y])}
                stroke={theme.palette.text.secondary} strokeWidth={1.5} lineCap="round"
                data-testid={`${subject.testId}-leader`} />}
              <Rect {...rect} cornerRadius={3} fill={alpha(theme.palette.background.paper, 0.92)} />
              <Text x={rect.x + ANNOTATION_TEXT_INSET.x} y={rect.y + ANNOTATION_TEXT_INSET.y}
                width={rect.width - 2 * ANNOTATION_TEXT_INSET.x} height={font.fontSize + 2}
                text={text} {...font} wrap="none" fill={theme.palette.text.primary}
                data-testid={subject.testId} data-area-annotation-placement={placement} />
            </Group>
          );
        })}
      </Group>
    </Layer>
  );
}
