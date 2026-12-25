import { act, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Outlet, Route, Routes } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import PlantingPlans from "../pages/PlantingPlans";
import type { RootLayoutOutletContext } from "../navigation/topbarTypes";

const apiMocks = vi.hoisted(() => ({
  cropList: vi.fn(),
  locationList: vi.fn(),
  fieldList: vi.fn(),
  bedList: vi.fn(),
  planList: vi.fn(),
}));

const gridMockState = vi.hoisted(() => ({
  addRowCalls: 0,
  lastInitialRow: undefined as Record<string, unknown> | undefined,
  onLoadStateChange: undefined as
    | ((state: { loading: boolean; dataFetched: boolean }) => void)
    | undefined,
  emitInitialRow: undefined as (() => void) | undefined,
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

vi.mock("../components/data-grid", async () => {
  const actual = await vi.importActual<typeof import("../components/data-grid")>(
    "../components/data-grid",
  );
  const React = await import("react");
  return {
    ...actual,
    EditableDataGrid: (props: {
      commandApiRef?: React.MutableRefObject<{ addRow: () => void; reload: () => Promise<void> } | null>;
      initialRow?: Record<string, unknown>;
      onLoadStateChange?: (state: { loading: boolean; dataFetched: boolean }) => void;
    }) => {
      gridMockState.lastInitialRow = props.initialRow;
      gridMockState.onLoadStateChange = props.onLoadStateChange;
      React.useEffect(() => {
        if (props.commandApiRef) {
          props.commandApiRef.current = {
            addRow: () => {
              gridMockState.addRowCalls += 1;
            },
            reload: async () => {},
          };
        }
      }, [props.commandApiRef]);
      return (
        <div
          data-testid="mock-planting-plans-grid"
          data-initial-row={props.initialRow ? JSON.stringify(props.initialRow) : ""}
        />
      );
    },
  };
});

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
    },
  };
});

describe("PlantingPlans ?create=true intent (#3033)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    gridMockState.addRowCalls = 0;
    gridMockState.lastInitialRow = undefined;
    gridMockState.onLoadStateChange = undefined;
    apiMocks.cropList.mockResolvedValue({ data: { results: [{ id: 1, name: "Salat" }] } });
    apiMocks.locationList.mockResolvedValue({ data: { results: [{ id: 1, name: "Hof" }] } });
    apiMocks.fieldList.mockResolvedValue({ data: { results: [{ id: 1, name: "Schlag A", location: 1 }] } });
    apiMocks.bedList.mockResolvedValue({ data: { results: [{ id: 7, name: "Beet 7", field: 1 }] } });
    apiMocks.planList.mockResolvedValue({ data: { results: [] } });
  });

  function renderAt(entry: string) {
    const outletContext = {
      setTopbarContextActions: vi.fn(),
      setTopbarTitleActions: vi.fn(),
      activeSeasonYear: 2026,
      activeSeason: { id: 1, start_date: "2026-01-01", end_date: "2026-12-31", label: "2026" },
      activeSeasonLoading: false,
      activeSeasonLoaded: true,
      hasSeasons: true,
      requestSeasonCreation: vi.fn(),
      notifications: {} as RootLayoutOutletContext["notifications"],
    } satisfies RootLayoutOutletContext;

    return render(
      <MemoryRouter initialEntries={[entry]}>
        <Routes>
          <Route element={<Outlet context={outletContext} />}>
            <Route path="/app/planting-plans" element={<PlantingPlans />} />
          </Route>
        </Routes>
      </MemoryRouter>,
    );
  }

  it("waits until plans finish loading before opening exactly one new row for ?create=true", async () => {
    renderAt("/app/planting-plans?create=true");
    await screen.findByTestId("mock-planting-plans-grid");

    // Still loading: must not call addRow yet.
    expect(gridMockState.addRowCalls).toBe(0);

    await act(async () => {
      gridMockState.onLoadStateChange?.({ loading: false, dataFetched: true });
    });

    await waitFor(() => expect(gridMockState.addRowCalls).toBe(1));
  });

  it("does not open a duplicate empty row for ?create=true&bedId=7 on desktop", async () => {
    renderAt("/app/planting-plans?create=true&bedId=7");
    await screen.findByTestId("mock-planting-plans-grid");

    await act(async () => {
      gridMockState.onLoadStateChange?.({ loading: false, dataFetched: true });
    });

    await waitFor(() => {
      expect(gridMockState.lastInitialRow).toEqual({ bed: 7 });
    });
    expect(gridMockState.addRowCalls).toBe(0);
  });
});
