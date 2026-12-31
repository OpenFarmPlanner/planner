import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { TaskRow } from "../../gantt-chart/src/components/task";
import { ViewMode, type Task } from "../../gantt-chart/src";
import { createTimelineDateScale } from "../../gantt-chart/src/utils/timelineDatePosition";

const DAY_WIDTH = 10;
const may = (day: number) => new Date(Date.UTC(2026, 4, day));
const dateScale = createTimelineDateScale(
  Array.from({ length: 31 }, (_, index) => new Date(2026, 4, index + 1)), ViewMode.DAY, DAY_WIDTH, 5,
);

const task = (planned: number, actual: number): Task => ({
  id: "plan-1-growth",
  name: "Salat",
  startDate: may(actual),
  endDate: may(25),
  linkGroupId: "plan-1",
  positionLocked: true,
  color: "rgb(10, 120, 30)",
  marker: { date: may(planned), label: "Geplanter Beginn" },
});

const renderRow = (bar: Task, onTaskClick = vi.fn(), onTaskContextMenu = vi.fn()) => {
  render(
    <TaskRow
      taskGroup={{ id: "bed-1", name: "Beet 1", tasks: [bar] }}
      dateScale={dateScale}
      totalMonths={31}
      monthWidth={DAY_WIDTH}
      viewMode={ViewMode.DAY}
      onTaskClick={onTaskClick}
      onTaskContextMenu={onTaskContextMenu}
      renderTooltip={({ task: shown }) => <span>Tooltip {shown.name}</span>}
    />,
  );
  return screen.getByTestId(`task-${bar.id}`);
};

describe("TaskRow planned-start ghost (#2597)", () => {
  it("spans from the planned to the later actual start in the bar's colour", () => {
    const bar = renderRow(task(3, 10));
    const ghost = screen.getByTestId("task-ghost-plan-1-growth");
    const marker = screen.getByRole("img", { name: "Geplanter Beginn" });

    expect(ghost.style.left).toBe(marker.style.left);
    expect(parseFloat(ghost.style.left) + parseFloat(ghost.style.width)).toBe(parseFloat(bar.style.left));
    expect(ghost.style.borderColor).toBe("rgb(10, 120, 30)");
    expect(marker).not.toHaveAttribute("title");
  });

  it("draws only the marker for an earlier actual start", () => {
    renderRow(task(12, 5));

    expect(screen.queryByTestId("task-ghost-plan-1-growth")).not.toBeInTheDocument();
    expect(screen.getByRole("img", { name: "Geplanter Beginn" })).toBeInTheDocument();
  });

  it.each([
    ["ghost", () => screen.getByTestId("task-ghost-plan-1-growth")],
    ["marker", () => screen.getByRole("img", { name: "Geplanter Beginn" })],
  ])("treats the %s like the bar", (_name, target) => {
    const onTaskClick = vi.fn();
    const onTaskContextMenu = vi.fn();
    const bar = renderRow(task(3, 10), onTaskClick, onTaskContextMenu);
    expect(bar).not.toHaveAttribute("data-hovered");

    fireEvent.mouseEnter(target());
    expect(bar).toHaveAttribute("data-hovered", "true");
    expect(screen.getByRole("tooltip")).toHaveTextContent("Tooltip Salat");

    fireEvent.click(target());
    expect(onTaskClick).toHaveBeenCalledTimes(1);
    fireEvent.contextMenu(target());
    expect(onTaskContextMenu).toHaveBeenCalledTimes(1);

    fireEvent.mouseLeave(target());
    expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();
  });
});
