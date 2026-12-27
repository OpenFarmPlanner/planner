import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { GridColDef } from "@mui/x-data-grid";
import { MemoryRouter } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createColumnTextMeasurer, measureGridColumn } from "../components/data-grid/gridContentWidths";
import PlantingPlans from "../pages/PlantingPlans";

const apiMocks = vi.hoisted(() => ({
  cropList: vi.fn(),
  locationList: vi.fn(),
  fieldList: vi.fn(),
  bedList: vi.fn(),
  planList: vi.fn(),
}));

const captured = vi.hoisted(() => ({
  columns: [] as GridColDef[],
  columnVisibilityModel: {} as Record<string, boolean>,
  resolveReadOnlyReason: undefined as ((row: unknown, field: string) => string | null) | undefined,
  clipboardColumns: [] as Array<{ field: string; headerName: string; getValue?: (row: Record<string, unknown>) => string }>,
  columnSizing: undefined as { autoFit?: (field: string) => number | undefined; defaultsPending?: boolean } | undefined,
}));

vi.mock("../hooks/useProjectRequirement", () => ({
  useProjectRequirement: () => ({
    shouldShowProjectRequiredState: false,
    missingProjectReason: null,
    activeProjectId: 1,
  }),
}));

vi.mock("../commands/useCommandContext", () => ({
  useCommandContextTag: vi.fn(),
  useRegisterCommands: vi.fn(),
  useRegisterCreateActions: vi.fn(),
}));

vi.mock("../hooks/useNavigationBlocker", () => ({
  useNavigationBlocker: () => ({
    isBlocked: false,
    proceed: vi.fn(),
    reset: vi.fn(),
    destination: null,
  }),
}));

vi.mock("../api/api", async () => {
  const actual = await vi.importActual<typeof import("../api/api")>("../api/api");
  return {
    ...actual,
    cropAPI: { ...actual.cropAPI, list: apiMocks.cropList, listAll: async () => (await apiMocks.cropList()).data },
    locationAPI: { ...actual.locationAPI, list: apiMocks.locationList, listAll: async () => (await apiMocks.locationList()).data },
    fieldAPI: { ...actual.fieldAPI, list: apiMocks.fieldList, listAll: async () => (await apiMocks.fieldList()).data },
    bedAPI: { ...actual.bedAPI, list: apiMocks.bedList, listAll: async () => (await apiMocks.bedList()).data },
    plantingPlanAPI: { ...actual.plantingPlanAPI, list: apiMocks.planList, listAll: async () => (await apiMocks.planList()).data },
  };
});

vi.mock("../components/data-grid/DataGrid", async () => {
  const actual = await vi.importActual<typeof import("../components/data-grid/DataGrid")>("../components/data-grid/DataGrid");
  return {
    ...actual,
    EditableDataGrid: (props: Parameters<typeof actual.EditableDataGrid>[0]) => {
      captured.clipboardColumns = (props.clipboardColumns ?? []) as typeof captured.clipboardColumns;
      captured.columnSizing = props.columnSizing;
      return <actual.EditableDataGrid {...props} />;
    },
  };
});

vi.mock("@mui/x-data-grid", async () => {
  const base = await (await import("./helpers/muiDataGridEscapeFocusMock")).createMuiDataGridEscapeFocusMock();
  return {
    ...base,
    DataGrid: (props: {
      rows: Array<{ id: number; [key: string]: unknown }>;
      columns: GridColDef[];
      columnVisibilityModel?: Record<string, boolean>;
      slotProps?: { cell?: { resolveReadOnlyReason?: (row: unknown, field: string) => string | null } };
    }) => {
      captured.columns = props.columns;
      captured.resolveReadOnlyReason = props.slotProps?.cell?.resolveReadOnlyReason;
      captured.columnVisibilityModel = props.columnVisibilityModel ?? {};
      const col = props.columns.find((c) => c.field === "cultivation_type");
      return (
        <div>
          {props.rows.map((row) => {
            const value = row.cultivation_type;
            const formattedValue = col?.valueFormatter
              ? (col.valueFormatter as (v: unknown, r: unknown) => string)(value, row)
              : String(value ?? "");
            const params = { id: row.id, field: "cultivation_type", row, value, formattedValue, hasFocus: true };
            const className = typeof col?.cellClassName === "function"
              ? col.cellClassName(params as never)
              : (col?.cellClassName ?? "");
            return (
              <div
                key={row.id}
                data-testid={`cultivation-cell-${row.id}`}
                className={className}
              >
                {col?.renderCell ? col.renderCell(params as never) : formattedValue}
              </div>
            );
          })}
        </div>
      );
    },
  };
});

