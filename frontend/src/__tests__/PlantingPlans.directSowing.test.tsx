/**
 * A direct sowing has one date: which column shows and takes it (#3208). Uses
 * the real MUI DataGrid, as PlantingPlans.coupledFieldsLiveLink.test.tsx does,
 * because editors, locks and focus are the grid's own.
 */
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import PlantingPlans from "../pages/PlantingPlans";

const apiMocks = vi.hoisted(() => ({
  cropList: vi.fn(),
  locationList: vi.fn(),
  fieldList: vi.fn(),
  bedList: vi.fn(),
  planList: vi.fn(),
  planUpdate: vi.fn(),
  planCreate: vi.fn(),
  planPatch: vi.fn(),
}));

const columns = vi.hoisted(() => ({
  hidden: {} as Record<string, boolean>,
  set: null as null | ((model: Record<string, boolean>) => void),
}));

vi.mock("../hooks/useColumnVisibility", async () => {
  const { useState } = await vi.importActual<typeof import("react")>("react");
  return {
    useColumnVisibility: () => {
      const [model, setModel] = useState<Record<string, boolean>>(columns.hidden);
      columns.set = setModel;
      return { columnVisibilityModel: model, setColumnVisibilityModel: setModel };
    },
  };
});

vi.mock("../hooks/useProjectRequirement", () => ({
  useProjectRequirement: () => ({
    shouldShowProjectRequiredState: false,
    missingProjectReason: null,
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
      update: apiMocks.planUpdate,
      create: apiMocks.planCreate,
      patch: apiMocks.planPatch,
    },
  };
});

// jsdom reports every element as 0x0, which leaves the grid's virtualized
// viewport without a single rendered row.
const GRID_VIEWPORT_SIZE: ReadonlyArray<readonly [string, number]> = [
  ["clientWidth", 3000],
  ["clientHeight", 900],
  ["offsetWidth", 3000],
  ["offsetHeight", 900],
];

const cellOf = (field: string): HTMLElement | null =>
  document.querySelector<HTMLElement>(`.MuiDataGrid-row [data-field="${field}"]`);


const DIRECT_EXPLANATION = "Direktsaat: Das Datum steht unter „Aussaat“.";
const SOWING = new Date(2026, 3, 10).toLocaleDateString("de-DE");

const DIRECT_PLAN = {
  id: 9, bed: 101, crop: 2, cultivation_type: "direct_sowing", planting_date: "2026-04-10",
  harvest_date: "2026-06-20", area_usage_sqm: 3,
};

const showColumns = (hidden: Record<string, boolean>): void => {
  act(() => columns.set!(hidden));
};

const inputOf = (field: string): HTMLInputElement | null =>
  cellOf(field)?.querySelector<HTMLInputElement>('input:not([type="date"])') ?? null;
const enterDate = (field: string, value: string): void => {
  fireEvent.change(inputOf(field)!, { target: { value } });
};

async function renderPage(entry = "/") {
  render(<MemoryRouter initialEntries={[entry]}><PlantingPlans /></MemoryRouter>);
  await waitFor(() => expect(apiMocks.planList).toHaveBeenCalled());
  await waitFor(() => expect(cellOf("crop")).toBeTruthy());
}

async function chooseDateMode(user: ReturnType<typeof userEvent.setup>, mode: string) {
  await user.click(screen.getByRole("button", { name: /^Terminansicht / }));
  await user.click(screen.getByRole("menuitemradio", { name: mode, exact: true }));
}

async function startEditing(user: ReturnType<typeof userEvent.setup>, field: string) {
  await user.dblClick(cellOf(field)!);
  await waitFor(() => expect(inputOf(field)).toBeTruthy());
}

const savedWith = async (values: Record<string, unknown>) => {
  await waitFor(() => expect(apiMocks.planUpdate).toHaveBeenCalled());
  expect(apiMocks.planUpdate).toHaveBeenLastCalledWith(9, expect.objectContaining(values));
};

describe("PlantingPlans direct sowing shows its date once (#3208)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    columns.hidden = {};
    for (const [property, value] of GRID_VIEWPORT_SIZE) {
      Object.defineProperty(HTMLElement.prototype, property, { configurable: true, get: () => value });
    }
    apiMocks.locationList.mockResolvedValue({ data: { results: [{ id: 1, name: "Hof" }] } });
    apiMocks.fieldList.mockResolvedValue({ data: { results: [{ id: 11, name: "Parzelle 1", location: 1 }] } });
    apiMocks.bedList.mockResolvedValue({ data: { results: [{ id: 101, name: "Beet A", field: 11, area_sqm: 20 }] } });
    apiMocks.cropList.mockResolvedValue({
      data: {
        results: [{
          id: 2, name: "Möhre", plants_per_m2: 10, propagation_duration_days: 20,
          cultivation_types: ["direct_sowing", "pre_cultivation"],
        }],
      },
    });
    apiMocks.planList.mockResolvedValue({ data: { results: [DIRECT_PLAN] } });
    apiMocks.planUpdate.mockImplementation(async (_id: number, data: Record<string, unknown>) => (
      { data: { ...DIRECT_PLAN, ...data } }
    ));
    apiMocks.planPatch.mockImplementation(async (_id: number, data: Record<string, unknown>) => ({ data }));
    apiMocks.planCreate.mockImplementation(async (data: Record<string, unknown>) => (
      { data: { ...DIRECT_PLAN, ...data, id: 10 } }
    ));
  });

  it("shows the date under Sowing and a locked, explained dash under Planting", async () => {
    const user = userEvent.setup();
    await renderPage();

    expect(cellOf("sowing_date")?.textContent).toBe(SOWING);
    expect(cellOf("planting_date")?.textContent).toBe("—");
    expect(cellOf("planting_date")).toHaveAttribute("aria-readonly", "true");

    await user.dblClick(cellOf("planting_date")!);
    expect(await screen.findAllByText(DIRECT_EXPLANATION)).not.toHaveLength(0);
    expect(inputOf("planting_date")).toBeNull();
  });

  it("leaves both cells of a row without a cultivation type as they are", async () => {
    apiMocks.planList.mockResolvedValue({ data: { results: [{ ...DIRECT_PLAN, cultivation_type: "" }] } });
    await renderPage();

    expect(cellOf("planting_date")?.textContent).toBe(SOWING);
    expect(cellOf("planting_date")).not.toHaveAttribute("aria-readonly", "true");
  });

  it("moves the date to Planting, editable, while Sowing is hidden and back afterwards", async () => {
    const user = userEvent.setup();
    await renderPage();

    showColumns({ sowing_date: false });
    await waitFor(() => expect(cellOf("planting_date")?.textContent).toBe(SOWING));
    await startEditing(user, "planting_date");
    enterDate("planting_date", "12.04.2026");
    await user.keyboard("{Enter}");
    await savedWith({ planting_date: "2026-04-12" });

    showColumns({});
    await waitFor(() => expect(cellOf("sowing_date")?.textContent)
      .toBe(new Date(2026, 3, 12).toLocaleDateString("de-DE")));
    expect(cellOf("planting_date")?.textContent).toBe("—");
  });

  it("saves the date entered under Sowing and keeps the dash", async () => {
    const user = userEvent.setup();
    await renderPage();
    await startEditing(user, "sowing_date");
    enterDate("sowing_date", "15.04.2026");
    expect(cellOf("planting_date")?.textContent).toBe("—");
    await user.keyboard("{Enter}");
    await savedWith({ planting_date: "2026-04-15" });
  });

  it.each([
    ["Planting only, then Sowing shown", { sowing_date: false }, "planting_date", {}, "sowing_date"],
    ["both, then Sowing hidden", {}, "sowing_date", { sowing_date: false }, "planting_date"],
    ["both, then Planting hidden", {}, "sowing_date", { planting_date: false }, "sowing_date"],
  ] as const)("keeps an open row editable when columns change: %s", async (_name, before, first, after, second) => {
    columns.hidden = before;
    const user = userEvent.setup();
    await renderPage();
    await startEditing(user, first);
    enterDate(first, "14.04.2026");

    showColumns(after);
    await waitFor(() => expect(inputOf(second)).toHaveValue("14.04.2026"));
    enterDate(second, "16.04.2026");
    await user.click(document.body);
    await savedWith({ planting_date: "2026-04-16" });
  });

  it("updates the cells at once when the cultivation type changes, keeping the date", async () => {
    const user = userEvent.setup();
    await renderPage();
    await startEditing(user, "sowing_date");
    enterDate("sowing_date", "25.04.2026");

    await user.click(within(cellOf("cultivation_type")!).getByRole("combobox"));
    await user.click(await screen.findByRole("option", { name: /Anzucht/ }));

    await waitFor(() => expect(inputOf("planting_date")).toHaveValue("25.04.2026"));
    expect(inputOf("sowing_date")).toHaveValue("05.04.2026");

    await user.click(within(cellOf("cultivation_type")!).getByRole("combobox"));
    await user.click(await screen.findByRole("option", { name: /Direktsaat/ }));

    await waitFor(() => expect(cellOf("planting_date")?.textContent).toBe("—"));
    await waitFor(() => expect(inputOf("sowing_date")).toHaveValue("25.04.2026"));
    await user.click(document.body);
    await savedWith({ planting_date: "2026-04-25", cultivation_type: "direct_sowing" });
  });

  it("skips the locked Planting cell on Tab", async () => {
    const user = userEvent.setup();
    await renderPage();
    await startEditing(user, "sowing_date");
    await user.keyboard("{Tab}");

    await waitFor(() => expect(document.activeElement?.closest('[role="gridcell"]')?.getAttribute("data-field"))
      .not.toBe("sowing_date"));
    expect(document.activeElement?.closest('[role="gridcell"]')?.getAttribute("data-field"))
      .not.toBe("planting_date");
  });

  it.each([
    ["sowing_date", {}, "planting_date"],
    ["planting_date", { sowing_date: false }, null],
  ] as const)("shows one timing-window warning, on %s", async (shown, hidden, other) => {
    columns.hidden = hidden;
    apiMocks.planList.mockResolvedValue({
      data: {
        results: [{
          ...DIRECT_PLAN,
          timing_window_findings: [{ kind: "direct_sowing", windows: [{ unit: "month", start: 5, end: 6 }] }],
        }],
      },
    });
    await renderPage();

    await waitFor(() => expect(screen.getAllByTestId("timing-window-warning-icon")).toHaveLength(1));
    expect(cellOf(shown)).toContainElement(screen.getByTestId("timing-window-warning-icon"));
    if (other) expect(cellOf(other)?.textContent).toBe("—");
  });

  it.each([
    ["sowing_date", {}],
    ["planting_date", { sowing_date: false }],
  ] as const)("marks a rejected planting date on the visible %s cell", async (field, hidden) => {
    columns.hidden = hidden;
    apiMocks.planUpdate.mockRejectedValue({
      isAxiosError: true,
      response: {
        status: 400,
        data: {
          code: "validation_error",
          field_errors: { planting_date: [{ code: "planting_date_outside_season", message: "Outside." }] },
        },
      },
    });
    const user = userEvent.setup();
    await renderPage();
    await startEditing(user, field);
    enterDate(field, "15.04.2026");
    await user.keyboard("{Enter}");

    await waitFor(() => expect(cellOf(field)).toHaveClass("ofp-cell-save-error"));
    expect(inputOf(field)).toHaveAttribute("aria-invalid", "true");
  });

  it.each([
    ["Tatsächlich", "sowing_date", {}],
    ["Plan mit Ist", "sowing_date", {}],
    ["Tatsächlich", "sowing_date", { planting_date: false }],
    ["Tatsächlich", "planting_date", { sowing_date: false }],
  ] as const)("takes a new row's field start in %s under %s (hidden: %o)", async (mode, field, hidden) => {
    columns.hidden = hidden;
    const user = userEvent.setup();
    await renderPage("/?bedId=101&cropId=2");
    await chooseDateMode(user, mode);
    await waitFor(() => expect(document.querySelectorAll(".MuiDataGrid-row")).toHaveLength(2));
    const newCell = (name: string) => document.querySelector<HTMLElement>(
      `.MuiDataGrid-row--editing [data-field="${name}"]`,
    )!;
    await user.click(within(newCell("cultivation_type")).getByRole("combobox"));
    await user.click(await screen.findByRole("option", { name: /Direktsaat/ }));
    if (Object.keys(hidden).length === 0) {
      await waitFor(() => expect(newCell("planting_date").textContent).toBe("—"));
    }

    await user.dblClick(newCell(field));
    const input = await waitFor(() => {
      const found = newCell(field).querySelector<HTMLInputElement>('input:not([type="date"])');
      expect(found).toBeTruthy();
      return found!;
    });
    fireEvent.change(input, { target: { value: "02.04.2026" } });
    await user.keyboard("{Enter}");
    await waitFor(() => expect(newCell(field).textContent)
      .toBe(new Date(2026, 3, 2).toLocaleDateString("de-DE")));
    await user.click(document.body);

    await waitFor(() => expect(apiMocks.planCreate).toHaveBeenCalled());
    expect(apiMocks.planCreate).toHaveBeenCalledWith(expect.objectContaining({
      actual_sowing_date: "2026-04-02", planting_date: null,
    }));
  });

  it.each([
    ["sowing_date", {}],
    ["sowing_date", { planting_date: false }],
    ["planting_date", { sowing_date: false }],
  ] as const)("offers a future actual date under %s as the planned one", async (field, hidden) => {
    columns.hidden = hidden;
    const user = userEvent.setup();
    await renderPage();
    await chooseDateMode(user, "Tatsächlich");
    await user.dblClick(cellOf(field)!);
    await waitFor(() => expect(inputOf(field)).toBeTruthy());
    const nextYear = new Date().getFullYear() + 1;
    enterDate(field, `05.05.${nextYear}`);
    await user.keyboard("{Tab}");

    const offer = await screen.findByRole("button", { name: "Als Plandatum übernehmen" });
    await waitFor(() => expect(offer).toHaveFocus());
    await user.click(offer);

    await waitFor(() => expect(inputOf(field)).toHaveValue(`05.05.${nextYear}`));
    await waitFor(() => expect(cellOf(field)).toContainElement(document.activeElement as HTMLElement));
    await user.keyboard("{Enter}");
    await savedWith({ planting_date: `${nextYear}-05-05` });
  });

  it("moves a typed actual date to the column that takes the date over", async () => {
    const user = userEvent.setup();
    await renderPage();
    await chooseDateMode(user, "Tatsächlich");
    await user.dblClick(cellOf("sowing_date")!);
    await waitFor(() => expect(inputOf("sowing_date")).toBeTruthy());
    enterDate("sowing_date", "03.04.2026");

    showColumns({ sowing_date: false });
    await waitFor(() => expect(inputOf("planting_date")).toHaveValue("03.04.2026"));

    showColumns({});
    await waitFor(() => expect(inputOf("sowing_date")).toHaveValue("03.04.2026"));
    expect(cellOf("planting_date")?.textContent).toBe("—");
  });

  it("moves a typed actual start to Sowing when the plan becomes a direct sowing", async () => {
    apiMocks.planList.mockResolvedValue({
      data: { results: [{ ...DIRECT_PLAN, cultivation_type: "pre_cultivation" }] },
    });
    const user = userEvent.setup();
    await renderPage();
    await chooseDateMode(user, "Tatsächlich");
    await user.dblClick(cellOf("planting_date")!);
    await waitFor(() => expect(inputOf("planting_date")).toBeTruthy());
    enterDate("planting_date", "17.04.2026");

    await chooseDateMode(user, "Geplant");
    await user.dblClick(cellOf("cultivation_type")!);
    await user.click(await screen.findByRole("option", { name: /^Direktsaat/ }));
    await waitFor(() => expect(cellOf("planting_date")?.textContent).toBe("—"));
    await chooseDateMode(user, "Tatsächlich");

    await waitFor(() => expect(inputOf("sowing_date")).toHaveValue("17.04.2026"));
    expect(cellOf("planting_date")?.textContent).toBe("—");

    // Saving the actual date keeps the unsaved cultivation type in the open row.
    await user.click(inputOf("sowing_date")!);
    await user.keyboard("{Enter}");
    await waitFor(() => expect(apiMocks.planPatch).toHaveBeenCalledWith(9, { actual_sowing_date: "2026-04-17" }));
    await waitFor(() => expect(inputOf("sowing_date")).toBeNull());
    expect(document.querySelector(".MuiDataGrid-row--editing")).toBeTruthy();
    expect(cellOf("cultivation_type")?.textContent).toContain("Direktsaat");
  });

  it("keeps the originating season as the lock reason of a carried-over plan", async () => {
    apiMocks.planList.mockResolvedValue({
      data: { results: [{ ...DIRECT_PLAN, carried_over: true, origin_season_label: "2025" }] },
    });
    const user = userEvent.setup();
    await renderPage();

    expect(cellOf("sowing_date")?.textContent).toBe(SOWING);
    expect(cellOf("planting_date")?.textContent).toBe("—");
    await user.hover(cellOf("planting_date")!.querySelector(".ofp-full-cell-tooltip-trigger")!);
    const tooltip = await screen.findByRole("tooltip");
    expect(tooltip).toHaveTextContent(DIRECT_EXPLANATION);
    expect(tooltip).toHaveTextContent(/Saison „?2025/);

    // An edit attempt replaces the tooltip with the lock reason alone.
    await user.dblClick(cellOf("planting_date")!);
    await waitFor(() => expect(screen.queryByText(DIRECT_EXPLANATION)).toBeNull());
    expect(await screen.findByText(/Saison „?2025/)).toBeInTheDocument();
  });

  it("sorts by Planting as before", async () => {
    apiMocks.planList.mockResolvedValue({
      data: { results: [{ ...DIRECT_PLAN, id: 8, planting_date: "2026-05-01" }, DIRECT_PLAN] },
    });
    await renderPage();

    const order = () => [...document.querySelectorAll(".MuiDataGrid-row")].map(row => row.getAttribute("data-id"));
    await waitFor(() => expect(order()).toEqual(["9", "8"]));
  });
});
