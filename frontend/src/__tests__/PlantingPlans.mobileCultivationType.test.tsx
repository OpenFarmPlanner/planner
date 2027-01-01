import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import PlantingPlans from "../pages/PlantingPlans";

const apiMocks = vi.hoisted(() => ({
  cropList: vi.fn(),
  locationList: vi.fn(),
  fieldList: vi.fn(),
  bedList: vi.fn(),
  planList: vi.fn(),
  planUpdate: vi.fn(),
  planCreate: vi.fn(),
  remainingArea: vi.fn(),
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
    plantingPlanAPI: { ...actual.plantingPlanAPI, list: apiMocks.planList, listAll: async () => (await apiMocks.planList()).data, update: apiMocks.planUpdate, create: apiMocks.planCreate, remainingArea: apiMocks.remainingArea },
  };
});

// The real EditableDataGrid with only MUI's <DataGrid> swapped for a light
// mock that renders one `row-{id}` element per row it is handed — enough to
// see which rows the page-owned search lets through to the grid.
vi.mock("@mui/x-data-grid", async () => {
  const { createMuiDataGridEscapeFocusMock } = await import("./helpers/muiDataGridEscapeFocusMock");
  return createMuiDataGridEscapeFocusMock();
});


const CARROT = { id: 5, name: "Karotte", cultivation_type: "direct_sowing", cultivation_types: ["direct_sowing"] };
const ONION = {
  id: 6, name: "Zwiebel", cultivation_type: "pre_cultivation", cultivation_types: ["pre_cultivation", "direct_sowing"],
  propagation_duration_days: 40,
};
// Stored with a type its crop does not default to.
const PLAN = {
  id: 10, bed: 101, crop: 6, cultivation_type: "direct_sowing",
  planting_date: "2026-05-10", area_usage_sqm: 3, notes: "",
};

const withPhoneViewport = (): (() => void) => {
  const original = window.matchMedia;
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: query.includes("max-width:899.95px") || query.includes("max-width:599.95px"),
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
  return () => Object.defineProperty(window, "matchMedia", { configurable: true, writable: true, value: original });
};

describe("PlantingPlans phone form cultivation type (#3311)", () => {
  let restoreViewport: () => void;
  beforeEach(() => {
    vi.clearAllMocks();
    restoreViewport = withPhoneViewport();
    apiMocks.cropList.mockResolvedValue({ data: { results: [CARROT, ONION] } });
    apiMocks.locationList.mockResolvedValue({ data: { results: [{ id: 1, name: "Hofgarten" }] } });
    apiMocks.fieldList.mockResolvedValue({ data: { results: [{ id: 11, name: "Nordfeld", location: 1 }] } });
    apiMocks.bedList.mockResolvedValue({
      data: { results: [{ id: 101, name: "Beet 1", field: 11, field_name: "Nordfeld", area_sqm: 10 }] },
    });
    apiMocks.planList.mockResolvedValue({ data: { results: [PLAN] } });
    apiMocks.planUpdate.mockResolvedValue({ data: PLAN });
    apiMocks.remainingArea.mockResolvedValue({
      data: {
        bed_id: 101, bed_area_sqm: 10, has_bed_area: true, area_capacity_known: true,
        overlapping_used_area_sqm: 0, remaining_area_sqm: 10, unallocated_measured_area_sqm: 10,
        start_date: "2026-05-10", end_date: "2026-07-01", harvest_start_date: null, succession_limit: null,
      },
    });
  });
  afterEach(() => restoreViewport());

  const renderAt = (url: string): ReturnType<typeof userEvent.setup> => {
    render(<MemoryRouter initialEntries={[url]}><PlantingPlans /></MemoryRouter>);
    return userEvent.setup();
  };
  const createDialog = () => screen.findByRole("dialog", { name: "Anbauplan hinzufügen" });
  const typeOf = (dialog: HTMLElement) => within(dialog).getByRole("combobox", { name: "Anbauart" });
  const openActions = async (user: ReturnType<typeof userEvent.setup>) => (
    user.click(await screen.findByRole("button", { name: "Aktionen für Anbauplan Zwiebel" }))
  );

  it("selects the crop's type when opened from a crop, also while the crops are still loading", async () => {
    apiMocks.cropList.mockImplementation(() => new Promise((resolve) => {
      setTimeout(() => resolve({ data: { results: [CARROT, ONION] } }), 30);
    }));
    renderAt("/app/planting-plans?cropId=5");
    const dialog = await createDialog();
    await waitFor(() => expect(typeOf(dialog)).toHaveTextContent("Direktsaat"));
    expect(within(dialog).getByRole("textbox", { name: "Aussaattermin" })).toBeEnabled();
  });

  it("opens empty from a bed", async () => {
    renderAt("/app/planting-plans?bedId=101");
    const dialog = await createDialog();
    expect(typeOf(dialog)).not.toHaveTextContent(/Direktsaat|Pflanzung/);
    expect(within(dialog).queryByText(/keine Anzuchtdauer/)).not.toBeInTheDocument();
  });

  it("keeps the stored type when an existing plan is saved", async () => {
    const user = renderAt("/app/planting-plans");
    await openActions(user);
    await user.click(await screen.findByRole("menuitem", { name: /Bearbeiten/ }));
    const dialog = await screen.findByRole("dialog", { name: "Anbauplan bearbeiten" });
    expect(typeOf(dialog)).toHaveTextContent("Direktsaat");
    await user.type(within(dialog).getByRole("textbox", { name: /Notizen/ }), "Mulch");
    await user.click(within(dialog).getByRole("button", { name: "Speichern", exact: true }));
    await waitFor(() => expect(apiMocks.planUpdate).toHaveBeenCalledTimes(1));
    expect(apiMocks.planUpdate.mock.calls[0][1]).toMatchObject({ cultivation_type: "direct_sowing" });
  });

  it("treats a duplicated plan's type as chosen", async () => {
    const user = renderAt("/app/planting-plans");
    await openActions(user);
    await user.click(await screen.findByRole("menuitem", { name: /Duplizieren/ }));
    const dialog = await createDialog();
    for (const crop of ["Karotte", "Zwiebel"]) {
      await user.click(within(dialog).getByRole("combobox", { name: "Kultur (Sorte)" }));
      await user.click(screen.getByRole("option", { name: crop }));
    }
    expect(typeOf(dialog)).toHaveTextContent("Direktsaat");
  });
});
