import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { GridColDef } from "@mui/x-data-grid";
import { MemoryRouter } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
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

vi.mock("@mui/x-data-grid", async () => {
  const base = await (await import("./helpers/muiDataGridEscapeFocusMock")).createMuiDataGridEscapeFocusMock();
  return {
    ...base,
    DataGrid: (props: { rows: Array<{ id: number; [key: string]: unknown }>; columns: GridColDef[] }) => {
      captured.columns = props.columns;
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
