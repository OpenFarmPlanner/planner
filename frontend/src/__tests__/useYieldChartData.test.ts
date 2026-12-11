import { renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { useYieldChartData } from "../pages/useYieldChartData";
import { ALL_CROPS } from "../pages/yieldOverviewUtils";
import type { YieldCalendarWeek } from "../api/api";

const week = (isoWeek: string, weekStart: string): YieldCalendarWeek => ({
  iso_week: isoWeek,
  week_start: weekStart,
  week_end: weekStart,
  crops: [
    {
      crop_id: 1,
      crop_name: "Kohl",
      crop_display_name: "Kohl",
      crop_display_language_code: "de",
      color: "#16a34a",
      yield: 1,
    },
  ],
});

describe("useYieldChartData year boundary", () => {
  it("marks the week where the calendar year changes", () => {
    const data = [week("2025-W52", "2025-12-22"), week("2026-W02", "2026-01-05")];
    const { result } = renderHook(() =>
      useYieldChartData(data, ALL_CROPS, "week", "de"),
    );

    expect(result.current.yearBoundary).toEqual({
      columnId: "2026-W02",
      year1: 2025,
      year2: 2026,
    });
  });

  it("marks the month where the calendar year changes in month view", () => {
    const data = [week("2025-W52", "2025-12-22"), week("2026-W02", "2026-01-05")];
    const { result } = renderHook(() =>
      useYieldChartData(data, ALL_CROPS, "month", "de"),
    );

    expect(result.current.yearBoundary).toEqual({
      columnId: "2026-01",
      year1: 2025,
      year2: 2026,
    });
  });

  it("returns no boundary when all data is within one calendar year", () => {
    const data = [week("2026-W02", "2026-01-05"), week("2026-W05", "2026-01-26")];
    const { result } = renderHook(() =>
      useYieldChartData(data, ALL_CROPS, "week", "de"),
    );

    expect(result.current.yearBoundary).toBeNull();
  });
});

describe("useYieldChartData filtered harvest period", () => {
  it("puts a partial first week into the month the period starts in", () => {
    // The Monday of W05 is in January; with a period from February 1 the
    // week only holds February days.
    const data = [week("2026-W05", "2026-01-26"), week("2026-W06", "2026-02-02")];
    const unfiltered = renderHook(() => useYieldChartData(data, ALL_CROPS, "month", "de"));
    expect(unfiltered.result.current.chartData.map(column => column.id)).toEqual(["2026-01", "2026-02"]);

    const ranged = renderHook(() => useYieldChartData(data, ALL_CROPS, "month", "de", "2026-02-01"));
    expect(ranged.result.current.chartData.map(column => [column.id, column.totalYield])).toEqual([
      ["2026-02", 2],
    ]);
  });
});
