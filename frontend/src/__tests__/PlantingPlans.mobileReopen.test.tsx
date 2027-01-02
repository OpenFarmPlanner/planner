import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "../i18n";
import PlantingPlans from "../pages/PlantingPlans";
import { useRegisterCreateActions } from "../commands/useCommandContext";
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
  checkBedChange: vi.fn(),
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
    plantingPlanAPI: { ...actual.plantingPlanAPI, list: apiMocks.planList, listAll: async () => (await apiMocks.planList()).data, update: apiMocks.planUpdate, create: apiMocks.planCreate, remainingArea: apiMocks.remainingArea, checkBedChange: apiMocks.checkBedChange },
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
    apiMocks.remainingArea.mockResolvedValue({
      data: {
        bed_id: 101, bed_area_sqm: 10, has_bed_area: true, area_capacity_known: true,
        overlapping_used_area_sqm: 0, remaining_area_sqm: 10, unallocated_measured_area_sqm: 10,
        start_date: "2026-05-10", end_date: "2026-07-01", harvest_start_date: null, succession_limit: null,
      },
    });
  });
  afterEach(() => restoreViewport());

  it.each([
    ["de", "Notizen und Fotos – Rhabarber (Frambozen)"],
    ["fr", "Notes et photos – Rhabarber (Frambozen)"],
  ])("names the plan in the %s title of the notes dialog opened from the list (#3449)", async (language, title) => {
    apiMocks.cropList.mockResolvedValue({ data: { results: [{ id: 5, name: "Rhabarber", variety: "Frambozen" }] } });
    await i18n.changeLanguage(language);
    try {
      render(<MemoryRouter><PlantingPlans /></MemoryRouter>);
      const user = userEvent.setup();
      await user.click(await screen.findByRole("button", { name: i18n.t("plantingPlans:mobile.showDetails") }));
      await user.click(await screen.findByRole("button", { name: i18n.t("plantingPlans:mobile.notesPhotosAria") }));
      expect(await screen.findByRole("heading", { name: title })).toBeInTheDocument();
    } finally {
      await i18n.changeLanguage("de");
    }
  });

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

  describe("moving a plan placed in Graphic to another bed (#3505)", () => {
    const PLACED = { ...PLAN_BEFORE, layout: { kind: "rows", x_m: 0, y_m: 0, width_m: 1, length_m: 2 } };

    beforeEach(() => {
      apiMocks.bedList.mockResolvedValue({
        data: { results: [
          { id: 101, name: "Beet 1", field: 11, field_name: "Nordfeld", area_sqm: 10 },
          { id: 102, name: "Beet 2", field: 11, field_name: "Nordfeld", area_sqm: 10 },
        ] },
      });
      apiMocks.planList.mockResolvedValue({ data: { results: [PLACED] } });
      apiMocks.planUpdate.mockResolvedValue({ data: { ...PLACED, bed: 102, notes: "Geprüft" } });
    });

    const moveAndSave = async () => {
      const user = await renderMobile();
      await user.click(await actionsButton());
      const dialog = await chooseEdit(user);
      await user.type(within(dialog).getByRole("textbox", { name: /Notizen/ }), "Geprüft");
      await user.click(within(dialog).getByRole("combobox", { name: "Beet" }));
      await user.click(await screen.findByRole("option", { name: /Beet 2/ }));
      await user.click(within(dialog).getByRole("button", { name: "Speichern", exact: true }));
      return { user, dialog };
    };
    const question = (): Promise<HTMLElement> => screen.findByRole("dialog", { name: "Ohne Platzierung verschieben?" });

    it("saves a layout that moves along without asking", async () => {
      apiMocks.checkBedChange.mockResolvedValue({ data: { code: null } });
      await moveAndSave();

      await waitFor(() => expect(apiMocks.planUpdate).toHaveBeenCalledTimes(1));
      expect(apiMocks.checkBedChange).toHaveBeenCalledWith(10, expect.objectContaining({ bed: 102 }));
      expect(apiMocks.planUpdate.mock.calls[0][1]).toMatchObject({ bed: 102, notes: "Geprüft" });
      expect(apiMocks.planUpdate.mock.calls[0][1]).not.toHaveProperty("allow_placement_removal");
      expect(apiMocks.planUpdate.mock.calls[0][1]).not.toHaveProperty("area_input_value");
      expect(screen.queryByRole("dialog", { name: "Ohne Platzierung verschieben?" })).not.toBeInTheDocument();
    });

    it("puts the old bed back on Cancel and keeps the other input", async () => {
      apiMocks.checkBedChange.mockResolvedValue({ data: { code: "layout_move_position_occupied" } });
      const { user, dialog } = await moveAndSave();

      const asked = await question();
      expect(asked).toHaveTextContent(
        "Die Platzierung kann nicht von „Beet 1“ nach „Beet 2“ mitwandern. Die Position ist dort in diesem Zeitraum belegt.",
      );
      await user.click(within(asked).getByRole("button", { name: "Abbrechen" }));

      const bedSelect = await within(dialog).findByRole("combobox", { name: "Beet" });
      await waitFor(() => expect(bedSelect).toHaveTextContent("Beet 1"));
      await waitFor(() => expect(bedSelect).toHaveFocus());
      expect(within(dialog).getByRole("textbox", { name: /Notizen/ })).toHaveValue("Geprüft");
      expect(apiMocks.planUpdate).not.toHaveBeenCalled();
    });

    it("moves without the placement once confirmed", async () => {
      apiMocks.checkBedChange.mockResolvedValue({ data: { code: "layout_move_bed_too_small" } });
      const { user } = await moveAndSave();

      await user.click(within(await question()).getByRole("button", { name: "Ohne Platzierung verschieben" }));

      await waitFor(() => expect(apiMocks.planUpdate).toHaveBeenCalledTimes(1));
      expect(apiMocks.planUpdate.mock.calls[0][1]).toMatchObject({
        bed: 102, notes: "Geprüft", allow_placement_removal: true,
      });
    });
  });

  it.each([
    ["actual sowing date", "direct_sowing", { actual_sowing_date: "2026-05-10" }, "Aussaattermin"],
    ["actual planting date", "pre_cultivation", { actual_transplanting_date: "2026-05-10" }, "Pflanztermin"],
  ])("saves a note of a plan with only an %s and adds no planned date (#3486)", async (_case, cultivation, actual, field) => {
    const plan = { ...PLAN_BEFORE, cultivation_type: cultivation, planting_date: null, harvest_date: null, ...actual };
    apiMocks.planList.mockResolvedValue({ data: { results: [plan] } });
    apiMocks.planUpdate.mockResolvedValue({ data: plan });
    const user = await renderMobile();
    await user.click(await actionsButton());
    const dialog = await chooseEdit(user);
    expect(within(dialog).getByRole("textbox", { name: field })).toHaveValue("");

    await user.type(within(dialog).getByRole("textbox", { name: /Notizen/ }), "Mulch");
    await user.click(within(dialog).getByRole("button", { name: "Speichern", exact: true }));

    await waitFor(() => expect(apiMocks.planUpdate).toHaveBeenCalledTimes(1));
    const sent = apiMocks.planUpdate.mock.calls[0][1];
    expect(sent).toMatchObject({ notes: "Mulch" });
    expect(sent.planting_date).toBeUndefined();
    expect(Object.keys(sent).filter((key) => key.startsWith("actual_"))).toEqual([]);
  });

  it("still asks a plan with a planned date for one (#3486)", async () => {
    apiMocks.planList.mockResolvedValue({
      data: { results: [{ ...PLAN_BEFORE, actual_sowing_date: "2026-05-12" }] },
    });
    const user = await renderMobile();
    await user.click(await actionsButton());
    const dialog = await chooseEdit(user);
    await user.clear(plantingDateOf(dialog));
    await user.click(within(dialog).getByRole("button", { name: "Speichern", exact: true }));

    expect(within(dialog).getByText("Gib einen gültigen Aussaattermin ein.")).toBeInTheDocument();
    expect(apiMocks.planUpdate).not.toHaveBeenCalled();
  });

  describe("with an unknown free area (#3468)", () => {
    const MESSAGE = /Wegen der Einzelpflanzen im Beet ist die genaue Restfläche unbekannt/;

    beforeEach(() => {
      apiMocks.bedList.mockResolvedValue({
        data: { results: [101, 102].map((id) => (
          { id, name: `Beet ${id - 100}`, field: 11, field_name: "Nordfeld", area_sqm: 10 }
        )) },
      });
      apiMocks.remainingArea.mockResolvedValue({
        data: {
          bed_id: 101, bed_area_sqm: 10, has_bed_area: true, area_capacity_known: false,
          overlapping_used_area_sqm: 0, remaining_area_sqm: 10, unallocated_measured_area_sqm: 10,
          start_date: "2026-05-10", end_date: "2026-07-01", harvest_start_date: null, succession_limit: null,
        },
      });
    });

    const originalScrollIntoView = Element.prototype.scrollIntoView;
    const scrollIntoView = vi.fn();
    beforeEach(() => { Element.prototype.scrollIntoView = scrollIntoView; });
    afterEach(() => { Element.prototype.scrollIntoView = originalScrollIntoView; });

    const areaOf = (dialog: HTMLElement) => within(dialog).getByRole("textbox", { name: /Fläche/ });
    const expectAreaError = async (dialog: HTMLElement) => {
      await waitFor(() => expect(areaOf(dialog)).toHaveFocus());
      expect(areaOf(dialog)).toHaveAttribute("aria-invalid", "true");
      expect(areaOf(dialog)).toHaveAccessibleDescription(MESSAGE);
      // The message below the field comes into view with it.
      expect(scrollIntoView.mock.contexts.at(-1)).toContainElement(within(dialog).getByText(MESSAGE));
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
      expect(apiMocks.planCreate).not.toHaveBeenCalled();
      expect(apiMocks.planUpdate).not.toHaveBeenCalled();
    };

    it.each(["", "max"])("shows it at the area field of a new plan with %j", async (area) => {
      render(<MemoryRouter initialEntries={["/app/planting-plans?cropId=5&bedId=101"]}><PlantingPlans /></MemoryRouter>);
      const user = userEvent.setup();
      const dialog = await screen.findByRole("dialog", { name: "Anbauplan hinzufügen" });
      await user.type(within(dialog).getByRole("textbox", { name: "Pflanztermin" }), "10.05.2026");
      if (area) await user.type(areaOf(dialog), area);
      await user.click(within(dialog).getByRole("button", { name: "Hinzufügen", exact: true }));
      await expectAreaError(dialog);

      // Another input leaves the error, an area or another bed removes it.
      await user.type(within(dialog).getByRole("textbox", { name: /Notizen/ }), "Mulch");
      expect(areaOf(dialog)).toHaveAttribute("aria-invalid", "true");
      await user.clear(areaOf(dialog));
      await user.type(areaOf(dialog), "2");
      expect(areaOf(dialog)).toHaveAttribute("aria-invalid", "false");

      await user.clear(areaOf(dialog));
      await user.click(within(dialog).getByRole("button", { name: "Hinzufügen", exact: true }));
      await expectAreaError(dialog);
      await user.click(within(dialog).getByRole("combobox", { name: "Beet" }));
      await user.click(screen.getByRole("option", { name: /^Nordfeld \| Beet 2/ }));
      expect(areaOf(dialog)).toHaveAttribute("aria-invalid", "false");
    });

    it("shows it at the area field of an edited plan", async () => {
      const user = await renderMobile();
      await user.click(await actionsButton());
      const dialog = await chooseEdit(user);
      await user.clear(areaOf(dialog));
      await user.type(areaOf(dialog), "max");
      await user.click(within(dialog).getByRole("button", { name: "Speichern", exact: true }));
      await expectAreaError(dialog);
    });
  });
});

