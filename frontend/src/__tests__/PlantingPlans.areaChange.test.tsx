/**
 * Regression coverage for the inline bed picker on the
 * planting plans page. These tests render the real MUI DataGrid instead of the
 * module mock the other PlantingPlans suites use, because the bug they guard
 * lives in what the picker writes back into the grid's own edit state.
 */
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import PlantingPlans from "../pages/PlantingPlans";
import { stubDesktopViewport } from "../test-utils/appHarness";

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
    cropAPI: {
      ...actual.cropAPI,
      list: apiMocks.cropList,
      listAll: async () => (await apiMocks.cropList()).data,
    },
    locationAPI: {
      ...actual.locationAPI,
      list: apiMocks.locationList,
      listAll: async () => (await apiMocks.locationList()).data,
    },
    fieldAPI: {
      ...actual.fieldAPI,
      list: apiMocks.fieldList,
      listAll: async () => (await apiMocks.fieldList()).data,
    },
    bedAPI: {
      ...actual.bedAPI,
      list: apiMocks.bedList,
      listAll: async () => (await apiMocks.bedList()).data,
    },
    plantingPlanAPI: {
      ...actual.plantingPlanAPI,
      list: apiMocks.planList,
      listAll: async () => (await apiMocks.planList()).data,
      update: apiMocks.planUpdate,
      create: apiMocks.planCreate,
      remainingArea: apiMocks.remainingArea,
      bedSuggestions: vi.fn().mockResolvedValue({ data: { results: [] } }),
    },
  };
});

// jsdom reports every element as 0x0, which leaves the grid's virtualized
// viewport without a single rendered row.
const GRID_VIEWPORT_SIZE: ReadonlyArray<readonly [string, number]> = [
  ["clientWidth", 1400],
  ["clientHeight", 900],
  ["offsetWidth", 1400],
  ["offsetHeight", 900],
];

const cellOf = (field: string): HTMLElement | null =>
  document.querySelector<HTMLElement>(`.MuiDataGrid-row [data-field="${field}"]`);

const renderPlantingPlans = async (): Promise<void> => {
  render(<MemoryRouter><PlantingPlans /></MemoryRouter>);
  await waitFor(() => expect(apiMocks.planList).toHaveBeenCalled());
  await waitFor(() => expect(cellOf("planting_date")?.textContent).toBeTruthy());
};

const chooseBed = async (
  user: ReturnType<typeof userEvent.setup>, bed: RegExp,
): Promise<void> => {
  await screen.findByRole("combobox", { name: "Standort, Parzelle, Beet suchen" }, { timeout: 5000 });
  // A new row also offers the bed for individual plants, listed after the bed.
  await waitFor(() => expect(screen.getAllByRole("option", { name: bed })[0])
    .not.toHaveAttribute("aria-disabled", "true"));
  await user.click(screen.getAllByRole("option", { name: bed })[0]);
  await waitFor(() =>
    expect(screen.queryByRole("combobox", { name: "Standort, Parzelle, Beet suchen" })).not.toBeInTheDocument());
};

const changeGrowingAreaToBedB = async (
  user: ReturnType<typeof userEvent.setup>,
): Promise<void> => {
  await user.dblClick(cellOf("bed")!);
  await chooseBed(user, /Beet B/);
};