describe("PlantingPlans cultivation_type cell (#2561)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    captured.columns = [];
    apiMocks.cropList.mockResolvedValue({
      data: {
        results: [
          {
            id: 5,
            name: "Salat",
            cultivation_types: ["direct_sowing", "pre_cultivation", "purchased_transplant"],
          },
        ],
      },
    });
    apiMocks.locationList.mockResolvedValue({ data: { results: [{ id: 1, name: "Hof" }] } });
    apiMocks.fieldList.mockResolvedValue({ data: { results: [{ id: 11, name: "Feld", location: 1 }] } });
    apiMocks.bedList.mockResolvedValue({
      data: { results: [{ id: 101, name: "Beet 1", field: 11, field_name: "Feld", area_sqm: 10 }] },
    });
    apiMocks.planList.mockResolvedValue({
      data: {
        results: [
          {
            id: 10, bed: 101, crop: 5, cultivation_type: "direct_sowing",
            planting_date: "2026-04-01", harvest_date: "2026-05-01", area_usage_sqm: 3, notes: "",
          },
          {
            id: 20, bed: 101, crop: 5, cultivation_type: "pre_cultivation",
            planting_date: "2026-05-01", harvest_date: "2026-06-01", area_usage_sqm: 3, notes: "",
          },
          {
            id: 30, bed: 101, crop: 5, cultivation_type: "purchased_transplant",
            planting_date: "2026-06-01", harvest_date: "2026-07-01", area_usage_sqm: 3, notes: "",
          },
        ],
      },
    });
  });

  it("shows compact labels without a full-label tooltip or dotted hint underline", async () => {
    render(<MemoryRouter><PlantingPlans /></MemoryRouter>);
    await waitFor(() => expect(screen.getByTestId("cultivation-cell-30")).toBeInTheDocument());

    const direct = screen.getByTestId("cultivation-cell-10");
    const own = screen.getByTestId("cultivation-cell-20");
    const bought = screen.getByTestId("cultivation-cell-30");

    expect(direct).toHaveTextContent("Direktsaat");
    expect(own).toHaveTextContent("Pflanzung");
    expect(bought).toHaveTextContent("Pfl. Zukauf");

    for (const cell of [direct, own, bought]) {
      expect(cell.className).not.toContain("ofp-full-cell-tooltip-cell");
      expect(cell.querySelector('[data-testid="cell-hint"]')).toBeNull();
      expect(cell.querySelector('[data-testid="full-cell-tooltip-target"]')).toBeNull();
      fireEvent.mouseEnter(cell);
      fireEvent.focus(cell);
    }
    expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();

    // Editor options still expose full labels for selection.
    const col = captured.columns.find((c) => c.field === "cultivation_type");
    const options = typeof col?.valueOptions === "function"
      ? col.valueOptions({ id: 20, field: "cultivation_type", row: { id: 20, crop: 5 } } as never)
      : [];
    expect(options).toEqual(expect.arrayContaining([
      expect.objectContaining({ value: "direct_sowing", label: "Direktsaat", shortLabel: "Direktsaat" }),
      expect.objectContaining({ value: "pre_cultivation", label: "Pflanzung (eigene Anzucht)", shortLabel: "Pflanzung" }),
      expect.objectContaining({ value: "purchased_transplant", label: "Pflanzung mit gekauften Pflanzen", shortLabel: "Pfl. Zukauf" }),
    ]));

    // Search highlighting still works on the compact cell text.
    fireEvent.change(screen.getByRole("searchbox", { name: "Anbaupläne durchsuchen" }), {
      target: { value: "Zukauf" },
    });
    await waitFor(() => expect(screen.queryByTestId("cultivation-cell-10")).not.toBeInTheDocument());
    expect(screen.getByTestId("cultivation-cell-30").querySelector("mark")).toHaveTextContent("Zukauf");
  });
});

