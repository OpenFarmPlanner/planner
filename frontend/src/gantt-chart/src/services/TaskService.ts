import { type Task, ViewMode } from "../types";
import { isWithinInterval } from "date-fns";
import type { TimelineDateScale } from "../utils/timelineDatePosition";

const minWidthByViewMode = {
  [ViewMode.MINUTE]: 10,
  [ViewMode.HOUR]: 15,
  [ViewMode.DAY]: 20,
  [ViewMode.WEEK]: 20,
  [ViewMode.MONTH]: 20,
  [ViewMode.QUARTER]: 30,
  [ViewMode.YEAR]: 40,
};

export class TaskService {
  /**
   * Create an updated task with new dates
   */
  public static createUpdatedTask(
    task: Task,
    newStartDate: Date,
    newEndDate: Date,
  ): Task {
    return {
      ...task,
      startDate: new Date(newStartDate),
      endDate: new Date(newEndDate),
    };
  }

  /**
   * A task's bar on the date columns: from the start of its first day to the end
   * of its last one, but no narrower than the minimum width.
   */
  public static calculateTaskPixelPosition(
    task: Task,
    dateScale: TimelineDateScale,
    viewMode: ViewMode = ViewMode.MONTH,
    minimumWidth: number = minWidthByViewMode[viewMode],
  ): { leftPx: number; widthPx: number } {
    const leftPx = dateScale.positionDate(task.startDate);
    const endPx = dateScale.positionDate(task.endDate, !task.endDateIsExclusive);
    const widthPx = Math.min(dateScale.width - leftPx, Math.max(minimumWidth, endPx - leftPx));
    return { leftPx, widthPx };
  }

  /**
   * Check if two date ranges overlap
   */
  public static datesOverlap(
    startA: Date,
    endA: Date,
    startB: Date,
    endB: Date,
  ): boolean {
    return (
      isWithinInterval(startA, { start: startB, end: endB }) ||
      isWithinInterval(endA, { start: startB, end: endB }) ||
      isWithinInterval(startB, { start: startA, end: endA }) ||
      isWithinInterval(endB, { start: startA, end: endA })
    );
  }
}
