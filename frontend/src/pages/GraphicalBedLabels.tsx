import { Fragment, useMemo } from 'react';
import { useTheme } from '@mui/material/styles';
import { Circle, Text } from 'react-konva';
import type { Task } from '../api/types';
import { bedTaskUrgencyLabel, type BedTaskUrgency } from '../components/tasks/bedTaskUrgency';
import { taskDisplayTitle } from '../components/tasks/taskTitles';
import { useMeasurements } from '../hooks/useMeasurements';
import { useTranslation } from '../i18n';
import { formatCalendarDate } from '../utils/dateFormat';
import type { BedViewModel } from './graphicalFieldsGeometry';
import type { Rect } from './graphicalLayoutUtils';
import {
  BED_DETAIL_ROW_HEIGHT, BED_DETAIL_ROW_TOP, BED_TASK_BADGE_HEIGHT, BED_TASK_BADGE_TOP,
  bedCropRowEntries, getBedLabelGeometry,
} from './graphicalBedLabelLayout';
import { bedTaskColors } from './graphicalBedTaskStyle';
import { bedCropDisplayName, includesTasks, type BedCultivationEntry, type GraphicalRenderMode } from './graphicalCultivation';
import { createCanvasTextMeasurer, TASK_MARKER_FONT } from './graphicalLabelFonts';
import { bedAreaText } from './graphicalMeasurementTexts';

interface Props {
  bed: BedViewModel;
  scale: number;
  mode: GraphicalRenderMode;
  detailedArea: boolean;
  crops: readonly BedCultivationEntry[];
  tasks: readonly Task[];
  urgency?: BedTaskUrgency | null;
  /** Task-count markers of individual plantings in screen pixels from the bed's top left corner (#2665). */
  obstacles?: readonly Rect[];
}

export function GraphicalBedLabels({ bed, scale, mode, detailedArea, crops, tasks, urgency, obstacles }: Props) {
  const { t } = useTranslation(['fields', 'dashboard', 'common', 'ganttChart']);
  const measurements = useMeasurements();
  const theme = useTheme();
  const measureTaskBadge = useMemo(() => createCanvasTextMeasurer(TASK_MARKER_FONT), []);
  const width = bed.width * scale;
  const origin = { x: 0, y: 0 };
  const cropList = bedCropRowEntries(crops, mode);
  const { badgeText, badgeWidth, badgeDot, name: label, cropRow, taskRows, moreTasksRow } = getBedLabelGeometry(bed, scale, {
    cropCount: cropList.length, taskCount: tasks.length, urgency, tasksShown: includesTasks(mode),
  }, measureTaskBadge, obstacles);
  const showTasks = includesTasks(mode) && tasks.length > 0 && urgency && urgency !== 'completed';
  const colors = showTasks ? bedTaskColors(theme, urgency) : null;
  const names = cropList.slice(0, 2).map(({ plan }) => bedCropDisplayName(plan, t, width >= 160));
  const rows: { kind: string; text: string; due?: string }[] = [];
  if (cropRow) rows.push({
    kind: 'crop',
    text: `${names.join(', ')}${cropList.length > 2 ? ` +${cropList.length - 2}` : ''}`,
  });
  for (const task of tasks.slice(0, taskRows)) {
    rows.push({ kind: 'task', text: taskDisplayTitle(task, t),
      due: task.due_date ? formatCalendarDate(task.due_date) : t('dashboard:board.noDate') });
  }
  if (moreTasksRow) rows.push({
    kind: 'more-tasks', text: t('graphical.objects.moreTasks', { count: tasks.length - taskRows }),
  });
  const hasRows = rows.length > 0;
  const radius = Math.min(3 / scale, bed.width / 5, bed.height / 5);

  return (
    <>
      {badgeWidth > 0 && badgeText && (
        <Text x={origin.x + bed.width - badgeWidth / scale} y={origin.y + BED_TASK_BADGE_TOP / scale}
          width={badgeWidth - 2} height={BED_TASK_BADGE_HEIGHT} align="right" verticalAlign="middle" text={badgeText}
          {...TASK_MARKER_FONT} fill={colors?.glyph}
          listening={false} scaleX={1 / scale} scaleY={1 / scale}
          aria-label={urgency ? `${bedTaskUrgencyLabel(urgency, t)} · ${t('graphical.taskLayer.outstanding', { count: tasks.length })}` : undefined}
          data-testid={`bed-task-icon-${bed.id}`} />
      )}
      {showTasks && badgeDot && (
        <Circle x={origin.x + bed.width - radius * 1.4} y={origin.y + radius * 1.4}
          radius={radius} fill={colors?.glyph} listening={false} data-testid={`bed-task-dot-${bed.id}`} />
      )}
      {label && (
        <Text x={origin.x + label.x} y={origin.y + label.top / scale}
          text={detailedArea && !hasRows && !names.length && !showTasks && !label.compact
            ? `${bed.name} (${bedAreaText(bed.area, measurements)})` : bed.name}
          fontSize={label.fontSize} width={label.width} height={label.height} rotation={label.rotation}
          lineHeight={1} wrap="none" ellipsis listening={false} scaleX={1 / scale} scaleY={1 / scale}
          data-testid={`bed-label-${bed.id}`} />
      )}
      {label && rows.map(({ kind, text, due }, index) => {
        const dueWidth = due ? Math.min(due.length * 7, width * 0.45) : 0;
        const y = origin.y + (BED_DETAIL_ROW_TOP + index * BED_DETAIL_ROW_HEIGHT) / scale;
        return (
          <Fragment key={index}>
            <Text x={origin.x + 4 / scale} y={y}
              text={text} fontSize={11} width={width - (due ? 12 : 8) - dueWidth} height={12}
              lineHeight={1} wrap="none" ellipsis listening={false} scaleX={1 / scale} scaleY={1 / scale}
              data-testid={`bed-${kind}-label-${bed.id}-${index}`} />
            {due && <Text x={origin.x + (width - 4 - dueWidth) / scale} y={y}
              text={due} fontSize={11} width={dueWidth} height={12} align="right"
              lineHeight={1} wrap="none" ellipsis listening={false} scaleX={1 / scale} scaleY={1 / scale}
              data-testid={`bed-task-due-${bed.id}-${index}`} />}
          </Fragment>
        );
      })}
    </>
  );
}
