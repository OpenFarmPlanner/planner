import { TaskService } from '../../../gantt-chart/src/services/TaskService';
import { Task, ViewMode } from '../../../gantt-chart/src/types';
import { createTimelineDateScale } from '../../../gantt-chart/src/utils/timelineDatePosition';

describe('TaskService', () => {
  describe('createUpdatedTask', () => {
    test('creates task with updated dates', () => {
      const task: Task = {
        id: '1',
        name: 'Test Task',
        startDate: new Date(2023, 0, 1),
        endDate: new Date(2023, 0, 15),
        percent: 50,
      };

      const newStartDate = new Date(2023, 0, 10);
      const newEndDate = new Date(2023, 0, 25);

      const updatedTask = TaskService.createUpdatedTask(task, newStartDate, newEndDate);

      expect(updatedTask.id).toBe('1');
      expect(updatedTask.name).toBe('Test Task');
      expect(updatedTask.startDate.getTime()).toBe(newStartDate.getTime());
      expect(updatedTask.endDate.getTime()).toBe(newEndDate.getTime());
      expect(updatedTask.percent).toBe(50); // Other properties preserved
    });
  });

  describe('calculateTaskPixelPosition', () => {
    const utc = (month: number, day: number) => new Date(Date.UTC(2023, month - 1, day));
    // January and February, 150 px each.
    const scale = createTimelineDateScale([new Date(2023, 0, 1), new Date(2023, 1, 1)], ViewMode.MONTH, 150, 5)!;

    test('spans the bar from the start of its first day to the end of its last', () => {
      const task: Task = { id: '1', name: 'Test Task', startDate: utc(1, 15), endDate: utc(1, 31) };

      const { leftPx, widthPx } = TaskService.calculateTaskPixelPosition(task, scale);

      expect(leftPx).toBeCloseTo((14 / 31) * 150);
      expect(leftPx + widthPx).toBeCloseTo(150);
    });

    test('stops before the end date when that date is exclusive', () => {
      const task: Task = {
        id: '1', name: 'Test Task', startDate: utc(1, 1), endDate: utc(2, 15), endDateIsExclusive: true,
      };

      expect(TaskService.calculateTaskPixelPosition(task, scale).widthPx).toBeCloseTo(150 + (14 / 28) * 150);
    });

    test('constrains the bar to the columns', () => {
      const task: Task = {
        id: '1', name: 'Test Task', startDate: new Date(Date.UTC(2022, 11, 15)), endDate: utc(3, 15),
      };

      expect(TaskService.calculateTaskPixelPosition(task, scale)).toEqual({ leftPx: 0, widthPx: 300 });
    });

    test.each([
      [ViewMode.DAY, Array.from({ length: 40 }, (_, i) => new Date(2028, 1, 20 + i)), 50],
      [ViewMode.WEEK, Array.from({ length: 8 }, (_, i) => new Date(2028, 1, 20 + 7 * i)), 80],
      [ViewMode.MONTH, [new Date(2028, 1, 1), new Date(2028, 2, 1), new Date(2028, 3, 1)], 150],
      [ViewMode.QUARTER, [new Date(2028, 0, 1), new Date(2028, 3, 1)], 180],
      [ViewMode.YEAR, [new Date(2028, 0, 1)], 200],
    ])('reads every day back from its pixel in the %s view', (mode, columns, unitWidth) => {
      const dates = createTimelineDateScale(columns, mode, unitWidth, 5)!;

      // Across the leap day of 2028 and the change to summer time.
      for (let day = 20; day <= 58; day += 1) {
        const date = new Date(Date.UTC(2028, 1, day));
        expect(dates.dateAt(dates.positionDate(date))).toEqual(date);
      }
    });
  });
});
