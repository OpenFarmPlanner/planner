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
  defaultBedWidthM: 1.2 as number | null,
}));

vi.mock("../hooks/useProjectRequirement", () => ({
  useProjectRequirement: () => ({
    shouldShowProjectRequiredState: false,
    missingProjectReason: null,
    activeProjectId: 1,
    activeProjectMembership: {
      project_id: 1,
      project_default_bed_width_m: apiMocks.defaultBedWidthM,
    },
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
      const col = props.columns.find((c) => c.field === "bed_metres");
      return (
        <div>
          {props.rows.map((row) => {
            const value = col?.valueGetter
              ? (col.valueGetter as (v: unknown, r: unknown) => unknown)(undefined, row)
              : row.bed_metres;
            const formattedValue = col?.valueFormatter
              ? (col.valueFormatter as (v: unknown, r: unknown) => string)(value, row)
              : String(value ?? "");
            const params = { id: row.id, field: "bed_metres", row, value, formattedValue, hasFocus: true };
            return (
              <div key={row.id} data-testid={`bed-metres-cell-${row.id}`} tabIndex={0}>
                {col?.renderCell ? col.renderCell(params as never) : formattedValue}
              </div>
            );
          })}
        </div>
      );
    },
  };
});

describe("PlantingPlans bed_metres cell (#2596)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    apiMocks.defaultBedWidthM = 1.2;
    apiMocks.cropList.mockResolvedValue({
      data: {
        results: [
          {
            id: 5,
            name: "Salat",
            cultivation_types: ["direct_sowing"],
          },
        ],
      },
    });
    apiMocks.locationList.mockResolvedValue({ data: { results: [{ id: 1, name: "Hof" }] } });
    apiMocks.fieldList.mockResolvedValue({ data: { results: [{ id: 11, name: "Feld", location: 1 }] } });
    apiMocks.bedList.mockResolvedValue({
      data: {
        results: [
          { id: 101, name: "Schmalbeet", field: 11, field_name: "Feld", area_sqm: 10, width_m: 0.8 },
          { id: 102, name: "Beet ohne Breite", field: 11, field_name: "Feld", area_sqm: 10, width_m: null },
          {
            id: 103, name: "Spät vermessen", field: 11, field_name: "Feld", area_sqm: 10, width_m: 1.2,
            geometry: { as_of: "2026-09-01", width_history: [{ effective_from: "2026-08-15", width_m: 1.2 }] },
          },
        ],
      },
    });
    apiMocks.planList.mockResolvedValue({
      data: {
        results: [
          {
            id: 10, bed: 101, bed_width_bed_id: 101, bed_width_m: 0.8,
            crop: 5, cultivation_type: "direct_sowing",
            planting_date: "2026-04-01", harvest_date: "2026-05-01", area_usage_sqm: 2, notes: "",
          },
          {
            id: 20, bed: null, bed_width_bed_id: null, bed_width_m: null,
            crop: 5, cultivation_type: "direct_sowing",
            planting_date: "2026-05-01", harvest_date: "2026-06-01", area_usage_sqm: 3, notes: "",
          },
          {
            id: 30, bed: 102, bed_width_bed_id: 102, bed_width_m: null,
            crop: 5, cultivation_type: "direct_sowing",
            planting_date: "2026-06-01", harvest_date: "2026-07-01", area_usage_sqm: 2, notes: "",
          },
          {
            id: 40, bed: 101, bed_width_bed_id: 101, bed_width_m: 0.8,
            crop: 5, cultivation_type: "direct_sowing",
            planting_date: "2026-07-01", harvest_date: "2026-08-01", area_usage_sqm: 2,
            placement_mode: "individual", notes: "",
          },
          {
            id: 50, bed: 103, bed_width_bed_id: 103, bed_width_m: null,
            crop: 5, cultivation_type: "direct_sowing",
            planting_date: "2026-04-01", harvest_date: "2026-05-01", area_usage_sqm: 2, notes: "",
          },
        ],
      },
    });
  });

  it("renders measured-bed values without underline or tooltip while keeping hints for assumed and unavailable widths", async () => {
    render(<MemoryRouter><PlantingPlans /></MemoryRouter>);
    await waitFor(() => expect(screen.getByTestId("bed-metres-cell-40")).toBeInTheDocument());

    const measured = screen.getByTestId("bed-metres-cell-10");
    const assumed = screen.getByTestId("bed-metres-cell-20");
    const unmeasured = screen.getByTestId("bed-metres-cell-30");
    const individual = screen.getByTestId("bed-metres-cell-40");

    expect(measured).toHaveTextContent("2,50 m");
    expect(measured.querySelector('[data-testid="cell-hint"]')).toBeNull();
    fireEvent.mouseOver(measured);
    fireEvent.focus(measured);
    expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();

    expect(assumed).toHaveTextContent("≈ 2,50 m");
    const assumedHint = assumed.querySelector('[data-testid="cell-hint"]');
    expect(assumedHint).not.toBeNull();
    fireEvent.mouseOver(assumedHint!);
    expect(await screen.findByRole("tooltip", {}, { timeout: 2000 })).toHaveTextContent(
      "Ohne Beet: angenommene Standard-Beetbreite aus den Projekteinstellungen (1,2 m)",
    );
    fireEvent.mouseLeave(assumedHint!);

    expect(unmeasured).toHaveTextContent("—");
    const unmeasuredHint = unmeasured.querySelector('[data-testid="cell-hint"]');
    expect(unmeasuredHint).not.toBeNull();
    fireEvent.mouseOver(unmeasuredHint!);
    expect(await screen.findByRole("tooltip", {}, { timeout: 2000 })).toHaveTextContent(
      "Für dieses Beet ist keine Breite erfasst.",
    );

    expect(individual).toHaveTextContent("");
    expect(individual.querySelector('[data-testid="cell-hint"]')).toBeNull();
  });

  it("names the date a width is recorded from when the plan is older (#3228)", async () => {
    render(<MemoryRouter><PlantingPlans /></MemoryRouter>);
    await waitFor(() => expect(screen.getByTestId("bed-metres-cell-50")).toBeInTheDocument());

    const recordedLater = screen.getByTestId("bed-metres-cell-50");
    expect(recordedLater).toHaveTextContent("—");
    fireEvent.mouseOver(recordedLater.querySelector('[data-testid="cell-hint"]')!);
    expect(await screen.findByRole("tooltip", {}, { timeout: 2000 })).toHaveTextContent(
      "Die Beetbreite ist erst ab dem 15.8.2026 erfasst.",
    );
  });

  it("keeps the noWidth hint when neither bed nor project default width is set", async () => {
    apiMocks.defaultBedWidthM = null;
    render(<MemoryRouter><PlantingPlans /></MemoryRouter>);
    await waitFor(() => expect(screen.getByTestId("bed-metres-cell-20")).toBeInTheDocument());

    const noWidth = screen.getByTestId("bed-metres-cell-20");
    expect(noWidth).toHaveTextContent("—");
    const hint = noWidth.querySelector('[data-testid="cell-hint"]');
    expect(hint).not.toBeNull();
    fireEvent.mouseOver(hint!);
    expect(await screen.findByRole("tooltip", {}, { timeout: 2000 })).toHaveTextContent(
      "Weise ein Beet zu oder lege in den Projekteinstellungen eine Standard-Beetbreite fest.",
    );
  });
});
