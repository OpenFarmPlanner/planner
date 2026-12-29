import { CollisionService } from '../../../gantt-chart/src/services/CollisionService';
import { Task, ViewMode } from '../../../gantt-chart/src/types';

describe('CollisionService', () => {
  describe('detectOverlaps', () => {
    test('correctly detects non-overlapping tasks', () => {
      const tasks: Task[] = [
        {
          id: '1',
          name: 'Task 1',
          startDate: new Date(2023, 0, 1),
          endDate: new Date(2023, 0, 15),
        },
        {
          id: '2',
          name: 'Task 2',
          startDate: new Date(2023, 0, 16),
          endDate: new Date(2023, 0, 31),
        },
      ];

      const rows = CollisionService.detectOverlaps(tasks);

      expect(rows.length).toBe(1); // Should be arranged in 1 row
      expect(rows[0].length).toBe(2); // Contains both tasks
    });

    test('correctly detects overlapping tasks', () => {
      const tasks: Task[] = [
        {
          id: '1',
          name: 'Task 1',
          startDate: new Date(2023, 0, 1),
          endDate: new Date(2023, 0, 15),
        },
        {
          id: '2',
          name: 'Task 2',
          startDate: new Date(2023, 0, 10), // Overlaps with Task 1
          endDate: new Date(2023, 0, 31),
        },
      ];

      const rows = CollisionService.detectOverlaps(tasks);

      expect(rows.length).toBe(2); // Should be arranged in 2 rows
      expect(rows[0].length).toBe(1); // Each row contains 1 task
      expect(rows[1].length).toBe(1);
    });

    test('handles empty task array', () => {
      const rows = CollisionService.detectOverlaps([]);
      expect(rows.length).toBe(0);
    });

    test('filters tasks with invalid dates before packing rows', () => {
      const invalidTask: Task = {
        id: 'invalid',
        name: 'Invalid task',
        startDate: new Date('invalid'),
        endDate: new Date('invalid'),
      };

      expect(CollisionService.detectOverlaps([invalidTask])).toEqual([]);
    });
  });

  describe('plan-grouped lanes (#2597)', () => {
    const day = (month: number, date: number): Date => new Date(2026, month - 1, date);
    const segment = (planId: number, phase: string, start: Date, end: Date): Task => ({
      id: `plan-${planId}-${phase}`,
      name: `Plan ${planId} ${phase}`,
      startDate: start,
      endDate: end,
      linkGroupId: `plan-${planId}`,
    });
    const laneIds = (tasks: Task[]): string[][] => CollisionService.detectOverlaps(tasks, ViewMode.MONTH)
      .map((lane) => lane.map((task) => task.id).sort());

    test('keeps a harvest in its plan lane although an earlier lane is free by then', () => {
      const tasks = [
        segment(1, 'growth', day(4, 1), day(5, 1)),
        segment(1, 'harvest', day(5, 1), day(5, 15)),
        segment(2, 'growth', day(4, 20), day(6, 1)),
        segment(2, 'harvest', day(6, 1), day(6, 20)),
      ];

      expect(laneIds(tasks)).toEqual([
        ['plan-1-growth', 'plan-1-harvest'],
        ['plan-2-growth', 'plan-2-harvest'],
      ]);
    });

    const late = (planId: number, planned: Date, actual: Date, end: Date): Task => ({
      ...segment(planId, 'growth', actual, end),
      marker: { date: planned, label: 'planned' },
    });

    test('moves a plan starting inside another plan\'s ghost range to another lane', () => {
      const tasks = [
        late(1, day(4, 1), day(5, 1), day(6, 1)),
        segment(2, 'growth', day(4, 10), day(4, 25)),
      ];

      expect(laneIds(tasks)).toEqual([['plan-1-growth'], ['plan-2-growth']]);
    });

    test('keeps a ghost off the last day of another plan\'s bar', () => {
      const earlier = segment(1, 'harvest', day(3, 1), day(4, 1));

      expect(laneIds([earlier, late(2, day(4, 1), day(5, 1), day(6, 1))])).toHaveLength(2);
      expect(laneIds([earlier, late(2, day(4, 2), day(5, 1), day(6, 1))])).toHaveLength(1);
      // A bar that stops before its end date leaves that day free.
      expect(laneIds([{ ...earlier, endDateIsExclusive: true }, late(2, day(4, 1), day(5, 1), day(6, 1))]))
        .toHaveLength(1);
    });

    test('never lets two ghosts overlap', () => {
      const tasks = [
        late(1, day(4, 1), day(6, 1), day(7, 1)),
        late(2, day(5, 1), day(7, 10), day(8, 1)),
      ];

      expect(laneIds(tasks)).toHaveLength(2);
    });

    test('reserves no ghost range for an actual start before the planned one', () => {
      const tasks = [
        segment(1, 'growth', day(3, 1), day(3, 20)),
        late(2, day(4, 20), day(4, 1), day(5, 1)),
      ];

      expect(laneIds(tasks)).toEqual([['plan-1-growth', 'plan-2-growth']]);
    });

    test('packs tasks without a plan reference individually', () => {
      const unlinked = (id: string, start: Date, end: Date): Task => ({ id, name: id, startDate: start, endDate: end });

      expect(laneIds([
        unlinked('a', day(4, 1), day(5, 1)),
        unlinked('b', day(4, 15), day(5, 15)),
        unlinked('c', day(5, 2), day(5, 30)),
      ])).toEqual([['a', 'c'], ['b']]);
    });
  });

  describe('wouldCollide', () => {
    test('detects collision with existing tasks', () => {
      const task: Task = {
        id: '1',
        name: 'New Task',
        startDate: new Date(2023, 0, 10),
        endDate: new Date(2023, 0, 20),
      };

      const existingTasks: Task[] = [
        {
          id: '2',
          name: 'Existing Task',
          startDate: new Date(2023, 0, 15), // Overlaps with new task
          endDate: new Date(2023, 0, 25),
        },
      ];

      const wouldCollide = CollisionService.wouldCollide(task, existingTasks);

      expect(wouldCollide).toBe(true);
    });

    test('ignores self-collision', () => {
      const task: Task = {
        id: '1',
        name: 'Task',
        startDate: new Date(2023, 0, 10),
        endDate: new Date(2023, 0, 20),
      };

      const existingTasks: Task[] = [task]; // Same task

      const wouldCollide = CollisionService.wouldCollide(task, existingTasks);

      expect(wouldCollide).toBe(false);
    });

    test('ignores excluded task', () => {
      const task: Task = {
        id: '1',
        name: 'Task 1',
        startDate: new Date(2023, 0, 10),
        endDate: new Date(2023, 0, 20),
      };

      const existingTasks: Task[] = [
        {
          id: '2',
          name: 'Task 2',
          startDate: new Date(2023, 0, 15), // Overlaps with task 1
          endDate: new Date(2023, 0, 25),
        },
      ];

      // Fixed: Add ViewMode as the third parameter and "2" as the fourth parameter
      const wouldCollide = CollisionService.wouldCollide(task, existingTasks, ViewMode.MONTH, '2');

      expect(wouldCollide).toBe(false);
    });
  });

  describe('getPreviewArrangement', () => {
    test('calculates arrangement with updated task', () => {
      const originalTask: Task = {
        id: '1',
        name: 'Task 1',
        startDate: new Date(2023, 0, 1),
        endDate: new Date(2023, 0, 10),
      };

      const otherTask: Task = {
        id: '2',
        name: 'Task 2',
        startDate: new Date(2023, 0, 15),
        endDate: new Date(2023, 0, 25),
      };

      const allTasks: Task[] = [originalTask, otherTask];

      // Update task 1 to overlap with task 2
      const updatedTask: Task = {
        ...originalTask,
        startDate: new Date(2023, 0, 12),
        endDate: new Date(2023, 0, 22),
      };

      const arrangement = CollisionService.getPreviewArrangement(updatedTask, allTasks);

      expect(arrangement.length).toBe(2); // Tasks should be in 2 rows due to overlap
    });
  });
});
