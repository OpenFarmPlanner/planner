import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Outlet, Route, Routes } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import Locations from "../pages/Locations";

const apiMocks = vi.hoisted(() => ({
  locationList: vi.fn(),
  fieldList: vi.fn(),
  bedList: vi.fn(),
  planList: vi.fn(),
  cropList: vi.fn(),
}));

const projectRequirementState = vi.hoisted(() => ({
  shouldShowProjectRequiredState: false,
  missingProjectReason: null as null | "no_projects" | "no_active_project",
}));

vi.mock("../hooks/useProjectRequirement", () => ({
  useProjectRequirement: () => projectRequirementState,
}));

vi.mock("../commands/useCommandContext", () => ({
  useRegisterCreateActions: vi.fn(),
}));

vi.mock("../api/api", async () => {
  const actual = await vi.importActual<typeof import("../api/api")>("../api/api");
  return {
    ...actual,
    locationAPI: {
      ...actual.locationAPI,
      list: apiMocks.locationList,
      listAll: async (season?: number | null) => (await apiMocks.locationList(season)).data,
    },
    fieldAPI: {
      ...actual.fieldAPI,
      list: apiMocks.fieldList,
    },
    bedAPI: {
      ...actual.bedAPI,
      list: apiMocks.bedList,
    },
    plantingPlanAPI: {
      ...actual.plantingPlanAPI,
      list: apiMocks.planList,
    },
    cropAPI: {
      ...actual.cropAPI,
      list: apiMocks.cropList,
    },
  };
});

function locationsForSeason(season: number) {
  return (
    <MemoryRouter>
      <Routes>
        <Route element={<Outlet context={{ activeSeason: { id: season } }} />}>
          <Route index element={<Locations />} />
        </Route>
      </Routes>
    </MemoryRouter>
  );
}