describe("PlantingPlans growing-area change", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    stubDesktopViewport();
    for (const [property, value] of GRID_VIEWPORT_SIZE) {
      Object.defineProperty(HTMLElement.prototype, property, {
        configurable: true,
        get: () => value,
      });
    }

    apiMocks.cropList.mockResolvedValue({
      data: { results: [{ id: 2, name: "Salat", plants_per_m2: 10 }] },
    });
    apiMocks.locationList.mockResolvedValue({ data: { results: [{ id: 1, name: "Hof" }] } });
    apiMocks.fieldList.mockResolvedValue({
      data: { results: [{ id: 11, name: "Parzelle 1", location: 1 }] },
    });
    apiMocks.bedList.mockResolvedValue({
      data: {
        results: [
          { id: 101, name: "Beet A", field: 11, area_sqm: 10 },
          { id: 102, name: "Beet B", field: 11, area_sqm: 12 },
        ],
      },
    });
    apiMocks.planList.mockResolvedValue({
      data: {
        results: [{
          id: 9,
          bed: 101,
          crop: 2,
          cultivation_type: "direct_sowing",
          planting_date: "2026-04-10",
          harvest_date: "2026-05-20",
          harvest_end_date: "2026-06-01",
          area_usage_sqm: 3,
        }],
      },
    });
    apiMocks.planUpdate.mockImplementation(async (
      _id: number,
      data: Record<string, unknown>,
    ) => ({
      data: {
        id: 9,
        bed: 102,
        crop: 2,
        cultivation_type: "direct_sowing",
        planting_date: "2026-04-10",
        harvest_date: "2026-05-20",
        harvest_end_date: "2026-06-01",
        area_usage_sqm: 3,
        ...data,
      },
    }));
  });

  it("keeps the row's dates rendered after the growing area of a saved row changed", async () => {
    const user = userEvent.setup();
    await renderPlantingPlans();
    const plantingDateBefore = cellOf("planting_date")?.textContent;

    await changeGrowingAreaToBedB(user);

    await waitFor(() => expect(apiMocks.planUpdate).toHaveBeenCalledWith(
      9,
      expect.objectContaining({ bed: 102 }),
    ));
    await waitFor(() => expect(cellOf("bed")?.textContent).toContain("Beet B"));
    expect(cellOf("planting_date")?.textContent).toBe(plantingDateBefore);
    expect(cellOf("harvest_date")?.textContent).toBe("20.5.2026");
    expect(cellOf("harvest_end_date")?.textContent).toBe("1.6.2026");
  });

  it("keeps the grid alive when the growing area of a row in edit mode changes", async () => {
    const user = userEvent.setup();
    await renderPlantingPlans();

    await user.click(screen.getByRole("button", { name: /^Terminansicht / }));
    await user.click(screen.getByRole("menuitemradio", { name: "Geplant" }));
    await user.dblClick(cellOf("crop")!);
    await waitFor(() => expect(document.querySelector(".MuiDataGrid-row--editing")).toBeTruthy());

    await changeGrowingAreaToBedB(user);

    // Before the fix the area editor wrote the row's raw ISO date strings into the
    // grid's edit state, and MUI's date column threw while rendering the open
    // editor — taking the whole page down through the error boundary.
    expect(document.querySelector(".MuiDataGrid-row--editing")).toBeTruthy();
    expect(within(cellOf("sowing_date")!).getByRole("textbox")).toHaveValue("10.04.2026");
    expect(cellOf("bed")?.textContent).toContain("Beet B");
  });
});

/** Beet B is 12 m²; a plan from April to June 2026 takes `takenSqm` of it. */
const occupyBedBInSpring = (takenSqm: number, capacityKnown = true): void => {
  apiMocks.remainingArea.mockImplementation(async ({ start_date }: { start_date: string }) => {
    const occupied = start_date >= "2026-04-01" && start_date < "2026-07-01" ? takenSqm : 0;
    return { data: {
      has_bed_area: true, bed_area_sqm: 12, overlapping_used_area_sqm: occupied,
      remaining_area_sqm: 12 - occupied, area_capacity_known: capacityKnown,
    } };
  });
};

const editingCell = (field: string): HTMLElement =>
  document.querySelector<HTMLElement>(`.MuiDataGrid-row--editing [data-field="${field}"]`)!;
const inputOf = (field: string): HTMLInputElement =>
  editingCell(field).querySelector<HTMLInputElement>('input:not([type="date"])')!;
const plantOn = (date: string): void => {
  fireEvent.change(inputOf("planting_date"), { target: { value: date } });
};
const expectAreaAndPlants = async (area: string, plants: string): Promise<void> => {
  await waitFor(() => expect(inputOf("area_m2")).toHaveValue(area));
  expect(inputOf("plants_count")).toHaveValue(plants);
};

