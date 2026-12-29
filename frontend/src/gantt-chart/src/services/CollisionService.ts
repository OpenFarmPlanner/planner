import { type Task, ViewMode } from "../types";
import { packIntoNonOverlappingRows } from "../utils/rowPacking";
import { getTaskGhost, hasValidTaskDates, type DateRange } from "../utils/taskUtils";

const MILLISECONDS_PER_MINUTE = 60_000;
const MINUTES_PER_HOUR = 60;
const HOURS_PER_DAY = 24;
const MILLISECONDS_PER_DAY = HOURS_PER_DAY * MINUTES_PER_HOUR * MILLISECONDS_PER_MINUTE;

/** The tasks sharing one `linkGroupId` (or a single unlinked task), placed as a whole. */
interface LaneUnit {
  tasks: Task[];
  /** A stand-in task covering every bar, ghost and marker of the unit. */
  span: Task;
  ghosts: DateRange[];
}

function toLaneUnit(tasks: Task[]): LaneUnit {
  const dates = tasks.flatMap((task) => [
    task.startDate,
    task.endDate,
    ...(task.marker ? [task.marker.date] : []),
  ]).map((date) => date.getTime());
  return {
    tasks,
    span: { ...tasks[0], startDate: new Date(Math.min(...dates)), endDate: new Date(Math.max(...dates)) },
    ghosts: tasks.flatMap((task) => getTaskGhost(task) ?? []),
  };
}

function toLaneUnits(tasks: Task[]): LaneUnit[] {
  const groups = new Map<string | Task, Task[]>();
  for (const task of tasks) {
    if (!hasValidTaskDates(task)) continue;
    const key = task.linkGroupId ?? task;
    const group = groups.get(key);
    if (group) {
      group.push(task);
    } else {
      groups.set(key, [task]);
    }
  }
  return [...groups.values()]
    .map(toLaneUnit)
    .sort((a, b) => a.span.startDate.getTime() - b.span.startDate.getTime());
}

/**
 * A ghost is never drawn over another unit, not even on a shared boundary day
 * that the buffered bar comparison lets through.
 */
function ghostCovers(unit: LaneUnit, other: LaneUnit): boolean {
  if (!unit.ghosts.length) return false;
  const occupied: DateRange[] = [
    ...other.ghosts,
    // An end date is drawn including its day unless the task says otherwise.
    ...other.tasks.map((task) => ({
      startDate: task.startDate,
      endDate: task.endDateIsExclusive
        ? task.endDate
        : new Date(task.endDate.getTime() + MILLISECONDS_PER_DAY),
    })),
  ];
  return unit.ghosts.some((ghost) => occupied.some(
    (range) => ghost.startDate < range.endDate && range.startDate < ghost.endDate,
  ));
}

/**
 * Service for detecting and resolving task collisions/overlaps
 * Used for arranging tasks in rows to prevent visual overlapping
 */
export class CollisionService {
  /**
   * Organizes tasks into rows that do not visually overlap. Tasks sharing a
   * `linkGroupId` always land in the same row, with their ghosts and markers.
   */
  public static detectOverlaps(
    tasks: Task[],
    viewMode: ViewMode = ViewMode.MONTH,
  ): Task[][] {
    if (!Array.isArray(tasks) || tasks.length === 0) {
      return [];
    }

    return packIntoNonOverlappingRows(
      toLaneUnits(tasks),
      () => true,
      (unit, existing) =>
        this.tasksVisuallyOverlap(unit.span, existing.span, viewMode)
        || ghostCovers(unit, existing)
        || ghostCovers(existing, unit),
    ).map((row) => row.flatMap((unit) => unit.tasks));
  }

  /**
   * Check if tasks visually overlap
   * Uses a more precise algorithm that matches visual representation based on view mode
   */
  public static tasksVisuallyOverlap(
    taskA: Task,
    taskB: Task,
    viewMode: ViewMode = ViewMode.MONTH,
  ): boolean {
    if (
      !taskA.startDate ||
      !taskA.endDate ||
      !taskB.startDate ||
      !taskB.endDate
    ) {
      return false;
    }

    // Get timestamps for comparison
    const startA = taskA.startDate.getTime();
    const endA = taskA.endDate.getTime();
    const startB = taskB.startDate.getTime();
    const endB = taskB.endDate.getTime();

    // Apply a small buffer based on view mode to prevent over-eager collision detection
    const timeBuffer = this.getCollisionBufferByViewMode(viewMode);

    // Check if tasks overlap with appropriate buffer
    return (
      // Check if A overlaps with B (with buffer)
      (startA + timeBuffer < endB - timeBuffer &&
        endA - timeBuffer > startB + timeBuffer) ||
      // Check for very short tasks that might visually overlap due to minimum width
      Math.abs(startA - startB) < timeBuffer * 2 ||
      Math.abs(endA - endB) < timeBuffer * 2
    );
  }

  /**
   * Get appropriate collision buffer based on view mode
   * Smaller buffer for minute/hour view, larger for year view
   */
  private static getCollisionBufferByViewMode(viewMode: ViewMode): number {
    // Define buffers in milliseconds
    const hour = MINUTES_PER_HOUR * MILLISECONDS_PER_MINUTE;
    const day = HOURS_PER_DAY * hour;

    switch (viewMode) {
      case ViewMode.MINUTE:
        return MILLISECONDS_PER_MINUTE / 2; // 30 seconds buffer for minute view
      case ViewMode.HOUR:
        return MILLISECONDS_PER_MINUTE * 15; // 15 minutes buffer for hour view
      case ViewMode.DAY:
        return hour; // 1 hour buffer for day view
      case ViewMode.WEEK:
        return 4 * hour; // 4 hour buffer for week view
      case ViewMode.MONTH:
        return 12 * hour; // 12 hour buffer for month view
      case ViewMode.QUARTER:
        return day; // 1 day buffer for quarter view
      case ViewMode.YEAR:
        return 2 * day; // 2 day buffer for year view
      default:
        return 12 * hour; // Default
    }
  }

  /**
   * Check if a task would collide with any other tasks in the list
   */
  public static wouldCollide(
    task: Task,
    allTasks: Task[],
    viewMode: ViewMode = ViewMode.MONTH,
    excludeTaskId?: string,
  ): boolean {
    return allTasks.some((existingTask) => {
      // Skip self-comparison or excluded task
      if (existingTask.id === task.id || existingTask.id === excludeTaskId) {
        return false;
      }

      // Check visual overlap
      return this.tasksVisuallyOverlap(task, existingTask, viewMode);
    });
  }

  /**
   * Calculates a preview of how tasks would be arranged with an updated task
   */
  public static getPreviewArrangement(
    updatedTask: Task | Task[],
    allTasks: Task[],
    viewMode: ViewMode = ViewMode.MONTH,
  ): Task[][] {
    const updatesById = new Map(
      (Array.isArray(updatedTask) ? updatedTask : [updatedTask]).map((task) => [
        task.id,
        task,
      ]),
    );
    const updatedTasks = allTasks.map((task) => updatesById.get(task.id) ?? task);

    return this.detectOverlaps(updatedTasks, viewMode);
  }
}
