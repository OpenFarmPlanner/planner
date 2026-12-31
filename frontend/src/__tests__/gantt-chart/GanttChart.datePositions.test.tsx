import type React from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GanttChart, ViewMode, type Task, type TaskGroup } from "../../gantt-chart/src";

const utc = (year: number, month: number, day: number) => new Date(Date.UTC(year, month - 1, day));

// The plan of #3349: planned for 1 April, sown on 10 May, harvested 9 to 29 June.
const growth: Task = {
  id: "plan-1-growth",
  name: "Salat",
  startDate: utc(2027, 5, 10),
  endDate: utc(2027, 6, 9),
  endDateIsExclusive: true,
  linkGroupId: "plan-1",
};
const harvest: Task = {
  id: "plan-1-harvest",
  name: "Ernte Salat",
  startDate: utc(2027, 6, 9),
  endDate: utc(2027, 6, 29),
  linkGroupId: "plan-1",
};

const renderChart = (
  viewMode: ViewMode,
  props: Partial<React.ComponentProps<typeof GanttChart>> = {},
  tasks: Task[] = [growth, harvest],
) => {
  const group: TaskGroup = { id: "bed-1", name: "Beet 1", tasks };
  return render(
    <GanttChart
      tasks={[group]}
      // Both ends of the range lie inside a month.
      startDate={utc(2027, 5, 10)}
      endDate={utc(2027, 6, 29)}
      viewMode={viewMode}
      focusMode={false}
      {...props}
    />,
  );
};

const bar = (task: Task) => screen.getByTestId(`task-${task.id}`);
const left = (element: HTMLElement) => parseFloat(element.style.left);
const right = (element: HTMLElement) => left(element) + parseFloat(element.style.width);

/** Presses on a bar, moves the pointer by `deltaX` pixels and releases it. */
const drag = (task: Task, deltaX: number) => {
  fireEvent.mouseDown(bar(task), { clientX: 500, clientY: 0 });
  if (deltaX !== 0) {
    fireEvent.mouseMove(screen.getByTestId("task-row-bed-1"), { clientX: 500 + deltaX, clientY: 0 });
  }
  act(() => {
    fireEvent.mouseUp(document);
  });
};

// jsdom keeps four decimals of a CSS length, so sums compare to two.
afterEach(() => {
  vi.useRealTimers();
});

