/**
 * Another crop or growing method updates the open row at once (#3227): dates, plant
 * count or area, and planning type. Uses the real MUI DataGrid, as
 * PlantingPlans.harvestStart.test.tsx does, because editors, locks and focus are
 * the grid's own.
 */
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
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



const method = (values: Record<string, unknown>) => ({
  harvest_duration_days: 21, propagation_duration_days: null, timing_windows: [], inherited: false, ...values,
});
const ONION = {
  id: 2, name: "Zwiebel", cultivation_types: ["direct_sowing", "pre_cultivation"],
  effective_growing_methods: [
    method({ id: 7, name: "Saatzwiebel", cultivation_type: "direct_sowing", growth_duration_days: 150,
      row_spacing_cm: 10, distance_within_row_cm: 25 }),
    method({ id: 8, name: "Jungpflanzen", cultivation_type: "pre_cultivation", growth_duration_days: 100,
      propagation_duration_days: 50, row_spacing_cm: 20, distance_within_row_cm: 25 }),
    method({ id: 9, name: "Breit", cultivation_type: "pre_cultivation", growth_duration_days: 100,
      propagation_duration_days: 90, row_spacing_cm: 40, distance_within_row_cm: 25 }),
  ],
};
/** No spacing, no durations: nothing can be calculated for it. */
const BARE = { id: 3, name: "Ohne Angaben", cultivation_types: ["direct_sowing"] };
const ASPARAGUS = {
  id: 4, name: "Spargel", cultivation_types: ["pre_cultivation"], growth_duration_pre_cultivation_days: 60, harvest_duration_days: 30,
  propagation_duration_days: 28, plants_per_m2: 4, effective_planning_type: "perennial",
};

/** Another single-cycle crop with a growth duration, so its harvest start can be entered. */
const LEEK = { id: 5, name: "Lauch", cultivation_types: ["direct_sowing"], growth_duration_direct_sowing_days: 100 };

const PLAN = {
  id: 9, bed: 101, crop: 2, cultivation_type: "direct_sowing", growing_method: 7, planting_date: "2026-04-01",
  harvest_date: "2026-08-29", harvest_end_date: "2026-09-19", area_usage_sqm: 5, plants_count: 200,
  planning_type: "single_cycle",
};

const shown = (iso: string): string => iso.split("-").reverse().join(".");
/** The calculated harvest end is text, not an input, and drops the leading zeros. */
const shownText = (iso: string): string => iso.split("-").reverse().map(Number).join(".");
const editingCell = (field: string): HTMLElement | null =>
  document.querySelector<HTMLElement>(`.MuiDataGrid-row--editing [data-field="${field}"]`);
const inputOf = (field: string): HTMLInputElement | null =>
  editingCell(field)?.querySelector<HTMLInputElement>('input:not([type="date"]):not([aria-hidden="true"])') ?? null;
const textOf = (field: string): string => (inputOf(field)?.value ?? editingCell(field)?.textContent ?? "").replaceAll("\u200b", "");
const isHighlighted = (field: string): boolean => editingCell(field)!.classList.contains("ofp-cell-linked-highlight");

async function renderPage() {
  render(<MemoryRouter><PlantingPlans /></MemoryRouter>);
  await waitFor(() => expect(apiMocks.planList).toHaveBeenCalled());
  await waitFor(() => expect(cellOf("crop")).toBeTruthy());
}

async function startEditing(user: ReturnType<typeof userEvent.setup>, field: string) {
  await user.dblClick(cellOf(field)!);
  await waitFor(() => expect(editingCell(field)).toBeTruthy());
}

async function choose(user: ReturnType<typeof userEvent.setup>, field: string, option: RegExp) {
  // Starting the edit on a select cell opens its menu already.
  if (!screen.queryByRole("listbox")) await user.click(within(editingCell(field)!).getByRole("combobox"));
  await user.click(await screen.findByRole("option", { name: option }));
  await waitFor(() => expect(screen.queryByRole("listbox")).toBeNull());
}

const typeInto = async (user: ReturnType<typeof userEvent.setup>, field: string, value: string) => {
  await user.click(inputOf(field)!);
  await user.clear(inputOf(field)!);
  await user.type(inputOf(field)!, value);
};

