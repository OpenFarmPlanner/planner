import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { GridColDef } from "@mui/x-data-grid";
import { MemoryRouter } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import PlantingPlans from "../pages/PlantingPlans";
import { PlantingPlanDetails } from "../planting-plans/PlantingPlanDetails";

const apiMocks = vi.hoisted(() => ({
  cropList: vi.fn(),
  locationList: vi.fn(),
  fieldList: vi.fn(),
  bedList: vi.fn(),
  planList: vi.fn(),
  planGet: vi.fn(),
  harvestList: vi.fn(),
  lossList: vi.fn(),
  taskList: vi.fn(),
  attachmentList: vi.fn(),
  capturedVisibility: undefined as Record<string, boolean> | undefined,
  capturedColumn: undefined as GridColDef | undefined,
  capturedResolveReadOnlyReason: undefined as ((row: Record<string, unknown>, field: string) => string | null | undefined) | undefined,
}));

vi.mock("../hooks/useProjectRequirement", () => ({
  useProjectRequirement: () => ({
    shouldShowProjectRequiredState: false,
    missingProjectReason: null,
    activeProjectId: 1,
    isAuthLoading: false,
    activeProjectMembership: {
      project_id: 1,
      role: "admin",
      project_default_bed_width_m: 0.8,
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
    plantingPlanAPI: {
      ...actual.plantingPlanAPI,
      list: apiMocks.planList,
      listAll: async () => (await apiMocks.planList()).data,
      get: apiMocks.planGet,
      getAcrossSeasons: apiMocks.planGet,
    },
    harvestAPI: { ...actual.harvestAPI, list: apiMocks.harvestList },
    cropLossAPI: { ...actual.cropLossAPI, list: apiMocks.lossList },
    taskAPI: { ...actual.taskAPI, list: apiMocks.taskList },
    noteAttachmentAPI: { ...actual.noteAttachmentAPI, list: apiMocks.attachmentList },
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
      slotProps?: {
        cell?: {
          resolveReadOnlyReason?: (row: Record<string, unknown>, field: string) => string | null | undefined;
        };
      };
    }) => {
      apiMocks.capturedVisibility = props.columnVisibilityModel;
      apiMocks.capturedResolveReadOnlyReason = props.slotProps?.cell?.resolveReadOnlyReason;
      const col = props.columns.find((c) => c.field === "expected_harvest");
      apiMocks.capturedColumn = col;
      return (
        <div>
          {props.rows.map((row) => {
            const value = col?.valueGetter
              ? (col.valueGetter as (v: unknown, r: unknown) => unknown)(undefined, row)
              : row.expected_harvest;
            const formattedValue = col?.valueFormatter
              ? (col.valueFormatter as (v: unknown, r: unknown) => string)(value, row)
              : String(value ?? "");
            const className = typeof col?.cellClassName === "function"
              ? col.cellClassName({ id: row.id, field: "expected_harvest", row, value, formattedValue } as never)
              : (col?.cellClassName ?? "");
            const params = { id: row.id, field: "expected_harvest", row, value, formattedValue, hasFocus: true };
            return (
              <div
                key={row.id}
                role="gridcell"
                data-testid={`expected-harvest-cell-${row.id}`}
                className={className}
                aria-description={apiMocks.capturedResolveReadOnlyReason?.(row, "expected_harvest") ?? undefined}
                tabIndex={0}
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

describe("Expected harvest column and details (#3068)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.localStorage.clear();
    apiMocks.cropList.mockResolvedValue({
      data: { results: [{ id: 5, name: "Gurke", cultivation_types: ["direct_sowing"] }] },
    });
    apiMocks.locationList.mockResolvedValue({ data: { results: [{ id: 1, name: "Hof" }] } });
    apiMocks.fieldList.mockResolvedValue({ data: { results: [{ id: 11, name: "Feld", location: 1 }] } });
    apiMocks.bedList.mockResolvedValue({
      data: { results: [{ id: 101, name: "Beet 1", field: 11, field_name: "Feld", area_sqm: 16, width_m: 0.8 }] },
    });
    apiMocks.planList.mockResolvedValue({
      data: {
        results: [
          {
            id: 10, bed: 101, crop: 5, cultivation_type: "direct_sowing",
            planting_date: "2026-04-01", area_usage_sqm: 8, notes: "",
            expected_harvest: { quantity: "100", unit: "piece", kilograms: "40", blockers: [] },
          },
          {
            id: 20, bed: 101, crop: 5, cultivation_type: "direct_sowing",
            planting_date: "2026-05-01", area_usage_sqm: null, notes: "",
            expected_harvest: { quantity: null, unit: null, kilograms: null, blockers: ["missing_yield_rate"] },
          },
        ],
      },
    });
    apiMocks.harvestList.mockResolvedValue({ data: { results: [] } });
    apiMocks.lossList.mockResolvedValue({ data: { results: [] } });
    apiMocks.taskList.mockResolvedValue({ data: { results: [] } });
    apiMocks.attachmentList.mockResolvedValue({ data: { results: [] } });
  });

  it("hides expected_harvest by default, keeps it read-only, shows units, and exposes blocker reasons to cell focus without an extra tab stop", async () => {
    render(
      <MemoryRouter>
        <PlantingPlans />
      </MemoryRouter>,
    );

    const completeCell = await screen.findByTestId("expected-harvest-cell-10");
    expect(completeCell).toHaveTextContent("100 Stück");
    expect(completeCell).not.toHaveClass("ofp-cell-full-tooltip");
    expect(completeCell.querySelector('[data-testid="cell-hint"]')).toBeNull();
    expect(completeCell).toHaveAttribute(
      "aria-description",
      "Wird automatisch aus den Ertragsdaten der Kultur und der Fläche bzw. Pflanzenanzahl berechnet.",
    );
    completeCell.focus();
    expect(screen.queryByRole("tooltip")).toBeNull();
    expect(apiMocks.capturedVisibility?.expected_harvest).toBe(false);
    expect(apiMocks.capturedColumn?.editable).toBe(false);

    const missingCell = screen.getByTestId("expected-harvest-cell-20");
    expect(missingCell).toHaveTextContent("—");
    expect(missingCell).not.toHaveTextContent("0");
    expect(missingCell).toHaveClass("ofp-cell-full-tooltip");
    expect(missingCell).toHaveAttribute("aria-description", "Erwarteter Ertrag fehlt oder ist ungültig");
    const trigger = missingCell.querySelector(".ofp-full-cell-tooltip-trigger") as HTMLElement;
    expect(trigger).not.toBeNull();
    expect(trigger).not.toHaveAttribute("tabindex");
    const hint = missingCell.querySelector('[data-testid="cell-hint"]') as HTMLElement;
    expect(hint).not.toHaveAttribute("tabindex");
    missingCell.focus();
    expect(await screen.findByRole("tooltip", {}, { timeout: 2000 })).toHaveTextContent(
      "Erwarteter Ertrag fehlt oder ist ungültig",
    );
    fireEvent.mouseOver(trigger);
    expect(await screen.findByRole("tooltip", {}, { timeout: 2000 })).toHaveTextContent(
      "Erwarteter Ertrag fehlt oder ist ungültig",
    );
  });

  it("shows expected harvest amount and blocker reasons in PlantingPlanDetails", async () => {
    apiMocks.planGet.mockResolvedValue({
      data: {
        id: 10, season: 1, crop: 5, crop_name: "Gurke", crop_available: true,
        bed: 101, bed_name: "Beet 1", field_name: "Feld", location_name: "Hof",
        cultivation_type: "direct_sowing", planting_date: "2026-04-01",
        area_usage_sqm: "8.00", notes: "", placement_mode: "area",
        expected_harvest: { quantity: "100", unit: "piece", kilograms: "40", blockers: [] },
      },
    });
    const { rerender } = render(
      <MemoryRouter>
        <PlantingPlanDetails planId={10} onBack={vi.fn()} onChanged={vi.fn()} />
      </MemoryRouter>,
    );

    const detail = await screen.findByTestId("expected-harvest-detail");
    expect(detail).toHaveTextContent("Erwartete Ernte");
    expect(detail).toHaveTextContent("100 Stück");

    apiMocks.planGet.mockResolvedValue({
      data: {
        id: 20, season: 1, crop: 5, crop_name: "Gurke", crop_available: true,
        bed: 101, bed_name: "Beet 1", field_name: "Feld", location_name: "Hof",
        cultivation_type: "direct_sowing", planting_date: "2026-05-01",
        area_usage_sqm: null, notes: "", placement_mode: "area",
        expected_harvest: { quantity: null, unit: null, kilograms: null, blockers: ["missing_area"] },
      },
    });
    rerender(
      <MemoryRouter>
        <PlantingPlanDetails planId={20} onBack={vi.fn()} onChanged={vi.fn()} />
      </MemoryRouter>,
    );
    await waitFor(() => {
      const missingDetail = screen.getByTestId("expected-harvest-detail");
      expect(missingDetail).toHaveTextContent("Anbaufläche fehlt oder ist ungültig");
      expect(missingDetail).not.toHaveTextContent("0 kg");
    });
  });

  it("names a growth duration meant for the other cultivation type in the plan details (#3500)", async () => {
    const note = "Der Erntebeginn ist mit der Wachstumsdauer für Pflanzung berechnet. In der Kultur fehlt die Wachstumsdauer für Direktsaat.";
    const data = {
      id: 10, season: 1, crop: 5, crop_name: "Gurke", crop_available: true,
      bed: 101, bed_name: "Beet 1", field_name: "Feld", location_name: "Hof",
      cultivation_type: "direct_sowing", planting_date: "2026-04-01",
      harvest_date: "2026-05-31", harvest_end_date: "2026-06-14",
      area_usage_sqm: "8.00", notes: "", placement_mode: "area",
    };
    const details = (planId: number) => (
      <MemoryRouter><PlantingPlanDetails planId={planId} onBack={vi.fn()} onChanged={vi.fn()} /></MemoryRouter>
    );
    apiMocks.planGet.mockResolvedValue({ data: { ...data, missing_growth_duration_type: "direct_sowing" } });
    const { rerender } = render(details(10));
    expect(await screen.findByText(note)).toBeInTheDocument();

    apiMocks.planGet.mockResolvedValue({ data: { ...data, id: 20, missing_growth_duration_type: null } });
    rerender(details(20));
    await waitFor(() => expect(screen.queryByText(note)).toBeNull());
    expect(await screen.findByText("31.5.2026")).toBeInTheDocument();
  });
});