describe("PlantingPlans planning_type column (#2395)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    captured.columns = [];
    apiMocks.cropList.mockResolvedValue({
      data: {
        results: [
          { id: 5, name: "Salat", cultivation_types: ["direct_sowing"] },
          { id: 6, name: "Schnittlauch", cultivation_types: ["direct_sowing"], planning_type: "perennial" },
        ],
      },
    });
    apiMocks.locationList.mockResolvedValue({ data: { results: [{ id: 1, name: "Hof" }] } });
    apiMocks.fieldList.mockResolvedValue({ data: { results: [{ id: 11, name: "Feld", location: 1 }] } });
    apiMocks.bedList.mockResolvedValue({
      data: { results: [{ id: 101, name: "Beet 1", field: 11, field_name: "Feld", area_sqm: 10 }] },
    });
    apiMocks.planList.mockResolvedValue({
      data: {
        results: [{
          id: 10, bed: 101, crop: 6, cultivation_type: "direct_sowing", planning_type: "single_cycle",
          planting_date: "2026-04-01", harvest_date: "2026-05-01", area_usage_sqm: 3, notes: "",
        }],
      },
    });
  });

  type Setter = (value: unknown, row: Record<string, unknown>, column: unknown, apiRef: unknown) => Record<string, unknown>;
  type Getter = (value: unknown, row: Record<string, unknown>) => unknown;
  const column = (field: string) => captured.columns.find((item) => item.field === field)!;
  const apiRefFor = (original: Record<string, unknown>) => ({ current: { getRow: () => original } });

  it("is an optional, filterable choice column hidden by default", async () => {
    render(<MemoryRouter><PlantingPlans /></MemoryRouter>);
    await waitFor(() => expect(captured.columns.some((item) => item.field === "planning_type")).toBe(true));

    const planningType = column("planning_type");
    expect(captured.columnVisibilityModel.planning_type).toBe(false);
    expect(planningType).toMatchObject({ headerName: "Planungsart", type: "singleSelect", editable: true });
    expect(planningType.filterable).not.toBe(false);
    expect(planningType.valueOptions).toEqual([
      { value: "single_cycle", label: "Satzkultur" },
      { value: "perennial", label: "Dauerkultur" },
    ]);
  });

  it("shows the stored type, a draft's crop default, and lets a crop change reset an untouched type", async () => {
    render(<MemoryRouter><PlantingPlans /></MemoryRouter>);
    await waitFor(() => expect(captured.columns.some((item) => item.field === "planning_type")).toBe(true));
    const getter = column("planning_type").valueGetter as unknown as Getter;
    const setter = column("planning_type").valueSetter as unknown as Setter;
    const cropSetter = column("crop").valueSetter as unknown as Setter;

    const saved = { id: 10, crop: 6, planning_type: "single_cycle", cultivation_type: "direct_sowing" };
    expect(getter(undefined, saved)).toBe("single_cycle");
    expect(getter(undefined, { id: -1, crop: 6 })).toBe("perennial");
    expect(getter(undefined, { id: -1, crop: 5 })).toBe("single_cycle");

    // Another crop clears the stored type, so the backend applies the new crop's default.
    const withOtherCrop = cropSetter(5, saved, undefined, undefined);
    expect(withOtherCrop.planning_type).toBeUndefined();
    expect(setter("single_cycle", withOtherCrop, undefined, apiRefFor(saved))).toBe(withOtherCrop);
    // An explicit choice is kept.
    expect(setter("perennial", saved, undefined, apiRefFor(saved))).toMatchObject({ planning_type: "perennial" });
  });
});