describe("GanttChart date positions (#3349)", () => {
  // Pixel of the harvest's first day and of the end of its last one, counted
  // from the start of the first column of each view.
  it.each([
    // Days from 10 May, 50 px each.
    [ViewMode.DAY, 30 * 50, 51 * 50],
    // Weeks from 10 May, 80 px each.
    [ViewMode.WEEK, (30 / 7) * 80, (51 / 7) * 80],
    // May and June, 150 px each.
    [ViewMode.MONTH, 150 + (8 / 30) * 150, 150 + (29 / 30) * 150],
    // The second quarter from 1 April, 180 px for its 91 days.
    [ViewMode.QUARTER, (69 / 91) * 180, (90 / 91) * 180],
    // 2027, 200 px for its 365 days. The bar is wider than its dates: the
    // view's minimum width.
    [ViewMode.YEAR, (159 / 365) * 200, (159 / 365) * 200 + 40],
  ])("places the bars under their dates in the %s view", (viewMode, harvestLeft, harvestRight) => {
    renderChart(viewMode);

    expect(left(bar(harvest))).toBeCloseTo(harvestLeft, 2);
    expect(right(bar(harvest))).toBeCloseTo(harvestRight, 2);
  });

  it("starts the sowing of 10 May a third into the May column", () => {
    renderChart(ViewMode.MONTH);

    expect(left(bar(growth))).toBeCloseTo((9 / 31) * 150, 2);
    // Growth ends where the harvest starts.
    expect(right(bar(growth))).toBeCloseTo(left(bar(harvest)), 2);
  });

  it("draws the planned-start marker and outline at the planned date", () => {
    const late: Task = { ...growth, marker: { date: utc(2027, 4, 1), label: "Geplanter Beginn" } };
    renderChart(ViewMode.MONTH, { startDate: utc(2027, 4, 1) }, [late, harvest]);

    const marker = screen.getByRole("img", { name: "Geplanter Beginn" });
    expect(left(marker)).toBe(0);
    const ghost = screen.getByTestId("task-ghost-plan-1-growth");
    expect(left(ghost)).toBe(0);
    expect(right(ghost)).toBeCloseTo(150 + (9 / 31) * 150, 2);
    expect(left(bar(late))).toBeCloseTo(right(ghost), 2);
  });

  it.each([
    [ViewMode.DAY], [ViewMode.WEEK], [ViewMode.MONTH], [ViewMode.QUARTER], [ViewMode.YEAR],
  ])("changes nothing when a bar is pressed or dragged by zero days in the %s view", (viewMode) => {
    const onTaskUpdate = vi.fn();
    renderChart(viewMode, { onTaskUpdate });
    const before = left(bar(growth));

    drag(growth, 0);
    drag(growth, 0.1);
    drag(harvest, 0);

    expect(onTaskUpdate).not.toHaveBeenCalled();
    expect(left(bar(growth))).toBeCloseTo(before, 2);
  });

  it.each([
    // [view, pixels per day in May, days moved]
    [ViewMode.DAY, 50, 3],
    [ViewMode.WEEK, 80 / 7, 4],
    [ViewMode.MONTH, 150 / 31, 7],
    // Earlier than the first date of the range, but still inside its columns.
    [ViewMode.MONTH, 150 / 31, -6],
    [ViewMode.QUARTER, 180 / 91, 12],
    [ViewMode.YEAR, 200 / 365, -40],
  ])("moves a bar to the date it is dropped under in the %s view", (viewMode, pxPerDay, days) => {
    const onTaskUpdate = vi.fn();
    renderChart(viewMode, { onTaskUpdate });

    drag(growth, days * pxPerDay);

    const [, dropped] = onTaskUpdate.mock.calls[0] as [string, Task];
    expect(dropped.startDate).toEqual(utc(2027, 5, 10 + days));
    expect(dropped.endDate).toEqual(utc(2027, 6, 9 + days));
  });

  it("keeps the dropped day across month ends, a leap day and the change to summer time", () => {
    const onTaskUpdate = vi.fn();
    const spring: Task = { id: "plan-2-growth", name: "Spinat", startDate: utc(2028, 2, 20), endDate: utc(2028, 3, 5) };
    renderChart(ViewMode.MONTH, {
      startDate: utc(2028, 2, 20), endDate: utc(2028, 4, 20), onTaskUpdate,
    }, [spring]);

    // February 2028 has 29 days: 19/29 of its column is 20 February.
    expect(left(bar(spring))).toBeCloseTo((19 / 29) * 150, 2);
    // From there to 29 March: the rest of February, then 28 days of March.
    drag(spring, (10 / 29) * 150 + (28 / 31) * 150);

    const [, dropped] = onTaskUpdate.mock.calls[0] as [string, Task];
    expect(dropped.startDate).toEqual(utc(2028, 3, 29));
  });

  it.each([
    // The week columns start on Thursday, 1 April.
    [ViewMode.WEEK, (43 / 7) * 80],
    // The same days, in the middle of their day column.
    [ViewMode.DAY, 43 * 50 + 25],
    [ViewMode.MONTH, 150 + (13 / 31) * 150],
    [ViewMode.QUARTER, (43 / 91) * 180],
    [ViewMode.YEAR, (133 / 365) * 200],
  ])("stands the today marker under its date in the %s view", (viewMode, position) => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2027, 4, 14, 12));
    renderChart(viewMode, { startDate: utc(2027, 4, 1), currentDate: new Date() });

    expect(left(screen.getByTestId("today-marker"))).toBeCloseTo(position, 2);
  });

  it("shows the today marker on the last day of a week column", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2027, 4, 16, 12));
    renderChart(ViewMode.WEEK, { currentDate: new Date() });

    expect(left(screen.getByTestId("today-marker"))).toBeCloseTo((6 / 7) * 80, 2);
  });
});

describe("GanttChart week labels (#3496)", () => {
  /** The labels of the week columns, which start on `start` and every seventh day after it. */
  const weekLabels = (start: Date, end: Date) => {
    const { container } = renderChart(ViewMode.WEEK, { startDate: start, endDate: end }, []);
    return Array.from(
      container.querySelectorAll('[data-rmg-component="timeline-unit"]'),
      (column) => column.textContent,
    );
  };

  it("shows the ISO week of the first day of each column", () => {
    expect(weekLabels(utc(2027, 4, 1), utc(2027, 6, 9)))
      .toEqual(["W13", "W14", "W15", "W16", "W17", "W18", "W19", "W20", "W21", "W22"]);
  });

  it.each([
    ["a Sunday in 2026", utc(2026, 3, 29), ["W13", "W14"]],
    ["New Year 2027", utc(2027, 1, 1), ["W53", "W1"]],
    ["the first Sunday of 2027", utc(2027, 1, 3), ["W53", "W1"]],
    ["the first Monday of 2027", utc(2027, 1, 4), ["W1", "W2"]],
    ["New Year 2028", utc(2028, 1, 1), ["W52", "W1"]],
    ["a Sunday in 2028", utc(2028, 5, 28), ["W21", "W22"]],
  ])("follows ISO from %s", (_label, start, expected) => {
    const end = new Date(start.getTime() + 8 * 86_400_000);
    expect(weekLabels(start, end)).toEqual(expected);
  });
});