describe("PlantingPlans suggested area of a new row", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    stubDesktopViewport();
    for (const [property, value] of [["clientWidth", 3000], ["offsetWidth", 3000],
      ["clientHeight", 900], ["offsetHeight", 900]] as const) {
      Object.defineProperty(HTMLElement.prototype, property, { configurable: true, get: () => value });
    }
    apiMocks.cropList.mockResolvedValue({ data: { results: [
      { id: 2, name: "Salat", plants_per_m2: 10, cultivation_types: ["direct_sowing"] },
    ] } });
    apiMocks.locationList.mockResolvedValue({ data: { results: [{ id: 1, name: "Hof" }] } });
    apiMocks.fieldList.mockResolvedValue({ data: { results: [{ id: 11, name: "Parzelle 1", location: 1 }] } });
    apiMocks.bedList.mockResolvedValue({ data: { results: [
      { id: 101, name: "Beet A", field: 11, area_sqm: 10 },
      { id: 102, name: "Beet B", field: 11, area_sqm: 12 },
    ] } });
    apiMocks.planList.mockResolvedValue({ data: { results: [] } });
    apiMocks.planCreate.mockImplementation(async (data: Record<string, unknown>) => ({
      data: { id: 9, ...data, area_usage_sqm: data.area_input_value },
    }));
    occupyBedBInSpring(6);
  });

  const openNewRow = async (user: ReturnType<typeof userEvent.setup>, pickBed = true): Promise<void> => {
    render(<MemoryRouter initialEntries={["/?cropId=2"]}><PlantingPlans /></MemoryRouter>);
    await waitFor(() => expect(cellOf("crop")).toBeTruthy());
    await waitFor(() => expect(inputOf("planting_date")).toBeTruthy());
    // The row is ready once its crop is named; a double click before that can be lost.
    await waitFor(() => expect(inputOf("crop").value).toContain("Salat"));
    if (pickBed) await changeGrowingAreaToBedB(user);
  };

  it("keeps the bed picker open when the new row takes its focus late (#3560)", async () => {
    let held: FrameRequestCallback[] = [];
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => held.push(callback));
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => undefined);
    const user = userEvent.setup();
    await openNewRow(user, false);
    await user.dblClick(cellOf("bed")!);
    const picker = await screen.findByRole("combobox", { name: "Standort, Parzelle, Beet suchen" });

    for (let round = 0; round < 5; round += 1) {
      const frames = held;
      held = [];
      await act(async () => {
        frames.forEach((callback) => callback(performance.now()));
        await new Promise((resolve) => window.setTimeout(resolve, 10));
      });
    }
    expect(picker).toBeInTheDocument();
    expect(picker).toHaveFocus();
  });

  it("suggests the area with its plant count and follows the period", async () => {
    const user = userEvent.setup();
    await openNewRow(user);
    await expectAreaAndPlants("12", "120");

    plantOn("10.04.2026");
    await expectAreaAndPlants("6", "60");

    plantOn("10.08.2026");
    await expectAreaAndPlants("12", "120");
  });

  it("asks the new bed when the bed is chosen after the date", async () => {
    const user = userEvent.setup();
    await openNewRow(user, false);
    plantOn("10.08.2026");
    await changeGrowingAreaToBedB(user);
    await expectAreaAndPlants("12", "120");

    await user.dblClick(editingCell("bed"));
    await chooseBed(user, /Beet A/);
    await expectAreaAndPlants("10", "100");
  });

  it.each([["area_m2", "5"], ["plants_count", "50"]])("keeps a typed %s", async (field, value) => {
    const user = userEvent.setup();
    await openNewRow(user);
    await user.click(inputOf(field));
    await user.clear(inputOf(field));
    await user.type(inputOf(field), value);

    plantOn("10.04.2026");
    await new Promise((resolve) => window.setTimeout(resolve, 100));
    await expectAreaAndPlants("5", "50");

    await user.dblClick(editingCell("bed"));
    await chooseBed(user, /Beet A/);
    await waitFor(() => expect(editingCell("bed").textContent).toContain("Beet A"));
    await expectAreaAndPlants("5", "50");
  });

  it("takes the suggested plant count away with an emptied area", async () => {
    const user = userEvent.setup();
    await openNewRow(user);
    await user.click(inputOf("area_m2"));
    await user.clear(inputOf("area_m2"));

    await waitFor(() => expect(inputOf("plants_count")).toHaveValue(""));
    plantOn("10.04.2026");
    await expectAreaAndPlants("6", "60");
  });

  it("keeps following after the area editor was only opened", async () => {
    const user = userEvent.setup();
    await openNewRow(user);
    await user.click(inputOf("area_m2"));
    await user.tab();

    plantOn("10.04.2026");
    await expectAreaAndPlants("6", "60");
  });

  it("saves the free area when Enter follows the date at once", async () => {
    const user = userEvent.setup();
    await openNewRow(user);
    plantOn("10.04.2026");
    fireEvent.keyDown(inputOf("planting_date"), { key: "Enter", code: "Enter" });

    await waitFor(() => expect(apiMocks.planCreate).toHaveBeenCalledWith(
      expect.objectContaining({ bed: 102, area_input_value: 6 }),
    ));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  /** Holds the bed's answers back; the first is the recalculation's, the second the save's. */
  const holdCapacityAnswers = (takenSqm: number): (() => void)[] => {
    const answers: (() => void)[] = [];
    apiMocks.remainingArea.mockImplementation(() => new Promise((resolve) => {
      answers.push(() => resolve({ data: {
        has_bed_area: true, bed_area_sqm: 12, overlapping_used_area_sqm: takenSqm,
        remaining_area_sqm: 12 - takenSqm, area_capacity_known: true,
        occupying_plans: [{ id: 5, crop_label: "Kohlrabi", start_date: "2026-04-01", end_date: "2026-06-30" }],
      } }));
    }));
    return answers;
  };

  /** Enter follows the date at once; the two answers then arrive in the given order. */
  const dateThenEnter = async (
    takenSqm: number, order: "recalculation" | "save", beforeEnter?: () => Promise<void>,
  ): Promise<void> => {
    const answers = holdCapacityAnswers(takenSqm);
    plantOn("10.04.2026");
    await waitFor(() => expect(answers).toHaveLength(1));
    await beforeEnter?.();
    fireEvent.keyDown(inputOf(beforeEnter ? "area_m2" : "planting_date"), { key: "Enter", code: "Enter" });
    await waitFor(() => expect(answers).toHaveLength(2));
    const [recalculation, save] = answers;
    const ordered = order === "recalculation" ? [recalculation, save] : [save, recalculation];
    for (const answer of ordered) {
      await act(async () => {
        answer();
        await new Promise((resolve) => window.setTimeout(resolve, 10));
      });
    }
  };

  it.each(["recalculation", "save"] as const)(
    "saves the suggested area as free when the %s answer arrives first (#3598)",
    async (order) => {
      const user = userEvent.setup();
      await openNewRow(user);
      await expectAreaAndPlants("12", "120");

      await dateThenEnter(6, order);

      await waitFor(() => expect(apiMocks.planCreate).toHaveBeenCalledWith(
        expect.objectContaining({ bed: 102, area_input_value: 6 }),
      ));
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    },
  );

  it.each(["recalculation", "save"] as const)(
    "still checks a typed area equal to the old suggestion when the %s answer arrives first (#3598)",
    async (order) => {
      const user = userEvent.setup();
      await openNewRow(user);
      await expectAreaAndPlants("12", "120");
      await dateThenEnter(6, order, async () => {
        await user.clear(inputOf("area_m2"));
        await user.type(inputOf("area_m2"), "12");
      });

      expect(await screen.findByRole("dialog")).toHaveTextContent(/Angefragt: 12/);
      expect(apiMocks.planCreate).not.toHaveBeenCalled();
    },
  );

  it.each(["recalculation", "save"] as const)(
    "explains a full bed after a fast Enter when the %s answer arrives first (#3598)",
    async (order) => {
      const user = userEvent.setup();
      await openNewRow(user);
      await expectAreaAndPlants("12", "120");

      await dateThenEnter(12, order);

      const dialog = await screen.findByRole("dialog");
      expect(dialog).toHaveTextContent("keine freie Fläche");
      expect(dialog).toHaveTextContent("Kohlrabi");
      expect(apiMocks.planCreate).not.toHaveBeenCalled();
    },
  );

  it.each(["", "max", "10"])("explains a full bed when saving the area %j", async (area) => {
    occupyBedBInSpring(12);
    const user = userEvent.setup();
    await openNewRow(user);
    plantOn("10.04.2026");
    await waitFor(() => expect(inputOf("area_m2")).toHaveValue(""));
    if (area) await user.type(inputOf("area_m2"), area);
    await user.click(inputOf("area_m2"));
    await user.keyboard("{Enter}");

    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent("keine freie Fläche");
    expect(dialog).toHaveTextContent(/belegt: 12/);
    await user.click(within(dialog).getByRole("button", { name: "Abbrechen" }));
    await waitFor(() => expect(inputOf("area_m2")).toHaveFocus());
    expect(inputOf("area_m2")).toHaveValue(area);
    expect(inputOf("planting_date")).toHaveValue("10.04.2026");
    expect(apiMocks.planCreate).not.toHaveBeenCalled();
  });

  it("still asks for an area on a bed with individual plants", async () => {
    occupyBedBInSpring(0, false);
    const user = userEvent.setup();
    await openNewRow(user, false);
    plantOn("10.04.2026");
    await changeGrowingAreaToBedB(user);
    await user.clear(inputOf("area_m2"));
    await user.click(inputOf("area_m2"));
    await user.keyboard("{Enter}");

    await waitFor(() => expect(apiMocks.remainingArea).toHaveBeenCalled());
    await new Promise((resolve) => window.setTimeout(resolve, 100));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(apiMocks.planCreate).not.toHaveBeenCalled();
  });
});