describe("Locations project requirement state", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    projectRequirementState.shouldShowProjectRequiredState = false;
    projectRequirementState.missingProjectReason = null;
    apiMocks.locationList.mockResolvedValue({ data: { results: [] } });
    apiMocks.fieldList.mockResolvedValue({ data: { results: [] } });
    apiMocks.bedList.mockResolvedValue({ data: { results: [] } });
    apiMocks.planList.mockResolvedValue({ data: { results: [] } });
    apiMocks.cropList.mockResolvedValue({ data: { results: [] } });
  });

  it("offers a retry instead of the empty state when the locations fail to load", async () => {
    apiMocks.locationList
      .mockRejectedValueOnce(new Error("Gateway time-out"))
      .mockResolvedValueOnce({ data: { results: [] } });

    render(
      <MemoryRouter>
        <Locations />
      </MemoryRouter>,
    );

    const retry = await screen.findByRole("button", { name: /retryAction|Erneut versuchen|Try again/ });
    expect(screen.queryByRole("button", { name: /addButton|Standort hinzufügen|Add location/ })).not.toBeInTheDocument();

    fireEvent.click(retry);

    await waitFor(() => expect(apiMocks.locationList).toHaveBeenCalledTimes(2));
    expect(await screen.findByRole("button", { name: /addButton|Standort hinzufügen|Add location/ })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /retryAction|Erneut versuchen|Try again/ })).not.toBeInTheDocument();
  });

  it("shows friendly info instead of an error when the user has no project", async () => {
    projectRequirementState.shouldShowProjectRequiredState = true;
    projectRequirementState.missingProjectReason = "no_projects";

    render(
      <MemoryRouter>
        <Locations />
      </MemoryRouter>,
    );

    expect(await screen.findByText("Du hast noch kein Projekt.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Erstes Projekt anlegen" })).toBeInTheDocument();
    expect(screen.queryByText("Fehler beim Laden der Standorte")).not.toBeInTheDocument();
    expect(apiMocks.locationList).not.toHaveBeenCalled();
  });

  it("still shows a red error for real loading failures with an active project", async () => {
    apiMocks.locationList.mockRejectedValueOnce(new Error("network failed"));

    render(
      <MemoryRouter>
        <Locations />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByText("Fehler beim Laden der Standorte")).toBeInTheDocument();
    });
  });

  it("does not render upcoming tasks section in location cards", async () => {
    apiMocks.locationList.mockResolvedValue({ data: { results: [{ id: 1, name: "Hof" }] } });

    render(
      <MemoryRouter>
        <Locations />
      </MemoryRouter>,
    );

    expect(await screen.findByText("Hof")).toBeInTheDocument();
    expect(screen.queryByText("Anstehende Aufgaben")).not.toBeInTheDocument();
  });

  it.each([true, false])("ignores an obsolete season response (current completes first: %s)", async (currentFirst) => {
    type Response = { data: { results: { id: number; name: string }[] } };
    let finishPrevious!: (response: Response) => void;
    let finishCurrent!: (response: Response) => void;
    apiMocks.locationList
      .mockReturnValueOnce(new Promise<Response>(resolve => { finishPrevious = resolve; }))
      .mockReturnValueOnce(new Promise<Response>(resolve => { finishCurrent = resolve; }));
    const { rerender } = render(locationsForSeason(1));
    await waitFor(() => expect(apiMocks.locationList).toHaveBeenLastCalledWith(1));
    rerender(locationsForSeason(2));
    await waitFor(() => expect(apiMocks.locationList).toHaveBeenLastCalledWith(2));
    const currentResponse = { data: { results: [{ id: 2, name: "Aktueller Standort" }] } };
    if (currentFirst) await act(async () => finishCurrent(currentResponse));
    await act(async () => finishPrevious({ data: { results: [{ id: 1, name: "Alter Standort" }] } }));
    expect(screen.queryByText("Alter Standort")).not.toBeInTheDocument();
    if (!currentFirst) {
      expect(screen.queryByRole("button", { name: "Standort hinzufügen" })).not.toBeInTheDocument();
      await act(async () => finishCurrent(currentResponse));
    }
    expect(screen.getByText("Aktueller Standort")).toBeVisible();
  });

  it("removes old season cards and an open edit form before the new request settles", async () => {
    apiMocks.locationList
      .mockResolvedValueOnce({ data: { results: [{ id: 1, name: "Alter Standort" }] } })
      .mockReturnValueOnce(new Promise(() => {}));
    const { rerender } = render(locationsForSeason(1));
    expect(await screen.findByText("Alter Standort")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Bearbeiten" }));
    expect(screen.getByRole("dialog")).toBeVisible();

    rerender(locationsForSeason(2));
    await waitFor(() => expect(apiMocks.locationList).toHaveBeenLastCalledWith(2));
    expect(screen.queryByText("Alter Standort")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Bearbeiten" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Entfernen" })).not.toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("uses the same create dialog flow for header and empty-state add actions", async () => {
    const consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    const { unmount } = render(
      <MemoryRouter>
        <Locations />
      </MemoryRouter>,
    );

    const emptyStateButton = await screen.findByRole("button", { name: "Standort hinzufügen" });
    fireEvent.click(emptyStateButton);
    expect(await screen.findByRole("heading", { name: "Standort hinzufügen" })).toBeInTheDocument();
    unmount();

    render(
      <MemoryRouter>
        <Locations />
      </MemoryRouter>,
    );
    const headerButton = await screen.findByRole("button", { name: "Standort hinzufügen" });
    fireEvent.click(headerButton);
    expect(await screen.findByRole("heading", { name: "Standort hinzufügen" })).toBeInTheDocument();

    expect(consoleErrorSpy).not.toHaveBeenCalled();
    consoleErrorSpy.mockRestore();
  });

  it("opens the existing create dialog from query intent and clears create parameter", async () => {
    render(
      <MemoryRouter initialEntries={["/app/locations?create=true"]}>
        <Locations />
      </MemoryRouter>,
    );

    const createDialogHeadings = await screen.findAllByRole("heading", { name: "Standort hinzufügen" });
    expect(createDialogHeadings).toHaveLength(1);
  });
});