describe("PlantingPlans phone form while it closes (#3576)", () => {
  // Plant rows lock the count field, so a wrongly kept state would show in the next form.
  const PLAN = {
    ...PLAN_BEFORE, plants_count: 40, plant_count_method: "rows", row_count: 4, row_length_m: 5,
    row_spacing_m: 0.25, in_row_spacing_m: 0.5,
  };
  let restoreViewport: () => void;
  beforeEach(() => {
    vi.clearAllMocks();
    apiMocks.planList.mockReset();
    apiMocks.planUpdate.mockReset();
    apiMocks.planCreate.mockReset();
    restoreViewport = withPhoneViewport();
    apiMocks.cropList.mockResolvedValue({ data: { results: [{ id: 5, name: "Salat" }] } });
    apiMocks.locationList.mockResolvedValue({ data: { results: [{ id: 1, name: "Hofgarten" }] } });
    apiMocks.fieldList.mockResolvedValue({ data: { results: [{ id: 11, name: "Nordfeld", location: 1 }] } });
    apiMocks.bedList.mockResolvedValue({
      data: { results: [{ id: 101, name: "Beet 1", field: 11, field_name: "Nordfeld", area_sqm: 10 }] },
    });
    apiMocks.planList.mockResolvedValue({ data: { results: [PLAN] } });
  });
  afterEach(() => restoreViewport());

  const openEdit = async () => {
    render(<MemoryRouter><PlantingPlans /></MemoryRouter>);
    const user = userEvent.setup();
    await user.click(await actionsButton());
    return { user, dialog: await chooseEdit(user) };
  };
  const startNewPlan = (): void => {
    const actions = vi.mocked(useRegisterCreateActions).mock.calls.at(-1)?.[1] as { handler: () => void }[];
    act(() => actions[0].handler());
  };
  // Read right after the closing action, while the exit transition still shows the form.
  const expectStillEditing = (dialog: HTMLElement): void => {
    expect(dialog).toBeInTheDocument();
    expect(dialog).toHaveAccessibleName("Anbauplan bearbeiten");
    expect(within(dialog).getByRole("button", { name: "Speichern", exact: true })).toBeInTheDocument();
    expect(plantingDateOf(dialog)).toHaveValue("10.05.2026");
  };
  const gone = (dialog: HTMLElement): Promise<void> => waitFor(() => expect(dialog).not.toBeInTheDocument());

  it("keeps title, button and content after saving and does not save again", async () => {
    let resolveSave = (): void => undefined;
    apiMocks.planUpdate.mockImplementation(() => new Promise((resolve) => {
      resolveSave = () => resolve({ data: PLAN });
    }));
    const { user, dialog } = await openEdit();
    await user.type(within(dialog).getByRole("textbox", { name: /Notizen/ }), "Mulch");
    const button = within(dialog).getByRole("button", { name: "Speichern", exact: true });
    fireEvent.click(button);
    await waitFor(() => expect(apiMocks.planUpdate).toHaveBeenCalledTimes(1));
    await act(async () => resolveSave());

    expectStillEditing(dialog);
    await act(async () => { fireEvent.click(button); });
    expect(apiMocks.planUpdate).toHaveBeenCalledTimes(1);
    expect(apiMocks.planCreate).not.toHaveBeenCalled();
    await gone(dialog);
  });

  it.each([
    ["Cancel", (dialog: HTMLElement) => fireEvent.click(within(dialog).getByRole("button", { name: "Abbrechen" }))],
    ["Escape", (dialog: HTMLElement) => fireEvent.keyDown(plantingDateOf(dialog), { key: "Escape" })],
  ])("keeps title, button and content after %s, then opens an empty new form", async (_name, close) => {
    const { dialog } = await openEdit();
    close(dialog);

    expectStillEditing(dialog);
    await gone(dialog);
    startNewPlan();
    const next = await screen.findByRole("dialog", { name: "Anbauplan hinzufügen" });
    expect(within(next).getByRole("textbox", { name: "Pflanztermin" })).toHaveValue("");
    expect(within(next).getByRole("textbox", { name: "Pflanzen (≈)" })).toBeEnabled();
    expect(within(next).getByRole("textbox", { name: "Pflanzen (≈)" })).toHaveValue("");
  });

  it("shows a new form opened before the last one is gone, and keeps it", async () => {
    const { dialog } = await openEdit();
    fireEvent.click(within(dialog).getByRole("button", { name: "Abbrechen" }));
    startNewPlan();

    const next = await screen.findByRole("dialog", { name: "Anbauplan hinzufügen" });
    // Longer than the exit transition, which must not reset the new form.
    await act(() => new Promise((resolve) => setTimeout(resolve, 400)));
    expect(next).toHaveAccessibleName("Anbauplan hinzufügen");
    expect(within(next).getByRole("button", { name: "Hinzufügen" })).toBeEnabled();
    expect(within(next).getByRole("textbox", { name: "Pflanzen (≈)" })).toBeEnabled();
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
    const saved = await saveArea(null);
    expect(saved).not.toHaveProperty("area_input_value");
    expect(saved).not.toHaveProperty("area_usage_sqm");
  });

  it("saves the exact ft² bed area when left blank on a US customary bed (#3310)", async () => {
    apiMocks.remainingArea.mockResolvedValue({
      data: {
        bed_id: 101, bed_area_sqm: 23.22576, has_bed_area: true, area_capacity_known: true,
        overlapping_used_area_sqm: 0, remaining_area_sqm: 23.22576, unallocated_measured_area_sqm: 23.22576,
        start_date: "2026-05-10", end_date: "2026-07-01", harvest_start_date: null, succession_limit: null,
      },
    });
    render(
      <MemoryRouter initialEntries={["/app/planting-plans?create=true&cropId=5&bedId=101"]}>
        <UsCustomaryProject><PlantingPlans /></UsCustomaryProject>
      </MemoryRouter>,
    );
    const dialog = await screen.findByRole("dialog");
    const user = userEvent.setup();
    await user.type(within(dialog).getByRole("textbox", { name: /Pflanztermin/ }), "10.05.2026");
    await user.click(within(dialog).getByRole("button", { name: /Hinzufügen|Erstellen/ }));
    await waitFor(() => expect(apiMocks.planCreate).toHaveBeenCalledTimes(1));
    expect(apiMocks.planCreate.mock.calls[0][0]).toMatchObject({ area_usage_sqm: 23.22576 });
  });
});

