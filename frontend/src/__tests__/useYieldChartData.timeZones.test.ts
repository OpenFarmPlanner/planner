// The zone has to be switched at runtime, which only takes effect in a forked
// process (not in the worker threads used for local runs), so this file runs its
// cases in a child Vitest run with the forks pool.
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useYieldChartData } from "../pages/useYieldChartData";
import { ALL_CROPS, type ChartPeriod } from "../pages/yieldOverviewUtils";
import type { YieldCalendarWeek } from "../api/api";

const CHILD_FLAG = "YIELD_TIME_ZONE_CHILD";
const isChild = process.env[CHILD_FLAG] === "1";

const week = (isoWeek: string, weekStart: string): YieldCalendarWeek => ({
  iso_week: isoWeek,
  week_start: weekStart,
  week_end: weekStart,
  crops: [{ crop_id: 1, crop_name: "Kohl", color: "#16a34a", yield: 1 }],
});

const shape = (data: YieldCalendarWeek[], period: ChartPeriod = "week") =>
  renderHook(() => useYieldChartData(data, ALL_CROPS, period, "en-US")).result.current;

// Offsets in minutes on 2026-01-01, proving that the zone is in effect.
const ZONES: [string, number][] = [
  ["Europe/Vienna", -60],
  ["America/New_York", 300],
];

// [clock change, first Monday, last Monday, number of weeks]
const RANGES: [string, string, string, number][] = [
  ["March", "2026-03-02", "2026-04-06", 6],
  ["October", "2026-10-19", "2026-11-09", 4],
  ["both", "2026-03-02", "2026-11-09", 37],
];

// Per zone: one case per range, plus the label and the year boundary case.
const EXPECTED_CHILD_CASES = ZONES.length * (RANGES.length + 2);

describe.runIf(!isChild)("useYieldChartData time zones", () => {
  it("passes in Europe/Vienna and America/New_York", async () => {
    const directory = await mkdtemp(join(tmpdir(), "yield-time-zones-"));
    const reportFile = join(directory, "report.json");
    try {
      // Rejects on a non-zero exit code.
      await promisify(execFile)(
        process.execPath,
        [
          "node_modules/vitest/vitest.mjs",
          "run",
          "useYieldChartData.timeZones",
          "--pool=forks",
          "--reporter=json",
          `--outputFile=${reportFile}`,
        ],
        { env: { ...process.env, [CHILD_FLAG]: "1" } },
      );
      // A run that skips every case also exits with zero.
      expect(JSON.parse(await readFile(reportFile, "utf8"))).toMatchObject({
        numPassedTests: EXPECTED_CHILD_CASES,
        numFailedTests: 0,
      });
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }, 90_000);
});

describe.runIf(isChild).each(ZONES)("useYieldChartData in %s", (timeZone, januaryOffset) => {
  beforeEach(() => {
    vi.stubEnv("TZ", timeZone);
    expect(new Date(2026, 0, 1).getTimezoneOffset()).toBe(januaryOffset);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it.each(RANGES)("keeps every delivered week across the %s clock change", (_, first, last, count) => {
    const result = shape([week("first", first), week("last", last)]);

    expect(result.chartData).toHaveLength(count);
    expect(result.chartData[0].startDate).toBe(first);
    expect(result.chartData.at(-1)?.startDate).toBe(last);
    expect(result.chartCrops[0].totalYield).toBe(2);
  });

  it("labels empty weeks and months by their calendar date", () => {
    const data = [week("2026-W22", "2026-05-25"), week("2026-W24", "2026-06-08")];

    expect(shape(data).chartData[1]).toMatchObject({
      id: "2026-W23",
      startDate: "2026-06-01",
      primaryLabel: "W23",
      secondaryLabel: "Jun",
    });
    expect(shape(data, "month").chartData.map((column) => [column.id, column.primaryLabel])).toEqual([
      ["2026-05", "May"],
      ["2026-06", "Jun"],
    ]);
  });

  it("marks the year boundary at a week starting on January 1", () => {
    const data = [week("2023-W52", "2023-12-25"), week("2024-W01", "2024-01-01")];

    expect(shape(data).yearBoundary).toEqual({ columnId: "2024-W01", year1: 2023, year2: 2024 });
    expect(shape(data, "month").yearBoundary).toEqual({ columnId: "2024-01", year1: 2023, year2: 2024 });
  });
});
