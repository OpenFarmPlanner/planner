import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import PlantingPlans from "../pages/PlantingPlans";
import { UsCustomaryProject } from "./helpers/unitSystem";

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


const PLAN_BEFORE = {
  id: 10, bed: 101, crop: 5, cultivation_type: "direct_sowing",
  planting_date: "2026-05-10", harvest_date: "2026-07-01", area_usage_sqm: 3, notes: "",
};
const PLAN_AFTER = { ...PLAN_BEFORE, planting_date: "2026-06-15", harvest_date: "2026-08-01" };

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

const planResponse = (plan: typeof PLAN_BEFORE) => ({ data: { results: [plan] } });

const actionsButton = (): Promise<HTMLElement> => screen.findByRole("button", { name: "Aktionen für Anbauplan Salat" });
const chooseEdit = async (user: ReturnType<typeof userEvent.setup>): Promise<HTMLElement> => {
  await user.click(await screen.findByRole("menuitem", { name: /Bearbeiten/ }));
  return screen.findByRole("dialog", { name: "Anbauplan bearbeiten" });
};
const plantingDateOf = (dialog: HTMLElement): HTMLElement => within(dialog).getByRole("textbox", { name: "Aussaattermin" });

// Saves the planting date and leaves the post-save collection GET pending.
const saveAndHoldRefresh = async (user: ReturnType<typeof userEvent.setup>): Promise<() => Promise<void>> => {
  let release = (): void => undefined;
  apiMocks.planList.mockImplementationOnce(() => new Promise((resolve) => {
    release = () => resolve(planResponse(PLAN_AFTER));
  }));
  await user.click(await actionsButton());
  const dialog = await chooseEdit(user);
  await user.clear(plantingDateOf(dialog));
  await user.type(plantingDateOf(dialog), "15.06.2026");
  await user.click(within(dialog).getByRole("button", { name: "Speichern", exact: true }));
  await waitFor(() => expect(apiMocks.planUpdate).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(screen.queryByRole("dialog", { name: "Anbauplan bearbeiten" })).not.toBeInTheDocument(), { timeout: 5000 });
  await waitFor(() => expect(apiMocks.planList).toHaveBeenCalledTimes(2));
  // Resolves the held refresh and lets reloadPlans commit its state before returning.
  return async () => {
    await act(async () => {
      release();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  };
};

describe("PlantingPlans mobile edit after a save", () => {
  let restoreViewport: () => void;
  beforeEach(() => {
    vi.clearAllMocks();
    apiMocks.planList.mockReset();
    apiMocks.planUpdate.mockReset();
    restoreViewport = withPhoneViewport();
    apiMocks.cropList.mockResolvedValue({ data: { results: [{ id: 5, name: "Salat" }] } });
    apiMocks.locationList.mockResolvedValue({ data: { results: [{ id: 1, name: "Hofgarten" }] } });
    apiMocks.fieldList.mockResolvedValue({ data: { results: [{ id: 11, name: "Nordfeld", location: 1 }] } });
    apiMocks.bedList.mockResolvedValue({
      data: { results: [{ id: 101, name: "Beet 1", field: 11, field_name: "Nordfeld", area_sqm: 10 }] },
    });
    apiMocks.planList.mockResolvedValue(planResponse(PLAN_BEFORE));
    apiMocks.planUpdate.mockResolvedValue({ data: PLAN_AFTER });
  });
  afterEach(() => restoreViewport());

  const renderMobile = async (): Promise<ReturnType<typeof userEvent.setup>> => {
    render(<MemoryRouter><PlantingPlans /></MemoryRouter>);
    await actionsButton();
    return userEvent.setup();
  };

  it("reopens with the saved values before the refresh arrives", async () => {
    const user = await renderMobile();
    const release = await saveAndHoldRefresh(user);

    await user.click(await actionsButton());
    const dialog = await chooseEdit(user);

    expect(plantingDateOf(dialog)).toHaveValue("15.06.2026");
    await release();
  });

  it("uses the saved values when Edit is chosen after the refresh arrived", async () => {
    const user = await renderMobile();
    const release = await saveAndHoldRefresh(user);

    await user.click(await actionsButton());
    await screen.findByRole("menuitem", { name: /Bearbeiten/ });
    await release();
    const dialog = await chooseEdit(user);

    expect(plantingDateOf(dialog)).toHaveValue("15.06.2026");
  });

  it("does not overwrite the saved date when another field is edited afterwards", async () => {
    const user = await renderMobile();
    const release = await saveAndHoldRefresh(user);

    await user.click(await actionsButton());
    const dialog = await chooseEdit(user);
    await user.type(within(dialog).getByRole("textbox", { name: /Notizen/ }), "Mulch");
    await user.click(within(dialog).getByRole("button", { name: "Speichern", exact: true }));

    await waitFor(() => expect(apiMocks.planUpdate).toHaveBeenCalledTimes(2));
    expect(apiMocks.planUpdate.mock.calls[1][1]).toMatchObject({ planting_date: "2026-06-15", notes: "Mulch" });
    await release();
  });

  it("keeps unsaved edits in an open editor when a refresh arrives", async () => {
    const user = await renderMobile();
    const release = await saveAndHoldRefresh(user);

    await user.click(await actionsButton());
    const dialog = await chooseEdit(user);
    await user.clear(plantingDateOf(dialog));
    await user.type(plantingDateOf(dialog), "20.06.2026");
    await release();

    expect(plantingDateOf(screen.getByRole("dialog", { name: "Anbauplan bearbeiten" }))).toHaveValue("20.06.2026");
  });
});

describe("PlantingPlans phone form in a US customary project (#3231)", () => {
  const FREE_AREA = {
    data: {
      bed_id: 101, bed_area_sqm: 10, has_bed_area: true, area_capacity_known: true, overlapping_used_area_sqm: 5,
      remaining_area_sqm: 5, unallocated_measured_area_sqm: 5, start_date: "2026-05-10", end_date: "2026-07-01",
      harvest_start_date: null, succession_limit: null,
    },
  };
  let restoreViewport: () => void;
  beforeEach(() => {
    vi.clearAllMocks();
    apiMocks.planList.mockReset();
    apiMocks.planUpdate.mockReset();
    restoreViewport = withPhoneViewport();
    apiMocks.cropList.mockResolvedValue({ data: { results: [{ id: 5, name: "Salat" }] } });
    apiMocks.locationList.mockResolvedValue({ data: { results: [{ id: 1, name: "Hofgarten" }] } });
    apiMocks.fieldList.mockResolvedValue({ data: { results: [{ id: 11, name: "Nordfeld", location: 1 }] } });
    apiMocks.bedList.mockResolvedValue({
      data: { results: [{ id: 101, name: "Beet 1", field: 11, field_name: "Nordfeld", area_sqm: 10 }] },
    });
    apiMocks.planList.mockResolvedValue(planResponse(PLAN_BEFORE));
    apiMocks.planUpdate.mockResolvedValue({ data: PLAN_BEFORE });
    apiMocks.planCreate.mockResolvedValue({ data: { ...PLAN_BEFORE, id: 11 } });
    apiMocks.remainingArea.mockResolvedValue(FREE_AREA);
  });
  afterEach(() => restoreViewport());

  const saveArea = async (squareFeet: string | null) => {
    render(<MemoryRouter><UsCustomaryProject><PlantingPlans /></UsCustomaryProject></MemoryRouter>);
    await actionsButton();
    const user = userEvent.setup();
    await user.click(await actionsButton());
    const dialog = await chooseEdit(user);
    if (squareFeet !== null) {
      const area = within(dialog).getByRole("textbox", { name: /ft²/ });
      await user.clear(area);
      await user.type(area, squareFeet);
    }
    await user.click(within(dialog).getByRole("button", { name: "Speichern", exact: true }));
    await waitFor(() => expect(apiMocks.planUpdate).toHaveBeenCalledTimes(1));
    return apiMocks.planUpdate.mock.calls[0][1];
  };

  it("saves the free area when its shown number is typed", async () => {
    expect(await saveArea("53,82")).toMatchObject({ area_input_value: 5, area_input_unit: "M2" });
    expect(apiMocks.remainingArea).toHaveBeenCalledWith(expect.objectContaining({ bed_id: 101, exclude_plan_id: 10 }));
  });

  it("saves any other entry as typed", async () => {
    expect(await saveArea("50")).toMatchObject({ area_usage_sqm: 4.645152 });
  });

  it("saves the free area for a new plan too", async () => {
    render(
      <MemoryRouter initialEntries={["/app/planting-plans?create=true&cropId=5&bedId=101"]}>
        <UsCustomaryProject><PlantingPlans /></UsCustomaryProject>
      </MemoryRouter>,
    );
    const dialog = await screen.findByRole("dialog");
    const user = userEvent.setup();
    await user.type(within(dialog).getByRole("textbox", { name: /Pflanztermin/ }), "10.05.2026");
    await user.type(within(dialog).getByRole("textbox", { name: /ft²/ }), "53,82");
    await user.click(within(dialog).getByRole("button", { name: /Hinzufügen|Erstellen/ }));
    await waitFor(() => expect(apiMocks.planCreate).toHaveBeenCalledTimes(1));
    expect(apiMocks.planCreate.mock.calls[0][0]).toMatchObject({ area_input_value: 5, area_input_unit: "M2" });
  });

  it("keeps the rows of a duplicated plan when it takes the free area", async () => {
    apiMocks.planList.mockResolvedValue(planResponse({
      ...PLAN_BEFORE, area_usage_sqm: 5.0001, plant_count_method: "rows", row_count: 4, row_length_m: 5, row_spacing_m: 0.25, in_row_spacing_m: 0.1,
    }));
    render(<MemoryRouter><UsCustomaryProject><PlantingPlans /></UsCustomaryProject></MemoryRouter>);
    const user = userEvent.setup();
    await user.click(await actionsButton());
    await user.click(await screen.findByRole("menuitem", { name: /Duplizieren/ }));
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: /Hinzufügen|Erstellen/ }));
    await waitFor(() => expect(apiMocks.planCreate).toHaveBeenCalledTimes(1));
    const saved = apiMocks.planCreate.mock.calls[0][0];
    expect(saved).toMatchObject({
      area_input_value: 5, area_input_unit: "M2", row_count: 4, row_length_m: 5, row_spacing_m: 0.25, in_row_spacing_m: 0.1,
    });
    expect(saved).not.toHaveProperty("area_usage_sqm");
  });

  it("keeps the stored area without an edit", async () => {
    expect(await saveArea(null)).toMatchObject({ area_input_value: 3, area_input_unit: "M2" });
    expect(apiMocks.remainingArea).not.toHaveBeenCalled();
  });
});