describe("PlantingPlans phone form area and bed capacity (#3310)", () => {
  const capacityResponse = (overrides: Record<string, unknown> = {}) => ({
    data: {
      bed_id: 101,
      bed_area_sqm: 10,
      has_bed_area: true,
      area_capacity_known: true,
      overlapping_used_area_sqm: 0,
      remaining_area_sqm: 10,
      unallocated_measured_area_sqm: 10,
      start_date: "2026-05-10",
      end_date: "2026-07-01",
      harvest_start_date: null,
      succession_limit: null,
      ...overrides,
    },
  });

  let restoreViewport: () => void;
  beforeEach(() => {
    vi.clearAllMocks();
    apiMocks.planList.mockReset();
    apiMocks.planUpdate.mockReset();
    apiMocks.planCreate.mockReset();
    apiMocks.remainingArea.mockReset();
    restoreViewport = withPhoneViewport();
    apiMocks.cropList.mockResolvedValue({
      data: {
        results: [
          { id: 5, name: "Salat", plants_per_m2: 10 },
          { id: 6, name: "Kürbis" },
        ],
      },
    });
    apiMocks.locationList.mockResolvedValue({ data: { results: [{ id: 1, name: "Hofgarten" }] } });
    apiMocks.fieldList.mockResolvedValue({ data: { results: [{ id: 11, name: "Nordfeld", location: 1 }] } });
    apiMocks.bedList.mockResolvedValue({
      data: { results: [{ id: 101, name: "Beet 1", field: 11, field_name: "Nordfeld", area_sqm: 10 }] },
    });
    apiMocks.planList.mockResolvedValue(planResponse({ ...PLAN_BEFORE, area_usage_sqm: 3, plants_count: 30 }));
    apiMocks.planUpdate.mockResolvedValue({ data: PLAN_BEFORE });
    apiMocks.planCreate.mockResolvedValue({ data: { ...PLAN_BEFORE, id: 11, area_usage_sqm: 10 } });
    apiMocks.remainingArea.mockResolvedValue(capacityResponse());
  });
  afterEach(() => restoreViewport());

  const openCreateForm = async (cropId = 5, bedId = 101) => {
    render(
      <MemoryRouter initialEntries={[`/app/planting-plans?create=true&cropId=${cropId}&bedId=${bedId}`]}>
        <PlantingPlans />
      </MemoryRouter>,
    );
    const dialog = await screen.findByRole("dialog", { name: "Anbauplan hinzufügen" });
    const user = userEvent.setup();
    return { dialog, user };
  };

  it("saves the full free bed area when Area is left blank on create", async () => {
    const { dialog, user } = await openCreateForm();
    await user.type(within(dialog).getByRole("textbox", { name: /Pflanztermin/ }), "10.05.2026");
    await user.click(within(dialog).getByRole("button", { name: "Hinzufügen" }));

    await waitFor(() => expect(apiMocks.planCreate).toHaveBeenCalledTimes(1));
    expect(apiMocks.planCreate.mock.calls[0][0]).toMatchObject({
      area_input_value: 10,
      area_input_unit: "M2",
    });
    expect(apiMocks.remainingArea).toHaveBeenCalledWith(expect.objectContaining({ bed_id: 101 }));
    expect(apiMocks.remainingArea.mock.calls[0][0]).not.toHaveProperty("exclude_plan_id");
    expect(await screen.findByText(/Maximal verfügbare Fläche übernommen:\s*10,00\s*m²/)).toBeInTheDocument();
  });

  it("saves the full free bed area when Area is 'max' on create", async () => {
    const { dialog, user } = await openCreateForm();
    await user.type(within(dialog).getByRole("textbox", { name: /Pflanztermin/ }), "10.05.2026");
    await user.type(within(dialog).getByRole("textbox", { name: /Fläche/ }), "max");
    await user.click(within(dialog).getByRole("button", { name: "Hinzufügen" }));

    await waitFor(() => expect(apiMocks.planCreate).toHaveBeenCalledTimes(1));
    expect(apiMocks.planCreate.mock.calls[0][0]).toMatchObject({
      area_input_value: 10,
      area_input_unit: "M2",
    });
  });

  it("takes only the free part of a partly occupied bed when Area is blank", async () => {
    apiMocks.remainingArea.mockResolvedValue(capacityResponse({
      overlapping_used_area_sqm: 6,
      remaining_area_sqm: 4,
      unallocated_measured_area_sqm: 4,
    }));
    const { dialog, user } = await openCreateForm();
    await user.type(within(dialog).getByRole("textbox", { name: /Pflanztermin/ }), "10.05.2026");
    await user.click(within(dialog).getByRole("button", { name: "Hinzufügen" }));

    await waitFor(() => expect(apiMocks.planCreate).toHaveBeenCalledTimes(1));
    expect(apiMocks.planCreate.mock.calls[0][0]).toMatchObject({
      area_input_value: 4,
      area_input_unit: "M2",
    });
  });

  it("saves the free bed area for 'max' and cleared blank Area on edit, excluding itself", async () => {
    apiMocks.remainingArea.mockResolvedValue(capacityResponse({
      overlapping_used_area_sqm: 2,
      remaining_area_sqm: 8,
      unallocated_measured_area_sqm: 8,
    }));
    render(<MemoryRouter><PlantingPlans /></MemoryRouter>);
    const user = userEvent.setup();

    await user.click(await actionsButton());
    const dialog1 = await chooseEdit(user);
    const area1 = within(dialog1).getByRole("textbox", { name: /Fläche/ });
    await user.clear(area1);
    await user.type(area1, "max");
    await user.click(within(dialog1).getByRole("button", { name: "Speichern", exact: true }));

    await waitFor(() => expect(apiMocks.planUpdate).toHaveBeenCalledTimes(1));
    expect(apiMocks.planUpdate.mock.calls[0][1]).toMatchObject({
      area_input_value: 8,
      area_input_unit: "M2",
    });
    expect(apiMocks.remainingArea).toHaveBeenCalledWith(expect.objectContaining({ bed_id: 101, exclude_plan_id: 10 }));

    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Anbauplan bearbeiten" })).not.toBeInTheDocument());

    // Clearing Area to blank (even while plants_count still holds the previous value) also uses free area.
    await user.click(await actionsButton());
    const dialog2 = await chooseEdit(user);
    const area2 = within(dialog2).getByRole("textbox", { name: /Fläche/ });
    await user.clear(area2);
    await user.click(within(dialog2).getByRole("button", { name: "Speichern", exact: true }));

    await waitFor(() => expect(apiMocks.planUpdate).toHaveBeenCalledTimes(2));
    expect(apiMocks.planUpdate.mock.calls[1][1]).toMatchObject({
      area_input_value: 8,
      area_input_unit: "M2",
    });
  });

  it("blocks saving on a full bed, shows the table's dialog, and keeps form entries on cancel or Escape", async () => {
    apiMocks.remainingArea.mockResolvedValue(capacityResponse({
      overlapping_used_area_sqm: 10,
      remaining_area_sqm: 0,
      unallocated_measured_area_sqm: 0,
    }));
    const { dialog, user } = await openCreateForm();
    await user.type(within(dialog).getByRole("textbox", { name: /Pflanztermin/ }), "10.05.2026");
    await user.type(within(dialog).getByRole("textbox", { name: /Notizen/ }), "Spätsatz");
    await user.click(within(dialog).getByRole("button", { name: "Hinzufügen" }));

    const validationDialog = await screen.findByRole("dialog", {
      name: "Für dieses Beet ist im gewählten Zeitraum keine freie Fläche verfügbar.",
    });
    expect(validationDialog).toBeInTheDocument();
    expect(within(validationDialog).getByText(/Beetfläche:\s*10,00\s*m²/)).toBeInTheDocument();
    expect(within(validationDialog).getByText(/Bereits belegt:\s*10,00\s*m²/)).toBeInTheDocument();
    expect(apiMocks.planCreate).not.toHaveBeenCalled();

    // Cancel keeps the phone form open with all user entries intact.
    await user.click(within(validationDialog).getByRole("button", { name: "Abbrechen" }));
    await waitFor(() => expect(screen.queryByRole("dialog", {
      name: "Für dieses Beet ist im gewählten Zeitraum keine freie Fläche verfügbar.",
    })).not.toBeInTheDocument());

    const formDialog = screen.getByRole("dialog", { name: "Anbauplan hinzufügen" });
    expect(within(formDialog).getByRole("textbox", { name: /Pflanztermin/ })).toHaveValue("10.05.2026");
    expect(within(formDialog).getByRole("textbox", { name: /Notizen/ })).toHaveValue("Spätsatz");

    // Same for explicit "max" + Escape dismisses only the validation dialog.
    await user.type(within(formDialog).getByRole("textbox", { name: /Fläche/ }), "max");
    await user.click(within(formDialog).getByRole("button", { name: "Hinzufügen" }));
    const secondValidation = await screen.findByRole("dialog", {
      name: "Für dieses Beet ist im gewählten Zeitraum keine freie Fläche verfügbar.",
    });
    fireEvent.keyDown(secondValidation, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog", {
      name: "Für dieses Beet ist im gewählten Zeitraum keine freie Fläche verfügbar.",
    })).not.toBeInTheDocument());
    expect(screen.getByRole("dialog", { name: "Anbauplan hinzufügen" })).toBeInTheDocument();
    expect(within(formDialog).getByRole("textbox", { name: /Fläche/ })).toHaveValue("max");
    expect(apiMocks.planCreate).not.toHaveBeenCalled();
  });

  it("offers applying remaining area when explicit area exceeds free area, and saves on confirm", async () => {
    apiMocks.remainingArea.mockResolvedValue(capacityResponse({
      overlapping_used_area_sqm: 6,
      remaining_area_sqm: 4,
      unallocated_measured_area_sqm: 4,
    }));
    const { dialog, user } = await openCreateForm();
    await user.type(within(dialog).getByRole("textbox", { name: /Pflanztermin/ }), "10.05.2026");
    await user.type(within(dialog).getByRole("textbox", { name: /Fläche/ }), "7");
    await user.click(within(dialog).getByRole("button", { name: "Hinzufügen" }));

    const validationDialog = await screen.findByRole("dialog", {
      name: "Die angegebene Fläche überschreitet die verfügbare Restfläche dieses Beets.",
    });
    expect(within(validationDialog).getByText(/Verfügbare Restfläche:\s*4,00\s*m²/)).toBeInTheDocument();
    expect(within(validationDialog).getByText(/Angefragt:\s*7,00\s*m²/)).toBeInTheDocument();
    expect(apiMocks.planCreate).not.toHaveBeenCalled();

    await user.click(within(validationDialog).getByRole("button", { name: "Restfläche übernehmen" }));

    await waitFor(() => expect(apiMocks.planCreate).toHaveBeenCalledTimes(1));
    expect(apiMocks.planCreate.mock.calls[0][0]).toMatchObject({
      area_input_value: 4,
      area_input_unit: "M2",
    });
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("offers applying bed area when explicit area exceeds total bed size", async () => {
    const { dialog, user } = await openCreateForm();
    await user.type(within(dialog).getByRole("textbox", { name: /Pflanztermin/ }), "10.05.2026");
    await user.type(within(dialog).getByRole("textbox", { name: /Fläche/ }), "15");
    await user.click(within(dialog).getByRole("button", { name: "Hinzufügen" }));

    const validationDialog = await screen.findByRole("dialog", {
      name: "Die angegebene Fläche überschreitet die Größe dieses Beets.",
    });
    await user.click(within(validationDialog).getByRole("button", { name: "Beetfläche übernehmen" }));

    await waitFor(() => expect(apiMocks.planCreate).toHaveBeenCalledTimes(1));
    expect(apiMocks.planCreate.mock.calls[0][0]).toMatchObject({
      area_input_value: 10,
      area_input_unit: "M2",
    });
  });

  it("asks for an explicit area when individual plants make remaining area unknown", async () => {
    apiMocks.remainingArea.mockResolvedValue(capacityResponse({
      area_capacity_known: false,
      overlapping_used_area_sqm: 4,
      remaining_area_sqm: null,
      unallocated_measured_area_sqm: 6,
    }));
    const { dialog, user } = await openCreateForm();
    await user.type(within(dialog).getByRole("textbox", { name: /Pflanztermin/ }), "10.05.2026");
    await user.click(within(dialog).getByRole("button", { name: "Hinzufügen" }));

    expect(await screen.findByText(/Gib eine Fläche ein.*Restfläche unbekannt/)).toBeInTheDocument();
    expect(apiMocks.planCreate).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog", { name: "Anbauplan hinzufügen" })).toBeInTheDocument();
  });

  it("saves without area on a bed without dimensions", async () => {
    apiMocks.bedList.mockResolvedValue({
      data: { results: [{ id: 101, name: "Beet ohne Maße", field: 11, field_name: "Nordfeld", area_sqm: null }] },
    });
    apiMocks.remainingArea.mockResolvedValue(capacityResponse({
      has_bed_area: false,
      bed_area_sqm: 0,
      remaining_area_sqm: null,
      unallocated_measured_area_sqm: null,
    }));
    const { dialog, user } = await openCreateForm();
    await user.type(within(dialog).getByRole("textbox", { name: /Pflanztermin/ }), "10.05.2026");
    await user.click(within(dialog).getByRole("button", { name: "Hinzufügen" }));

    await waitFor(() => expect(apiMocks.planCreate).toHaveBeenCalledTimes(1));
    expect(apiMocks.planCreate.mock.calls[0][0]).not.toHaveProperty("area_input_value");
    expect(apiMocks.planCreate.mock.calls[0][0]).not.toHaveProperty("area_usage_sqm");
  });

  it("keeps a plant-count-only entry for a crop without spacing instead of taking free bed area", async () => {
    const { dialog, user } = await openCreateForm(6, 101);
    await user.type(within(dialog).getByRole("textbox", { name: /Pflanztermin/ }), "10.05.2026");
    await user.type(within(dialog).getByRole("textbox", { name: /Pflanzen/ }), "40");
    await user.click(within(dialog).getByRole("button", { name: "Hinzufügen" }));

    await waitFor(() => expect(apiMocks.planCreate).toHaveBeenCalledTimes(1));
    expect(apiMocks.planCreate.mock.calls[0][0]).toMatchObject({
      area_input_value: 40,
      area_input_unit: "PLANTS",
    });
    expect(apiMocks.remainingArea).not.toHaveBeenCalled();
  });

  it("checks capacity when a plant count implies an area exceeding the bed", async () => {
    const { dialog, user } = await openCreateForm(5, 101);
    await user.type(within(dialog).getByRole("textbox", { name: /Pflanztermin/ }), "10.05.2026");
    await user.type(within(dialog).getByRole("textbox", { name: /Pflanzen/ }), "200");
    await user.click(within(dialog).getByRole("button", { name: "Hinzufügen" }));

    const validationDialog = await screen.findByRole("dialog", {
      name: "Die angegebene Fläche überschreitet die Größe dieses Beets.",
    });
    expect(within(validationDialog).getByText(/Angefragt:\s*20,00\s*m²/)).toBeInTheDocument();
    expect(apiMocks.planCreate).not.toHaveBeenCalled();
  });
});

