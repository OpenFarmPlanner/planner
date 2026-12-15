import { alpha, useTheme } from '@mui/material/styles';
import { Group, Layer, Line, Rect, Text } from 'react-konva';
import {
  ANNOTATION_BADGE_GAP,
  ANNOTATION_BADGE_PADDING_X,
  ANNOTATION_TEXT_INSET,
  type AreaAnnotation,
} from './graphicalAnnotationLayout';
import { graphicalPlaceholderParcelStyle } from './graphicalDisplayStyle';
import { AREA_ANNOTATION_FONTS } from './graphicalLabelFonts';
import type { ViewportState } from './graphicalViewport';

export function GraphicalAreaAnnotations({ labels, viewport }: { labels: readonly AreaAnnotation[]; viewport: ViewportState }) {
  const theme = useTheme();
  const placeholderStyle = graphicalPlaceholderParcelStyle(theme);
  if (!labels.length) return null;
  return (
    <Layer listening={false} data-testid="growing-area-annotations">
      <Group x={-viewport.x / viewport.scale} y={-viewport.y / viewport.scale}
        scaleX={1 / viewport.scale} scaleY={1 / viewport.scale}>
        {labels.map(({ subject, text, rect, leader, placement }) => {
          const font = subject.font ?? AREA_ANNOTATION_FONTS[subject.kind];
          const badge = subject.badge;
          const badgeBoxWidth = badge ? Math.ceil(badge.width) + 2 * ANNOTATION_BADGE_PADDING_X : 0;
          const badgeBoxHeight = Math.max(16, rect.height - 4);
          const textWidth = badge
            ? Math.max(0, rect.width - 2 * ANNOTATION_TEXT_INSET.x - ANNOTATION_BADGE_GAP - badgeBoxWidth)
            : rect.width - 2 * ANNOTATION_TEXT_INSET.x;
          const badgeX = rect.x + rect.width - ANNOTATION_TEXT_INSET.x - badgeBoxWidth;
          const badgeY = rect.y + (rect.height - badgeBoxHeight) / 2;
          return (
            <Group key={subject.key}>
              {leader && <Line points={leader.flatMap(point => [point.x, point.y])}
                stroke={theme.palette.text.secondary} strokeWidth={1.5} lineCap="round"
                data-testid={`${subject.testId}-leader`} />}
              <Rect {...rect} cornerRadius={3} fill={alpha(theme.palette.background.paper, 0.94)} />
              <Text x={rect.x + ANNOTATION_TEXT_INSET.x} y={rect.y + ANNOTATION_TEXT_INSET.y}
                width={textWidth} height={font.fontSize + 2}
                text={text} {...font} wrap="none" fill={theme.palette.text.primary}
                data-testid={subject.testId} data-area-annotation-placement={placement} />
              {badge && (
                <Group x={badgeX} y={badgeY}>
                  <Rect width={badgeBoxWidth} height={badgeBoxHeight} cornerRadius={badgeBoxHeight / 2}
                    fill={placeholderStyle.chipFill} stroke={placeholderStyle.chipBorder} strokeWidth={1} />
                  <Text x={0} y={0} width={badgeBoxWidth} height={badgeBoxHeight}
                    text={badge.text} fontSize={11} fontStyle="bold" align="center" verticalAlign="middle"
                    wrap="none" fill={placeholderStyle.chipText} data-testid={badge.testId} />
                </Group>
              )}
            </Group>
          );
        })}
      </Group>
    </Layer>
  );
}