const planWith = (values: Record<string, unknown>): void => {
  apiMocks.planList.mockResolvedValue({ data: { results: [{ ...PLAN, ...values }] } });
};

const savedPayload = async (): Promise<Record<string, unknown>> => {
  await waitFor(() => expect(apiMocks.planUpdate).toHaveBeenCalledTimes(1));
  return apiMocks.planUpdate.mock.calls[0][1] as Record<string, unknown>;
};

const expectValues = async (values: Record<string, string>) => {
  await waitFor(() => expect(
    Object.fromEntries(Object.keys(values).map((field) => [field, textOf(field)])),
  ).toEqual(values));
};

const YOUNG_PLANTS = /Pflanzung · Jungpflanzen/;
const BEFORE = {
  sowing_date: shown("2026-04-01"), harvest_date: shown("2026-08-29"), harvest_end_date: shownText("2026-09-19"),
};
const AFTER = {
  sowing_date: shown("2026-02-10"), planting_date: shown("2026-04-01"), harvest_date: shown("2026-07-10"),
  harvest_end_date: shownText("2026-07-31"), area_m2: "5", plants_count: "100",
};

describe("PlantingPlans updates the open row for another crop or method (#3227)", () => {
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
    apiMocks.cropList.mockResolvedValue({ data: { results: [ONION, BARE, ASPARAGUS, LEEK] } });
    planWith({});
    apiMocks.planUpdate.mockImplementation(async (_id: number, data: Record<string, unknown>) => (
      { data: { ...PLAN, ...data } }
    ));
    apiMocks.planCreate.mockImplementation(async (data: Record<string, unknown>) => (
      { data: { ...PLAN, ...data, id: 10 } }
    ));
  });

  it("shows and highlights the dates and plant count of a transplant before saving", async () => {
    const user = userEvent.setup();
    await renderPage();
    await startEditing(user, "cultivation_type");
    await choose(user, "cultivation_type", YOUNG_PLANTS);

    await expectValues(AFTER);
    await waitFor(() => expect(isHighlighted("plants_count")).toBe(true));
    for (const field of ["sowing_date", "harvest_date", "harvest_end_date"]) expect(isHighlighted(field)).toBe(true);
    for (const field of ["planting_date", "area_m2"]) expect(isHighlighted(field)).toBe(false);
    // Focusing the calculated cell keeps the calculated value.
    await user.click(inputOf("plants_count")!);
    expect(inputOf("plants_count")).toHaveValue("100");

    await user.click(document.body);
    expect(await savedPayload()).toEqual(expect.objectContaining({
      planting_date: "2026-04-01", growing_method: 8, cultivation_type: "pre_cultivation",
      area_input_value: 5, area_input_unit: "M2",
    }));
  });

  it("restores every value with Escape", async () => {
    const user = userEvent.setup();
    await renderPage();
    await startEditing(user, "cultivation_type");
    await choose(user, "cultivation_type", YOUNG_PLANTS);
    await expectValues(AFTER);

    await user.keyboard("{Escape}");
    await waitFor(() => expect(editingCell("cultivation_type")).toBeNull());
    expect(cellOf("sowing_date")).toHaveTextContent(shownText("2026-04-01"));
    expect(cellOf("harvest_date")).toHaveTextContent(shownText("2026-08-29"));
    expect(cellOf("harvest_end_date")).toHaveTextContent(shownText("2026-09-19"));
    expect(cellOf("plants_count")).toHaveTextContent("≈ 200");
    expect(cellOf("area_m2")).toHaveTextContent("5");
    expect(apiMocks.planUpdate).not.toHaveBeenCalled();
  });

  it("goes back to direct sowing", async () => {
    planWith({ cultivation_type: "pre_cultivation", growing_method: 8, plants_count: 100,
      harvest_date: "2026-07-10", harvest_end_date: "2026-07-31" });
    const user = userEvent.setup();
    await renderPage();
    await startEditing(user, "cultivation_type");
    await choose(user, "cultivation_type", /Direktsaat · Saatzwiebel/);

    await expectValues({ ...BEFORE, plants_count: "200", area_m2: "5" });
  });

  it("shows no sowing date for bought-in plants", async () => {
    const user = userEvent.setup();
    await renderPage();
    await startEditing(user, "cultivation_type");
    await choose(user, "cultivation_type", /Zukauf · Jungpflanzen/);

    await expectValues({ sowing_date: "—", harvest_date: AFTER.harvest_date, plants_count: "100" });
    expect(inputOf("sowing_date")).toBeNull();
  });

  it("keeps a plant count entered last and calculates the area", async () => {
    const user = userEvent.setup();
    await renderPage();
    await startEditing(user, "plants_count");
    await typeInto(user, "plants_count", "60");
    await expectValues({ area_m2: "1,5" });
    await choose(user, "cultivation_type", YOUNG_PLANTS);

    await expectValues({ plants_count: "60", area_m2: "3" });
    await waitFor(() => expect(isHighlighted("area_m2")).toBe(true));
    expect(isHighlighted("plants_count")).toBe(false);
    await user.click(document.body);
    expect(await savedPayload()).toEqual(expect.objectContaining({ area_input_value: 60, area_input_unit: "PLANTS" }));
  });

  it("converts a count typed after the method change with the new spacing", async () => {
    planWith({ cultivation_type: "pre_cultivation", growing_method: 8, plants_count: 100 });
    const user = userEvent.setup();
    await renderPage();
    await startEditing(user, "cultivation_type");
    // Same locks and editors, so the edit session goes on.
    await choose(user, "cultivation_type", /Pflanzung · Breit/);
    await expectValues({ plants_count: "50" });
    await typeInto(user, "plants_count", "80");

    await expectValues({ area_m2: "8", plants_count: "80" });
  });

  it("forgets a canceled plant count", async () => {
    const user = userEvent.setup();
    await renderPage();
    await startEditing(user, "plants_count");
    await typeInto(user, "plants_count", "60");
    await user.keyboard("{Escape}");
    await waitFor(() => expect(editingCell("plants_count")).toBeNull());

    await startEditing(user, "cultivation_type");
    await choose(user, "cultivation_type", YOUNG_PLANTS);
    await expectValues({ area_m2: "5", plants_count: "100" });
  });

  it("accepts a sowing date of the new method although the old one led out of the season", async () => {
    planWith({ cultivation_type: "pre_cultivation", growing_method: 8, planting_date: "2026-02-15" });
    const user = userEvent.setup();
    await renderPage();
    await startEditing(user, "cultivation_type");
    await choose(user, "cultivation_type", /Pflanzung · Breit/);

    await expectValues({ sowing_date: shown("2025-11-17"), planting_date: shown("2026-02-15") });
    await user.click(document.body);
    expect(await savedPayload()).toEqual(expect.objectContaining({ growing_method: 9, planting_date: "2026-02-15" }));
  });

  it("invents no date or count for a crop without spacing and growth duration", async () => {
    const user = userEvent.setup();
    await renderPage();
    await startEditing(user, "crop");
    await choose(user, "crop", /Ohne Angaben/);

    await expectValues({ harvest_date: "—", harvest_end_date: "—", area_m2: "5", plants_count: "" });
    expect(inputOf("harvest_date")).toBeNull();
  });

  it("leaves the area empty and reports the missing spacing for a count entered last", async () => {
    const user = userEvent.setup();
    await renderPage();
    await startEditing(user, "plants_count");
    await typeInto(user, "plants_count", "60");
    await choose(user, "crop", /Ohne Angaben/);

    await expectValues({ area_m2: "", plants_count: "60" });
    await user.click(inputOf("plants_count")!);
    await user.click(document.body);
    expect(await savedPayload()).toEqual(expect.objectContaining({ area_input_value: 60, area_input_unit: "PLANTS" }));
  });

  it("shows the crop's default planning type and drops a picked one with the crop", async () => {
    const user = userEvent.setup();
    await renderPage();
    await startEditing(user, "crop");
    await choose(user, "crop", /Spargel/);
    await expectValues({ planning_type: "Dauerkultur" });

    await choose(user, "planning_type", /Satzkultur/);
    await expectValues({ planning_type: "Satzkultur" });
    await choose(user, "crop", /Zwiebel/);
    await expectValues({ planning_type: "Satzkultur" });
    await choose(user, "crop", /Spargel/);

    await expectValues({ planning_type: "Dauerkultur", harvest_date: "—" });
  });

  it("saves a type picked for the new crop, even the one the plan had before", async () => {
    const user = userEvent.setup();
    await renderPage();
    await startEditing(user, "crop");
    await choose(user, "crop", /Spargel/);
    await expectValues({ planning_type: "Dauerkultur" });
    await choose(user, "planning_type", /Satzkultur/);
    await user.click(document.body);

    expect(await savedPayload()).toEqual(expect.objectContaining({ crop: 4, planning_type: "single_cycle" }));
  });

  // A stored type that is not the crop's default; A -> B -> A must show what saving keeps.
  it.each([
    ["the dates lock anew", /Lauch/],
    ["no date lock changes", /Ohne Angaben/],
  ])("shows the saved plan's type again for its crop, when %s", async (_name, other) => {
    planWith({ planning_type: "perennial" });
    const user = userEvent.setup();
    await renderPage();
    await startEditing(user, "crop");
    await choose(user, "crop", other);
    await expectValues({ planning_type: "Satzkultur" });
    await choose(user, "crop", /Zwiebel/);

    await expectValues({ planning_type: "Dauerkultur" });
    // Something to save even where the round trip leaves the row as it was.
    await typeInto(user, "plants_count", "80");
    await user.click(document.body);
    expect(await savedPayload()).toEqual(expect.objectContaining({ crop: 2, planning_type: "perennial" }));
  });

  it("drops a type picked for the saved crop once the crop changes, also after returning", async () => {
    const user = userEvent.setup();
    await renderPage();
    await startEditing(user, "planning_type");
    // A perennial locks the harvest start, so the edit session starts again with the pick in the row.
    await choose(user, "planning_type", /Dauerkultur/);
    await expectValues({ planning_type: "Dauerkultur" });
    await choose(user, "crop", /Lauch/);
    await expectValues({ planning_type: "Satzkultur" });
    await choose(user, "crop", /Zwiebel/);

    await expectValues({ planning_type: "Satzkultur" });
    await typeInto(user, "plants_count", "80");
    await user.click(document.body);
    expect(await savedPayload()).toEqual(expect.objectContaining({ crop: 2, planning_type: "single_cycle" }));
  });

  it("restores the saved plan with Escape after another crop and back", async () => {
    planWith({ planning_type: "perennial" });
    const user = userEvent.setup();
    await renderPage();
    await startEditing(user, "crop");
    await choose(user, "crop", /Lauch/);
    await expectValues({ planning_type: "Satzkultur" });
    await choose(user, "crop", /Zwiebel/);
    await user.keyboard("{Escape}");

    await waitFor(() => expect(editingCell("crop")).toBeNull());
    expect(cellOf("planning_type")).toHaveTextContent("Dauerkultur");
    expect(cellOf("crop")).toHaveTextContent("Zwiebel");
    expect(apiMocks.planUpdate).not.toHaveBeenCalled();
  });

  it("fills a new row: planning type, then harvest dates and plant count once known", async () => {
    apiMocks.planList.mockResolvedValue({ data: { results: [] } });
    const user = userEvent.setup();
    render(<MemoryRouter initialEntries={["/?bedId=101"]}><PlantingPlans /></MemoryRouter>);
    await waitFor(() => expect(editingCell("crop")).toBeTruthy());
    expect(textOf("planning_type")).toBe("");
    await choose(user, "crop", /Zwiebel/);
    await expectValues({ planning_type: "Satzkultur" });

    await choose(user, "cultivation_type", YOUNG_PLANTS);
    await waitFor(() => expect(inputOf("planting_date")).toBeTruthy());
    fireEvent.change(inputOf("planting_date")!, { target: { value: "01.04.2026" } });

    await expectValues({
      sowing_date: shown("2026-02-10"), harvest_date: shown("2026-07-10"), harvest_end_date: shownText("2026-07-31"),
    });
  });
});