describe("PlantingPlans phone edit on an overbooked bed (#3452)", () => {
  const FULL_BED_DIALOG = "Für dieses Beet ist im gewählten Zeitraum keine freie Fläche verfügbar.";
  const PLAN = { ...PLAN_BEFORE, area_usage_sqm: 10, plants_count: 100 };
  const capacity = (freeArea: number) => ({
    data: {
      bed_id: 101, bed_area_sqm: 10, has_bed_area: true, area_capacity_known: true,
      overlapping_used_area_sqm: 10 - freeArea, remaining_area_sqm: freeArea, unallocated_measured_area_sqm: freeArea,
      start_date: "2026-05-10", end_date: "2026-07-01", harvest_start_date: null, succession_limit: null,
    },
  });

  let restoreViewport: () => void;
  beforeEach(() => {
    vi.clearAllMocks();
    apiMocks.planList.mockReset();
    apiMocks.planUpdate.mockReset();
    apiMocks.remainingArea.mockReset();
    restoreViewport = withPhoneViewport();
    apiMocks.cropList.mockResolvedValue({
      data: { results: [{ id: 5, name: "Salat", plants_per_m2: 10 }, { id: 6, name: "Kürbis" }] },
    });
    apiMocks.locationList.mockResolvedValue({ data: { results: [{ id: 1, name: "Hofgarten" }] } });
    apiMocks.fieldList.mockResolvedValue({ data: { results: [{ id: 11, name: "Nordfeld", location: 1 }] } });
    apiMocks.bedList.mockResolvedValue({
      data: {
        results: [
          { id: 101, name: "Beet 1", field: 11, field_name: "Nordfeld", area_sqm: 10 },
          { id: 102, name: "Beet 2", field: 11, field_name: "Nordfeld", area_sqm: 10 },
        ],
      },
    });
    apiMocks.planList.mockResolvedValue(planResponse(PLAN));
    apiMocks.planUpdate.mockResolvedValue({ data: PLAN });
    apiMocks.remainingArea.mockResolvedValue(capacity(0));
  });
  afterEach(() => restoreViewport());

  const openEdit = async (plan: Record<string, unknown> = {}) => {
    apiMocks.planList.mockResolvedValue(planResponse({ ...PLAN, ...plan }));
    render(<MemoryRouter><PlantingPlans /></MemoryRouter>);
    const user = userEvent.setup();
    await user.click(await actionsButton());
    const dialog = await chooseEdit(user);
    const field = (name: RegExp | string) => within(dialog).getByRole("textbox", { name });
    const retype = async (name: RegExp | string, value: string) => {
      await user.clear(field(name));
      if (value) await user.type(field(name), value);
    };
    const save = () => user.click(within(dialog).getByRole("button", { name: "Speichern", exact: true }));
    return { dialog, user, field, retype, save };
  };

  const savedWithoutArea = async (): Promise<Record<string, unknown>> => {
    await waitFor(() => expect(apiMocks.planUpdate).toHaveBeenCalledTimes(1));
    const payload = apiMocks.planUpdate.mock.calls[0][1];
    expect(payload).not.toHaveProperty("area_input_value");
    expect(payload).not.toHaveProperty("area_usage_sqm");
    expect(screen.queryByRole("dialog", { name: FULL_BED_DIALOG })).not.toBeInTheDocument();
    return payload;
  };

  const expectBlocked = async (): Promise<void> => {
    expect(await screen.findByRole("dialog", { name: FULL_BED_DIALOG })).toBeInTheDocument();
    expect(apiMocks.planUpdate).not.toHaveBeenCalled();
  };

  it("saves a changed note without checking or sending the area", async () => {
    const { field, user, save } = await openEdit();
    await user.type(field(/Notizen/), "Mulch");
    await save();

    expect(await savedWithoutArea()).toMatchObject({ notes: "Mulch" });
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("shows the capacity dialog for a changed area", async () => {
    const { retype, save } = await openEdit();
    await retype(/Fläche/, "12");
    await save();

    await expectBlocked();
  });

  it("shows the capacity dialog for a changed date", async () => {
    const { retype, save } = await openEdit();
    await retype("Aussaattermin", "20.05.2026");
    await save();

    await expectBlocked();
  });

  it("treats an area written differently and a retyped date as unchanged", async () => {
    const { retype, save } = await openEdit();
    await retype(/Fläche/, "10,00");
    await retype("Aussaattermin", "10.5.2026");
    await save();

    await savedWithoutArea();
  });

  it("ignores a stored plant count that retyping the area re-estimates", async () => {
    const { field, retype, save } = await openEdit({ quantity: 101, plants_count: 101 });
    await retype(/Fläche/, "12");
    await retype(/Fläche/, "10");
    expect(field(/Pflanzen/)).toHaveValue("100");
    await save();

    await savedWithoutArea();
  });

  it("saves a note of an explicit-row plan without touching its area", async () => {
    const { field, user, save } = await openEdit({
      plant_count_method: "rows", row_count: 4, row_length_m: 5, row_spacing_m: 0.25, in_row_spacing_m: 0.1,
      row_area_is_explicit: true,
    });
    await user.type(field(/Notizen/), "Mulch");
    await save();

    expect(await savedWithoutArea()).not.toHaveProperty("row_area_is_explicit");
  });

  it("leaves a plan without an area as it is when only its note changes", async () => {
    apiMocks.remainingArea.mockResolvedValue(capacity(8));
    const { field, user, save } = await openEdit({ area_usage_sqm: null, plants_count: null });
    await user.type(field(/Notizen/), "Mulch");
    await save();

    await savedWithoutArea();
    expect(screen.queryByText(/Maximal verfügbare Fläche übernommen/)).not.toBeInTheDocument();
  });

  it("gives a plan without an area the free area on 'max'", async () => {
    apiMocks.remainingArea.mockResolvedValue(capacity(8));
    const { retype, save } = await openEdit({ area_usage_sqm: null, plants_count: null });
    await retype(/Fläche/, "max");
    await save();

    await waitFor(() => expect(apiMocks.planUpdate).toHaveBeenCalledTimes(1));
    expect(apiMocks.planUpdate.mock.calls[0][1]).toMatchObject({ area_input_value: 8, area_input_unit: "M2" });
  });

  it("gives a plan without an area the free area of another bed", async () => {
    apiMocks.remainingArea.mockResolvedValue(capacity(8));
    const { dialog, user, save } = await openEdit({ area_usage_sqm: null, plants_count: null });
    await user.click(within(dialog).getByRole("combobox", { name: "Beet" }));
    await user.click(await screen.findByRole("option", { name: /Beet 2/ }));
    await save();

    await waitFor(() => expect(apiMocks.planUpdate).toHaveBeenCalledTimes(1));
    expect(apiMocks.planUpdate.mock.calls[0][1]).toMatchObject({ bed: 102, area_input_value: 8, area_input_unit: "M2" });
  });
});
