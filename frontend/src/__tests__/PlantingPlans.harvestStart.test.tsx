/**
 * Planning from the harvest start (#3212): the entered date moves the planting and
 * sowing dates. Uses the real MUI DataGrid, as PlantingPlans.directSowing.test.tsx
 * does, because editors, locks and focus are the grid's own.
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



const LETTUCE = {
  id: 2, name: "Salat", plants_per_m2: 10, propagation_duration_days: 28, growth_duration_pre_cultivation_days: 60,
  harvest_duration_days: 14, cultivation_types: ["pre_cultivation", "direct_sowing"],
  effective_growing_methods: [{
    id: 7, name: "Lang", cultivation_type: "pre_cultivation", growth_duration_days: 90, harvest_duration_days: 20,
    propagation_duration_days: 40, row_spacing_cm: null, distance_within_row_cm: null, timing_windows: [], inherited: false,
  }],
};
const UNTIMED = { id: 3, name: "Ohne Zeiten", plants_per_m2: 10, cultivation_types: ["pre_cultivation"] };
const SLOW = { ...LETTUCE, id: 4, name: "Zuckerhut", growth_duration_pre_cultivation_days: 80, effective_growing_methods: [] };

const PLAN = {
  id: 9, bed: 101, crop: 2, cultivation_type: "pre_cultivation", growing_method: null, planting_date: "2026-04-10",
  harvest_date: "2026-06-09", harvest_end_date: "2026-06-23", area_usage_sqm: 3,
};

const shown = (iso: string): string => new Date(`${iso}T00:00:00`).toLocaleDateString("de-DE");
const editingCell = (field: string): HTMLElement | null =>
  document.querySelector<HTMLElement>(`.MuiDataGrid-row--editing [data-field="${field}"]`);
const inputOf = (field: string): HTMLInputElement | null =>
  editingCell(field)?.querySelector<HTMLInputElement>('input:not([type="date"])') ?? null;
const enterDate = (field: string, value: string): void => {
  fireEvent.change(inputOf(field)!, { target: { value } });
};
const isHighlighted = (field: string): boolean => editingCell(field)!.classList.contains("ofp-cell-linked-highlight");

async function renderPage(entry = "/") {
  render(<MemoryRouter initialEntries={[entry]}><PlantingPlans /></MemoryRouter>);
  await waitFor(() => expect(apiMocks.planList).toHaveBeenCalled());
  await waitFor(() => expect(cellOf("crop")).toBeTruthy());
}

async function startEditing(user: ReturnType<typeof userEvent.setup>, field: string) {
  await user.dblClick(cellOf(field)!);
  await waitFor(() => expect(inputOf(field)).toBeTruthy());
}

async function choose(user: ReturnType<typeof userEvent.setup>, field: string, option: RegExp) {
  await user.click(within(editingCell(field)!).getByRole("combobox"));
  await user.click(await screen.findByRole("option", { name: option }));
}

const planWith = (values: Record<string, unknown>): void => {
  apiMocks.planList.mockResolvedValue({ data: { results: [{ ...PLAN, ...values }] } });
};

const expectSaved = async (values: Record<string, unknown>) => {
  await waitFor(() => expect(apiMocks.planUpdate).toHaveBeenCalledTimes(1));
  const [id, payload] = apiMocks.planUpdate.mock.calls[0];
  expect(id).toBe(9);
  expect(payload).toEqual(expect.objectContaining(values));
  // The plan stores a planting date, never a fixed harvest (#3212).
  for (const field of ["harvest_date", "harvest_end_date", "planned_harvest_start_date", "planned_harvest_end_date"]) {
    expect(payload).not.toHaveProperty(field);
  }
};

describe("PlantingPlans plans from the harvest start (#3212)", () => {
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
    apiMocks.cropList.mockResolvedValue({ data: { results: [LETTUCE, UNTIMED, SLOW] } });
    planWith({});
    apiMocks.planUpdate.mockImplementation(async (_id: number, data: Record<string, unknown>) => (
      { data: { ...PLAN, ...data } }
    ));
    apiMocks.planCreate.mockImplementation(async (data: Record<string, unknown>) => (
      { data: { ...PLAN, ...data, id: 10 } }
    ));
  });

  it("fills in and highlights planting and sowing date, and the harvest end follows", async () => {
    const user = userEvent.setup();
    await renderPage();
    await startEditing(user, "harvest_date");
    expect(inputOf("harvest_end_date")).toBeNull();
    enterDate("harvest_date", "10.08.2026");

    await waitFor(() => expect(inputOf("planting_date")).toHaveValue("11.06.2026"));
    expect(inputOf("sowing_date")).toHaveValue("14.05.2026");
    await waitFor(() => expect(isHighlighted("planting_date")).toBe(true));
    expect(isHighlighted("sowing_date")).toBe(true);
    expect(isHighlighted("harvest_date")).toBe(false);
    expect(editingCell("harvest_end_date")?.textContent).toBe(shown("2026-08-24"));
    expect(editingCell("harvest_end_date")).toHaveAttribute("aria-readonly", "true");

    await user.keyboard("{Enter}");
    await expectSaved({ planting_date: "2026-06-11" });
  });

  it("forgets a canceled harvest start, so another crop keeps the planting date", async () => {
    const user = userEvent.setup();
    await renderPage();
    await startEditing(user, "harvest_date");
    enterDate("harvest_date", "10.08.2026");
    await waitFor(() => expect(inputOf("planting_date")).toHaveValue("11.06.2026"));
    await user.keyboard("{Escape}");
    await waitFor(() => expect(inputOf("planting_date")).toBeNull());

    await user.dblClick(cellOf("crop")!);
    await waitFor(() => expect(inputOf("planting_date")).toHaveValue("10.04.2026"));
    await choose(user, "crop", /Zuckerhut/);
    await waitFor(() => expect(inputOf("harvest_date")).toHaveValue("29.06.2026"));
    expect(inputOf("planting_date")).toHaveValue("10.04.2026");
  });

  it.each([
    ["sowing_date", "14.05.2026", "planting_date", "11.06.2026"],
    ["planting_date", "11.06.2026", "sowing_date", "14.05.2026"],
  ] as const)("moves the harvest start along with an edited %s", async (field, value, partner, partnerValue) => {
    const user = userEvent.setup();
    await renderPage();
    await startEditing(user, field);
    enterDate(field, value);

    await waitFor(() => expect(inputOf("harvest_date")).toHaveValue("10.08.2026"));
    expect(inputOf(partner)).toHaveValue(partnerValue);
    await waitFor(() => expect(isHighlighted("harvest_date")).toBe(true));
    expect(isHighlighted(partner)).toBe(true);
    await user.keyboard("{Enter}");
    await expectSaved({ planting_date: "2026-06-11" });
  });

  it("saves the date typed last when the row is left at once", async () => {
    const user = userEvent.setup();
    await renderPage();
    await startEditing(user, "planting_date");
    enterDate("planting_date", "01.05.2026");
    await waitFor(() => expect(inputOf("harvest_date")).toHaveValue("30.06.2026"));
    enterDate("harvest_date", "10.08.2026");
    await user.click(document.body);
    await expectSaved({ planting_date: "2026-06-11" });
  });

  it.each([
    ["direct sowing", { cultivation_type: "direct_sowing" }, "sowing_date", "11.06.2026", "2026-06-11", "2026-08-24"],
    ["bought-in plants", { cultivation_type: "purchased_transplant" }, "planting_date", "11.06.2026", "2026-06-11", "2026-08-24"],
    ["a growing method", { growing_method: 7 }, "planting_date", "12.05.2026", "2026-05-12", "2026-08-30"],
  ] as const)("derives the dates for %s", async (_label, values, field, value, planting, harvestEnd) => {
    planWith(values);
    const user = userEvent.setup();
    await renderPage();
    await startEditing(user, "harvest_date");
    enterDate("harvest_date", "10.08.2026");

    await waitFor(() => expect(inputOf(field)).toHaveValue(value));
    await waitFor(() => expect(editingCell("harvest_end_date")?.textContent).toBe(shown(harvestEnd)));
    await user.keyboard("{Enter}");
    await expectSaved({ planting_date: planting });
  });

  it("plans a new row from its harvest start before the first save", async () => {
    const user = userEvent.setup();
    await renderPage("/?bedId=101&cropId=2");
    await waitFor(() => expect(editingCell("cultivation_type")).toBeTruthy());
    await choose(user, "cultivation_type", /^Pflanzung · ohne/);
    await waitFor(() => expect(inputOf("harvest_date")).toBeTruthy());
    enterDate("harvest_date", "10.08.2026");
    await waitFor(() => expect(inputOf("planting_date")).toHaveValue("11.06.2026"));
    expect(inputOf("sowing_date")).toHaveValue("14.05.2026");
    await user.click(document.body);

    await waitFor(() => expect(apiMocks.planCreate).toHaveBeenCalledTimes(1));
    const payload = apiMocks.planCreate.mock.calls[0][0];
    expect(payload).toEqual(expect.objectContaining({ crop: 2, planting_date: "2026-06-11" }));
    expect(payload).not.toHaveProperty("harvest_date");
    expect(payload).not.toHaveProperty("planned_harvest_start_date");
  });

  it("restores all dates in one step with Escape", async () => {
    const user = userEvent.setup();
    await renderPage();
    await startEditing(user, "harvest_date");
    enterDate("harvest_date", "10.08.2026");
    await waitFor(() => expect(inputOf("planting_date")).toHaveValue("11.06.2026"));
    await user.keyboard("{Escape}");

    await waitFor(() => expect(document.querySelector(".MuiDataGrid-row--editing")).toBeNull());
    expect(cellOf("sowing_date")?.textContent).toBe(shown("2026-03-13"));
    expect(cellOf("planting_date")?.textContent).toBe(shown("2026-04-10"));
    expect(cellOf("harvest_date")?.textContent).toBe(shown("2026-06-09"));
    expect(cellOf("harvest_end_date")?.textContent).toBe(shown("2026-06-23"));
    expect(apiMocks.planUpdate).not.toHaveBeenCalled();
  });

  it("does not save an unreadable harvest start", async () => {
    const user = userEvent.setup();
    await renderPage();
    await startEditing(user, "harvest_date");
    enterDate("harvest_date", "10.x");
    await user.keyboard("{Enter}");
    await waitFor(() => expect(inputOf("harvest_date")).toHaveAttribute("aria-invalid", "true"));
    expect(inputOf("planting_date")).toHaveValue("10.04.2026");
    expect(apiMocks.planUpdate).not.toHaveBeenCalled();
  });

  it.each([
    ["the growth duration is missing", { crop: 3, harvest_date: null, harvest_end_date: null }, /keine Wachstumsdauer hinterlegt/],
    ["the harvest date is fixed", { harvest_date_is_explicit: true }, /Fest eingetragen\. Der Erntebeginn wandert nicht mit/],
    ["the planting is recorded", { actual_transplanting_date: "2026-04-11" }, /weil Anzucht, Aussaat oder Pflanzung schon erfasst ist/],
  ] as const)("is locked and explained when %s", async (_label, values, reason) => {
    planWith(values);
    const user = userEvent.setup();
    await renderPage();
    expect(cellOf("harvest_date")).toHaveAttribute("aria-readonly", "true");
    await user.dblClick(cellOf("harvest_date")!);
    expect(await screen.findAllByText(reason)).not.toHaveLength(0);
    expect(inputOf("harvest_date")).toBeNull();
  });

  describe("a fixed harvest date (#3371)", () => {
    const FIXED = {
      harvest_date: "2026-06-01", harvest_date_is_explicit: true,
      harvest_end_date: "2026-06-30", harvest_end_date_is_explicit: true,
    };
    const lockIcon = (field: string): HTMLElement | null =>
      within(cellOf(field)!).queryByRole("img", { name: "Fest eingetragen" });
    const answerPatch = () => apiMocks.planPatch.mockImplementation(async (_id: number, data: Record<string, unknown>) => {
      const start = "planned_harvest_start_date" in data;
      const value = start ? data.planned_harvest_start_date : data.planned_harvest_end_date;
      return { data: { ...PLAN, ...FIXED, ...(start
        ? { harvest_date: value ?? "2026-06-09", harvest_date_is_explicit: value !== null }
        : { harvest_end_date: value ?? "2026-06-15", harvest_end_date_is_explicit: value !== null }) } };
    });

    it.each([
      ["harvest_date", "planned_harvest_start_date", "2026-06-09", "2026-06-01", "Der Erntebeginn wird wieder berechnet."],
      ["harvest_end_date", "planned_harvest_end_date", "2026-06-15", "2026-06-30", "Das Ernteende wird wieder berechnet."],
    ])("calculates %s again from its locked cell and brings it back in one step", async (
      field, apiField, calculated, fixed, message,
    ) => {
      planWith(FIXED);
      answerPatch();
      const user = userEvent.setup();
      await renderPage();
      expect(lockIcon("harvest_date")).toBeInTheDocument();
      expect(lockIcon("harvest_end_date")).toBeInTheDocument();

      await user.dblClick(cellOf(field)!);
      await user.click(await screen.findByRole("button", { name: "Wieder berechnen" }));

      await waitFor(() => expect(apiMocks.planPatch).toHaveBeenCalledWith(9, { [apiField]: null }));
      await waitFor(() => expect(cellOf(field)).toHaveTextContent(shown(calculated)));
      expect(lockIcon(field)).toBeNull();
      if (field === "harvest_date") expect(cellOf(field)).not.toHaveAttribute("aria-readonly", "true");

      const snackbar = await screen.findByTestId("harvest-release-snackbar");
      expect(snackbar).toHaveTextContent(message);
      await user.click(within(snackbar).getByRole("button", { name: /^Rückgängig/ }));

      await waitFor(() => expect(apiMocks.planPatch).toHaveBeenLastCalledWith(9, { [apiField]: fixed }));
      await waitFor(() => expect(lockIcon(field)).toBeInTheDocument());
      expect(cellOf(field)).toHaveTextContent(shown(fixed));
    });

    it("marks no calculated date", async () => {
      await renderPage();
      expect(screen.queryByRole("img", { name: "Fest eingetragen" })).toBeNull();
    });

    it("stays locked after the release of a recorded planting and names that reason", async () => {
      planWith({ ...FIXED, actual_transplanting_date: "2026-04-11" });
      apiMocks.planPatch.mockResolvedValue({ data: {
        ...PLAN, actual_transplanting_date: "2026-04-11", harvest_date_is_explicit: false,
      } });
      const user = userEvent.setup();
      await renderPage();
      await user.dblClick(cellOf("harvest_date")!);
      await user.click(await screen.findByRole("button", { name: "Wieder berechnen" }));
      await waitFor(() => expect(lockIcon("harvest_date")).toBeNull());

      expect(cellOf("harvest_date")).toHaveAttribute("aria-readonly", "true");
      await user.dblClick(cellOf("harvest_date")!);
      expect(await screen.findAllByText(/weil Anzucht, Aussaat oder Pflanzung schon erfasst ist/)).not.toHaveLength(0);
      expect(screen.queryByRole("button", { name: "Wieder berechnen" })).toBeNull();
    });
  });

  it("keeps the entered harvest start with another crop and locks it without a growth duration", async () => {
    const user = userEvent.setup();
    await renderPage();
    await startEditing(user, "harvest_date");
    enterDate("harvest_date", "10.08.2026");
    await waitFor(() => expect(inputOf("planting_date")).toHaveValue("11.06.2026"));

    await choose(user, "crop", /^Zuckerhut/);
    await waitFor(() => expect(inputOf("planting_date")).toHaveValue("22.05.2026"));
    expect(inputOf("harvest_date")).toHaveValue("10.08.2026");

    await choose(user, "crop", /^Ohne Zeiten/);
    await waitFor(() => expect(inputOf("harvest_date")).toBeNull());
    expect(editingCell("harvest_date")?.textContent).toBe("—");
    expect(inputOf("planting_date")).toHaveValue("22.05.2026");
    await user.click(document.body);
    await expectSaved({ crop: 3, planting_date: "2026-05-22" });
  });

  it("moves the date of a direct sowing with another crop and keeps the entered harvest", async () => {
    planWith({ cultivation_type: "direct_sowing" });
    const user = userEvent.setup();
    await renderPage();
    await startEditing(user, "harvest_date");
    enterDate("harvest_date", "10.08.2026");
    await waitFor(() => expect(inputOf("sowing_date")).toHaveValue("11.06.2026"));

    await choose(user, "crop", /^Zuckerhut/);
    await waitFor(() => expect(inputOf("sowing_date")).toHaveValue("22.05.2026"));
    expect(inputOf("harvest_date")).toHaveValue("10.08.2026");
    expect(editingCell("harvest_end_date")?.textContent).toBe("24.8.2026");
    act(() => columns.set!({ sowing_date: false }));
    await waitFor(() => expect(inputOf("planting_date")).toHaveValue("22.05.2026"));
    await user.click(document.body);
    await expectSaved({ crop: 4, planting_date: "2026-05-22" });
  });

  it("does not fix the recalculated sowing date of another crop as propagation start", async () => {
    planWith({ planned_propagation_start_date: "2026-03-01" });
    const user = userEvent.setup();
    await renderPage();
    await startEditing(user, "planting_date");
    expect(inputOf("sowing_date")).toHaveValue("01.03.2026");
    await choose(user, "crop", /^Zuckerhut/);
    await waitFor(() => expect(inputOf("sowing_date")).toHaveValue("13.03.2026"));
    await user.click(document.body);
    await expectSaved({ crop: 4, planting_date: "2026-04-10" });
    expect(apiMocks.planUpdate.mock.calls[0][1].planned_propagation_start_date).toBeUndefined();
  });

  it("opens the harvest start once a crop with a growth duration is chosen", async () => {
    planWith({ crop: 3, harvest_date: null, harvest_end_date: null });
    const user = userEvent.setup();
    await renderPage();
    await startEditing(user, "planting_date");
    expect(inputOf("harvest_date")).toBeNull();
    await choose(user, "crop", /^Salat/);
    await waitFor(() => expect(inputOf("harvest_date")).toHaveValue("09.06.2026"));
    enterDate("harvest_date", "10.08.2026");
    await waitFor(() => expect(inputOf("planting_date")).toHaveValue("11.06.2026"));
  });

  it.each([
    ["both field dates hidden", { sowing_date: false, planting_date: false }, {}],
    ["Sowing hidden for a direct sowing", { sowing_date: false }, { cultivation_type: "direct_sowing" }],
    ["Planting hidden for a direct sowing", { planting_date: false }, { cultivation_type: "direct_sowing" }],
  ] as const)("saves the planting date with %s", async (_label, hidden, values) => {
    columns.hidden = hidden;
    planWith(values);
    const user = userEvent.setup();
    await renderPage();
    await startEditing(user, "harvest_date");
    enterDate("harvest_date", "10.08.2026");
    await user.keyboard("{Enter}");
    await expectSaved({ planting_date: "2026-06-11" });
  });

  it("recalculates the harvest start when another crop is chosen for a planned planting date", async () => {
    const user = userEvent.setup();
    await renderPage();
    await startEditing(user, "planting_date");
    await choose(user, "crop", /^Zuckerhut/);
    await waitFor(() => expect(inputOf("harvest_date")).toHaveValue("29.06.2026"));
    expect(inputOf("planting_date")).toHaveValue("10.04.2026");
  });

  describe("a growth duration meant for the other cultivation type (#3500)", () => {
    const NOTE = /Wachstumsdauer für Pflanzung berechnet\. In der Kultur fehlt die Wachstumsdauer für Direktsaat\./;
    const markedDate = (field: string) => cellOf(field)?.querySelector('[data-testid="cell-hint"]') ?? null;

    it("marks and explains the harvest start", async () => {
      planWith({ cultivation_type: "direct_sowing" });
      const user = userEvent.setup();
      await renderPage();
      expect(markedDate("harvest_date")).toHaveTextContent(shown("2026-06-09"));
      expect(markedDate("harvest_end_date")).toBeNull();
      await user.hover(markedDate("harvest_date")!);
      expect(await screen.findByRole("tooltip", {}, { timeout: 2000 })).toHaveTextContent(NOTE);
    });

    it("counts with the crop's duration for direct sowing and needs no note once it is entered", async () => {
      apiMocks.cropList.mockResolvedValue({ data: { results: [{ ...LETTUCE, growth_duration_direct_sowing_days: 75 }] } });
      const user = userEvent.setup();
      await renderPage();
      await startEditing(user, "planting_date");
      expect(inputOf("harvest_date")).toHaveValue("09.06.2026");

      await choose(user, "cultivation_type", /^Direktsaat · ohne/);
      await waitFor(() => expect(inputOf("harvest_date")).toHaveValue("24.06.2026"));
      expect(inputOf("harvest_date")).not.toHaveAccessibleDescription(NOTE);
    });

    it("marks the harvest expected from a recorded sowing in the combined view", async () => {
      planWith({
        cultivation_type: "direct_sowing", actual_sowing_date: "2026-04-15", operational_harvest_start_date: "2026-06-14",
      });
      const user = userEvent.setup();
      await renderPage();
      await user.click(screen.getByRole("button", { name: /Geplant$/ }));
      await user.click(await screen.findByRole("menuitemradio", { name: "Plan mit Ist" }));
      await waitFor(() => expect(markedDate("harvest_date")).toHaveTextContent(shown("2026-06-14")));
      await user.hover(markedDate("harvest_date")!);
      const tooltip = await screen.findByRole("tooltip", {}, { timeout: 2000 });
      expect(tooltip).toHaveTextContent(NOTE);
      expect(tooltip).toHaveTextContent(shown("2026-06-09"));
    });

    it.each([
      ["transplanting", {}],
      ["bought-in plants", { cultivation_type: "purchased_transplant" }],
      ["a plan without a cultivation type", { cultivation_type: "" }],
      ["a fixed harvest start", { cultivation_type: "direct_sowing", harvest_date_is_explicit: true }],
    ])("leaves the harvest start of %s unmarked", async (_label, values) => {
      planWith(values);
      await renderPage();
      expect(cellOf("harvest_date")).toHaveTextContent(shown("2026-06-09"));
      expect(markedDate("harvest_date")).toBeNull();
    });

    it("follows the cultivation type chosen in the open row", async () => {
      const user = userEvent.setup();
      await renderPage();
      await startEditing(user, "planting_date");
      expect(inputOf("harvest_date")).not.toHaveAccessibleDescription(NOTE);

      await choose(user, "cultivation_type", /^Direktsaat · ohne/);
      await waitFor(() => expect(inputOf("harvest_date")).toHaveAccessibleDescription(NOTE));
      expect(inputOf("harvest_date")).toHaveValue("09.06.2026");

      await choose(user, "cultivation_type", /^Pflanzung · Lang/);
      await waitFor(() => expect(inputOf("harvest_date")).not.toHaveAccessibleDescription(NOTE));
    });
  });
});