describe("PlantingPlans growing methods in the cultivation-type column (#2912)", () => {
  const methodFields = {
    growth_duration_days: null, harvest_duration_days: null, propagation_duration_days: null,
    row_spacing_cm: null, distance_within_row_cm: null, timing_windows: [], inherited: false,
  };
  const onion = {
    id: 5, name: "Zwiebel", cultivation_types: ["pre_cultivation", "direct_sowing"],
    effective_growing_methods: [
      { ...methodFields, id: 51, name: "Säzwiebel", cultivation_type: "direct_sowing" },
      { ...methodFields, id: 52, name: "Steckzwiebel", cultivation_type: "pre_cultivation" },
    ],
  };
  const carrot = { id: 6, name: "Karotte", cultivation_types: ["direct_sowing"], effective_growing_methods: [] };

  type Setter = (value: unknown, row: Record<string, unknown>, column: unknown, apiRef: unknown) => Record<string, unknown>;
  type Formatter = (value: unknown, row: Record<string, unknown>) => string;
  const column = (field: string) => captured.columns.find((item) => item.field === field)!;

  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    captured.columns = [];
    captured.clipboardColumns = [];
    captured.columnSizing = undefined;
    apiMocks.locationList.mockResolvedValue({ data: { results: [{ id: 1, name: "Hof" }] } });
    apiMocks.fieldList.mockResolvedValue({ data: { results: [{ id: 11, name: "Feld", location: 1 }] } });
    apiMocks.bedList.mockResolvedValue({
      data: { results: [{ id: 101, name: "Beet 1", field: 11, field_name: "Feld", area_sqm: 10 }] },
    });
    apiMocks.planList.mockResolvedValue({
      data: {
        results: [{
          id: 10, bed: 101, crop: 5, cultivation_type: "direct_sowing", growing_method: 51,
          planting_date: "2026-04-01", harvest_date: "2026-05-01", area_usage_sqm: 3, notes: "",
        }],
      },
    });
  });

  it("shows type and method in one cell and splits a choice into the two fields", async () => {
    apiMocks.cropList.mockResolvedValue({ data: { results: [onion, carrot] } });
    render(<MemoryRouter><PlantingPlans /></MemoryRouter>);
    await waitFor(() => expect(screen.getByTestId("cultivation-cell-10")).toHaveTextContent("Direktsaat · Säzwiebel"));
    expect(captured.columns.some((item) => item.field === "growing_method")).toBe(false);

    const cultivation = column("cultivation_type");
    const saved = { id: 10, crop: 5, cultivation_type: "direct_sowing", growing_method: 51 };
    expect((cultivation.valueGetter as unknown as Formatter)(undefined, saved)).toBe("direct_sowing:51");
    const optionsOf = (row: Record<string, unknown>) => (typeof cultivation.valueOptions === "function"
      ? cultivation.valueOptions({ id: 10, field: "cultivation_type", row } as never) as { value: string; label: string }[] : []);
    expect(optionsOf(saved).map(({ value, label }) => [value, label])).toEqual([
      ["direct_sowing:51", "Direktsaat · Säzwiebel"],
      ["pre_cultivation:52", "Pflanzung · Steckzwiebel"],
      ["purchased_transplant:52", "Pfl. Zukauf · Steckzwiebel"],
      ["direct_sowing", "Direktsaat · ohne Verfahren"],
      ["pre_cultivation", "Pflanzung · ohne Verfahren"],
      ["purchased_transplant", "Pfl. Zukauf · ohne Verfahren"],
    ]);
    expect(optionsOf({ id: 11, crop: 6 }).map(({ label }) => label)).toEqual(["Direktsaat"]);

    const setter = cultivation.valueSetter as unknown as Setter;
    const set = (value: string, row: Record<string, unknown> = saved) => setter(value, row, undefined, undefined);
    expect(set("purchased_transplant:52")).toMatchObject({ cultivation_type: "purchased_transplant", growing_method: 52 });
    expect(set("direct_sowing")).toMatchObject({ cultivation_type: "direct_sowing", growing_method: null });
    // A method never pairs with a cultivation type it is not grown as.
    expect(set("pre_cultivation:51")).toMatchObject({ cultivation_type: "pre_cultivation", growing_method: null });

    // Another crop in the same edit: the cell's old choice keeps the type, not the method.
    const cropSetter = column("crop").valueSetter as unknown as Setter;
    expect(set("direct_sowing:51", cropSetter(6, saved, undefined, undefined)))
      .toMatchObject({ crop: 6, cultivation_type: "direct_sowing", growing_method: null });
    expect(set("pre_cultivation:52", cropSetter(6, saved, undefined, undefined)))
      .toMatchObject({ crop: 6, cultivation_type: "", growing_method: null });
  });

  it("finds a plan by the name of its growing method", async () => {
    apiMocks.cropList.mockResolvedValue({ data: { results: [onion, carrot] } });
    render(<MemoryRouter><PlantingPlans /></MemoryRouter>);
    await waitFor(() => expect(screen.getByTestId("cultivation-cell-10")).toBeInTheDocument());
    const search = screen.getByRole("searchbox", { name: "Anbaupläne durchsuchen" });
    fireEvent.change(search, { target: { value: "Säzwiebel" } });
    await waitFor(() => expect(screen.getByTestId("cultivation-cell-10").querySelector("mark")).toHaveTextContent("Säzwiebel"));
    fireEvent.change(search, { target: { value: "Winterzwiebel" } });
    await waitFor(() => expect(screen.queryByTestId("cultivation-cell-10")).not.toBeInTheDocument());
  });

  it("measures cultivation_type for the shown growing method while keeping clipboard columns separate (#3119)", async () => {
    const onionWithPickling = {
      ...onion,
      effective_growing_methods: [
        ...onion.effective_growing_methods,
        { ...methodFields, id: 53, name: "Einlegezwiebel", cultivation_type: "direct_sowing" },
        { ...methodFields, id: 54, name: "Sehr langes Einlegeverfahren fuer Herbstzwiebeln", cultivation_type: "direct_sowing" },
      ],
    };
    apiMocks.cropList.mockResolvedValue({ data: { results: [onionWithPickling, carrot] } });
    const plans = [
      {
        id: 10, bed: 101, crop: 5, cultivation_type: "direct_sowing", growing_method: 51,
        planting_date: "2026-04-01", harvest_date: "2026-05-01", area_usage_sqm: 3, notes: "",
      },
      {
        id: 11, bed: 101, crop: 5, cultivation_type: "direct_sowing", growing_method: 53,
        planting_date: "2026-04-08", harvest_date: "2026-05-08", area_usage_sqm: 3, notes: "",
      },
      {
        id: 12, bed: 101, crop: 5, cultivation_type: "purchased_transplant", growing_method: null,
        planting_date: "2026-04-15", harvest_date: "2026-05-15", area_usage_sqm: 3, notes: "",
      },
    ];
    apiMocks.planList.mockResolvedValue({ data: { results: plans } });

    render(<MemoryRouter><PlantingPlans /></MemoryRouter>);
    await waitFor(() => expect(captured.columnSizing?.defaultsPending).toBe(false));

    const cultivation = column("cultivation_type");
    const measure = createColumnTextMeasurer();
    const expectedWithMethod = measureGridColumn(
      cultivation,
      [{ text: "Direktsaat · Säzwiebel" }, { text: "Direktsaat · Einlegezwiebel" }, { text: "Pfl. Zukauf" }],
      { cell: (row: { text: string }) => ({ text: row.text }) },
      measure,
      true,
    );
    const headerOnly = measureGridColumn(cultivation, [], undefined, measure, true);

    expect(expectedWithMethod).toBeGreaterThan(headerOnly);
    expect(cultivation.width).toBe(expectedWithMethod);
    expect(captured.columnSizing?.autoFit?.("cultivation_type")).toBe(expectedWithMethod);

    // Copied rows keep cultivation type (full label) and growing method separate.
    const clipboardType = captured.clipboardColumns.find((col) => col.field === "cultivation_type");
    const clipboardMethod = captured.clipboardColumns.find((col) => col.field === "growing_method");
    expect(clipboardType?.getValue?.(plans[1])).toBe("Direktsaat");
    expect(clipboardMethod?.getValue?.(plans[1])).toBe("Einlegezwiebel");
    expect(clipboardType?.getValue?.(plans[2])).toBe("Pflanzung mit gekauften Pflanzen");
    expect(clipboardMethod?.getValue?.(plans[2])).toBe("");
  });

  it("caps default width for very long growing methods while auto-fit expands to the full label (#3119)", async () => {
    const longMethodName = "Sehr langes Einlegeverfahren fuer Herbstzwiebeln";
    const onionWithLongMethod = {
      ...onion,
      effective_growing_methods: [
        { ...methodFields, id: 54, name: longMethodName, cultivation_type: "direct_sowing" },
      ],
    };
    apiMocks.cropList.mockResolvedValue({ data: { results: [onionWithLongMethod] } });
    apiMocks.planList.mockResolvedValue({
      data: {
        results: [{
          id: 10, bed: 101, crop: 5, cultivation_type: "direct_sowing", growing_method: 54,
          planting_date: "2026-04-01", harvest_date: "2026-05-01", area_usage_sqm: 3, notes: "",
        }],
      },
    });

    render(<MemoryRouter><PlantingPlans /></MemoryRouter>);
    await waitFor(() => expect(captured.columnSizing?.defaultsPending).toBe(false));

    const cultivation = column("cultivation_type");
    const measure = createColumnTextMeasurer();
    const expectedAutoFit = measureGridColumn(
      cultivation,
      [{ text: `Direktsaat · ${longMethodName}` }],
      { cell: (row: { text: string }) => ({ text: row.text }) },
      measure,
      false,
    );

    expect(cultivation.width).toBe(250);
    expect(expectedAutoFit).toBeGreaterThan(250);
    expect(captured.columnSizing?.autoFit?.("cultivation_type")).toBe(expectedAutoFit);
  });

  it("measures the short label when there are no growing methods, without over-sizing for bought-in plants (#3119)", async () => {
    apiMocks.cropList.mockResolvedValue({
      data: {
        results: [{
          id: 6, name: "Salat",
          cultivation_types: ["direct_sowing", "pre_cultivation", "purchased_transplant"],
          effective_growing_methods: [],
        }],
      },
    });
    const boughtInPlan = {
      id: 20, bed: 101, crop: 6, cultivation_type: "purchased_transplant", growing_method: null,
      planting_date: "2026-04-01", harvest_date: "2026-05-01", area_usage_sqm: 3, notes: "",
    };
    apiMocks.planList.mockResolvedValue({ data: { results: [boughtInPlan] } });

    render(<MemoryRouter><PlantingPlans /></MemoryRouter>);
    await waitFor(() => expect(captured.columnSizing?.defaultsPending).toBe(false));

    const cultivation = column("cultivation_type");
    const measure = createColumnTextMeasurer();
    const expectedShort = measureGridColumn(
      cultivation,
      [{ text: "Pfl. Zukauf" }],
      { cell: (row: { text: string }) => ({ text: row.text }) },
      measure,
      true,
    );
    const oldLongWidth = measureGridColumn(
      cultivation,
      [{ text: "Pflanzung mit gekauften Pflanzen" }],
      { cell: (row: { text: string }) => ({ text: row.text }) },
      measure,
      true,
    );

    expect(expectedShort).toBeLessThan(oldLongWidth);
    expect(cultivation.width).toBe(expectedShort);
    expect(captured.columnSizing?.autoFit?.("cultivation_type")).toBe(expectedShort);

    // Clipboard export still keeps the full cultivation type label.
    const clipboardType = captured.clipboardColumns.find((col) => col.field === "cultivation_type");
    const clipboardMethod = captured.clipboardColumns.find((col) => col.field === "growing_method");
    expect(clipboardType?.getValue?.(boughtInPlan)).toBe("Pflanzung mit gekauften Pflanzen");
    expect(clipboardMethod?.getValue?.(boughtInPlan)).toBe("");
  });
});
