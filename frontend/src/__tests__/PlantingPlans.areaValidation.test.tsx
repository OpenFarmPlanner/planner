import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import PlantingPlans from "../pages/PlantingPlans";
import { createDialogEditCellRequests, DialogEditCellContext } from "../components/data-grid/DialogEditCellContext";
import type { EditableDataGridCommandApi } from "../components/data-grid";
import { registerOpenContextMenu } from "../components/contextMenu/contextMenuOpenState";

const mockGridRowState = vi.hoisted(() => ({
  row: {} as Record<string, unknown>,
}));

const apiMocks = vi.hoisted(() => ({
  cropList: vi.fn(),
  locationList: vi.fn(),
  fieldList: vi.fn(),
  bedList: vi.fn(),
  planList: vi.fn(),
  remainingArea: vi.fn(),
}));

const commandApiSpies = vi.hoisted(() => ({
  addRow: vi.fn(),
  setDraftValues: vi.fn(),
  commitDraftValues: vi.fn(),
  applyDialogEditValues: vi.fn().mockResolvedValue(true),
  saveAttemptResult: vi.fn(),
  apiPayload: vi.fn(),
  gridProps: vi.fn(),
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
  const React = await vi.importActual<typeof import("react")>("react");
  const actual = await vi.importActual<typeof import("../components/data-grid")>("../components/data-grid");
  type MockGridProps = {
    api?: {
      list?: () => Promise<{ data: { results: Record<string, unknown>[] } }>;
    };
    mapToRow?: (row: Record<string, unknown>) => Record<string, unknown>;
    mapToApiData?: (row: Record<string, unknown>) => Partial<Record<string, unknown>> | Promise<Partial<Record<string, unknown>>>;
    onRowsStateChange?: (rows: Record<string, unknown>[]) => void;
    onLoadStateChange?: (state: { loading: boolean; dataFetched: boolean }) => void;
    onBeforeSaveRow?: (row: Record<string, unknown>) => boolean | Record<string, unknown> | Promise<boolean | Record<string, unknown>>;
    commandApiRef?: { current: EditableDataGridCommandApi | null };
    showDeleteAction?: boolean;
    showRowEditActions?: boolean;
    getRowActions?: (
      row: Record<string, unknown>,
      helpers: {
        duplicate: (row: Record<string, unknown>) => void;
        delete: (rowId: string | number) => void;
      },
    ) => Array<{
      id: string;
      label: string;
      color?: string;
      onClick: (
        row: Record<string, unknown>,
        helpers: {
          duplicate: (row: Record<string, unknown>) => void;
          delete: (rowId: string | number) => void;
        },
      ) => void;
    }>;
    duplicateRow?: (row: Record<string, unknown>) => Record<string, unknown>;
    getInlineRowActions?: (
      row: Record<string, unknown>,
      helpers: {
        delete: (rowId: string | number) => void;
      },
    ) => Array<{
      id: string;
      label: string;
      color?: string;
      onClick: (
        row: Record<string, unknown>,
        helpers: {
          delete: (rowId: string | number) => void;
        },
      ) => void;
    }>;
    inlineRowActionField?: string;
    deleteUndoOptions?: { message: string; snackbarTestId?: string };
  };
  return {
    ...actual,
    EditableDataGrid: (props: MockGridProps) => {
      const { api, mapToRow, mapToApiData, onRowsStateChange, onLoadStateChange, onBeforeSaveRow, commandApiRef } = props;
      commandApiSpies.gridProps(props);
      if (commandApiRef) {
        commandApiRef.current = {
          addRow: commandApiSpies.addRow,
          editSelectedRow: vi.fn(),
          deleteSelectedRow: vi.fn(),
          getSelectedRowId: vi.fn(),
          reload: vi.fn(),
          setDraftValues: commandApiSpies.setDraftValues,
          commitDraftValues: async (rowId, values) => {
            commandApiSpies.commitDraftValues(rowId, values);
            const nextRow = { ...mockGridRowState.row, ...values };
            mockGridRowState.row = nextRow;
            await Promise.resolve(mapToApiData?.(nextRow)).then((payload) => {
              commandApiSpies.apiPayload(payload);
            });
            commandApiSpies.saveAttemptResult(true);
          },
          applyDialogEditValues: commandApiSpies.applyDialogEditValues,
        };
      }
      const latestPropsRef = React.useRef({ api, mapToRow, onRowsStateChange, onLoadStateChange });
      latestPropsRef.current = { api, mapToRow, onRowsStateChange, onLoadStateChange };
      React.useEffect(() => {
        let isMounted = true;
        const { api: currentApi, mapToRow: currentMapToRow, onRowsStateChange: currentOnRowsStateChange, onLoadStateChange: currentOnLoadStateChange } = latestPropsRef.current;
        currentOnLoadStateChange?.({ loading: true, dataFetched: false });
        void currentApi?.list?.().then((response) => {
          if (!isMounted) {
            return;
          }
          const rows = response.data.results.map((row) => currentMapToRow?.(row) ?? row);
          currentOnRowsStateChange?.(rows);
          currentOnLoadStateChange?.({ loading: false, dataFetched: true });
        });
        return () => {
          isMounted = false;
        };
      }, []);
      const handleSaveAttempt = async (): Promise<void> => {
        const result = await (onBeforeSaveRow?.(mockGridRowState.row) ?? true);
        if (result !== true && result !== false) {
          commandApiSpies.setDraftValues(mockGridRowState.row.id, result);
          commandApiSpies.saveAttemptResult(true);
          void Promise.resolve(mapToApiData?.({ ...mockGridRowState.row, ...result })).then((payload) => {
            commandApiSpies.apiPayload(payload);
          });
          return;
        }
        commandApiSpies.saveAttemptResult(result);
        if (result) {
          void Promise.resolve(mapToApiData?.(mockGridRowState.row)).then((payload) => {
            commandApiSpies.apiPayload(payload);
          });
        }
      };
      return (
        <>
          <button
            type="button"
            onClick={() => void handleSaveAttempt()}
          >
            Zeile speichern
          </button>
          <button
            type="button"
            onClick={() => void handleSaveAttempt()}
          >
            Speichern mit Enter
          </button>
          <button
            type="button"
            onClick={() => void handleSaveAttempt()}
          >
            Speichern durch Fokusverlust
          </button>
        </>
      );
    },
  };
});

const areaText = (label: string, value: string): RegExp =>
  new RegExp(`${label}:\\s*${value}\\s*m²`);

const waitForPlansToLoad = async (callCount = 1): Promise<void> => {
  await waitFor(() => {
    expect(apiMocks.planList).toHaveBeenCalledTimes(callCount);
  });
};

const mockRemainingAreaScenario = (): void => {
  apiMocks.bedList.mockResolvedValue({ data: { results: [{ id: 101, name: "Beet A", field: 11, area_sqm: 7 }] } });
  apiMocks.planList.mockResolvedValue({
    data: {
      results: [{
        id: 9, bed: 101, crop: 2, planting_date: "2026-04-01", harvest_date: "2026-05-01", area_usage_sqm: 3,
      }],
    },
  });
};

const expectMaxAreaApplied = async (): Promise<void> => {
  expect(commandApiSpies.saveAttemptResult).toHaveBeenLastCalledWith(true);
  expect(commandApiSpies.setDraftValues).toHaveBeenCalledWith(1, expect.objectContaining({ area_m2: 4, plants_count: 40 }));
  await waitFor(() => {
    expect(commandApiSpies.apiPayload).toHaveBeenCalledWith(expect.objectContaining({ area_input_value: 4, area_input_unit: "M2" }));
  });
  expect(screen.queryByText("Der Wert muss größer als 0 sein.")).not.toBeInTheDocument();
  expect(await screen.findByText(areaText("Maximal verfügbare Fläche übernommen", "4,00"))).toBeInTheDocument();
};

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
      remainingArea: apiMocks.remainingArea,
    },
  };
});

type MockRecord = Record<string, unknown>;
type RemainingAreaParams = { bed_id: number; start_date: string; end_date?: string; exclude_plan_id?: number };

/**
 * Stands in for the backend's remaining-area endpoint (farm/services/
 * bed_capacity.py) over the mocked beds and plans with ISO dates: a plan
 * occupies its bed from planting date to harvest end, else harvest start,
 * else its planting date. Reads the mocks' implementations directly, so the
 * list call counts the tests assert on stay untouched.
 */
const emulateRemainingArea = async (params: RemainingAreaParams) => {
  const beds = ((await apiMocks.bedList.getMockImplementation()?.())?.data.results ?? []) as MockRecord[];
  const plans = ((await apiMocks.planList.getMockImplementation()?.())?.data.results ?? []) as MockRecord[];
  const bed = beds.find((item) => item.id === params.bed_id);
  const bedArea = typeof bed?.area_sqm === "number" ? bed.area_sqm : null;
  const start = params.start_date;
  const end = params.end_date ?? params.start_date;
  const used = plans
    .filter((plan) => plan.bed === params.bed_id && plan.id !== params.exclude_plan_id)
    .filter((plan) => {
      const occupiedUntil = String(plan.harvest_end_date ?? plan.harvest_date ?? plan.planting_date);
      return String(plan.planting_date) <= end && occupiedUntil >= start;
    })
    .reduce((total, plan) => total + Number(plan.area_usage_sqm ?? 0), 0);
  return {
    data: {
      bed_id: params.bed_id,
      bed_area_sqm: bedArea ?? 0,
      has_bed_area: bedArea !== null,
      overlapping_used_area_sqm: used,
      remaining_area_sqm: Math.max(0, (bedArea ?? 0) - used),
      start_date: start,
      end_date: end,
    },
  };
};

describe("PlantingPlans save-time area validation", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGridRowState.row = {};
    apiMocks.cropList.mockResolvedValue({ data: { results: [{ id: 2, name: "Möhre", plants_per_m2: 10 }] } });
    apiMocks.locationList.mockResolvedValue({ data: { results: [{ id: 1, name: "Hof" }] } });
    apiMocks.fieldList.mockResolvedValue({ data: { results: [{ id: 11, name: "Parzelle 1", location: 1 }] } });
    apiMocks.bedList.mockResolvedValue({ data: { results: [{ id: 101, name: "Beet A", field: 11, area_sqm: 1 }] } });
    apiMocks.planList.mockResolvedValue({ data: { results: [] } });
    apiMocks.remainingArea.mockImplementation(emulateRemainingArea);
  });

  it("uses contextual row actions instead of permanent action columns", async () => {
    render(<MemoryRouter><PlantingPlans /></MemoryRouter>);
    await waitForPlansToLoad();

    const latestProps = commandApiSpies.gridProps.mock.calls.at(-1)?.[0];
    expect(latestProps).toMatchObject({
      showDeleteAction: false,
      showRowEditActions: false,
      inlineRowActionField: "crop",
      deleteUndoOptions: {
        message: "Anbauplan gelöscht",
        snackbarTestId: "planting-plan-delete-snackbar",
      },
    });
    expect(latestProps.duplicateRow).toBeTypeOf("function");
    expect(latestProps.getRowActions).toBeTypeOf("function");
    const duplicateHelper = vi.fn();
    const deleteHelper = vi.fn();
    const rowActions = latestProps.getRowActions({ id: 9 }, {
      duplicate: duplicateHelper,
      delete: deleteHelper,
    });
    expect(rowActions.map((action: { id: string }) => action.id)).toEqual([
      "plan-details",
      "plan-crop",
      "plan-bed",
      "record-harvest",
      "record-loss",
      "create-planting-plan",
      "duplicate",
      "delete",
    ]);
    expect(rowActions[3]).toMatchObject({
      label: "Ernte erfassen",
      separatorBefore: true,
    });
    expect(rowActions[4]).toMatchObject({
      label: "Ausfall erfassen",
    });
    expect(rowActions[5]).toMatchObject({
      label: "Anbauplan erstellen",
      color: "primary",
      separatorBefore: true,
    });
    rowActions[5].onClick({ id: 9 }, {
      duplicate: duplicateHelper,
      delete: deleteHelper,
    });
    expect(commandApiSpies.addRow).toHaveBeenCalledTimes(1);
    expect(latestProps.duplicateRow({
      id: 9,
      bed: 101,
      crop: 2,
      planting_date: "2026-04-01",
      area_m2: 3,
      notes: "Notiz",
    })).toMatchObject({
      bed: 101,
      crop: 2,
      planting_date: "2026-04-01",
      area_m2: 3,
      notes: "Notiz",
      isNew: true,
      __draft: true,
      note_attachment_count: 0,
    });
    const inlineDeleteHelper = vi.fn();
    const inlineRowActions = latestProps.getInlineRowActions({
      id: -1,
      crop: 0,
      bed: 101,
      area_m2: 5,
      isNew: true,
      __draft: true,
    }, {
      delete: inlineDeleteHelper,
    });
    expect(inlineRowActions.map((action: { id: string }) => action.id)).toEqual(["delete"]);
    inlineRowActions[0].onClick({ id: -1, bed: 101 }, { delete: inlineDeleteHelper });
    expect(inlineDeleteHelper).toHaveBeenCalledWith(-1);
  });

  it("renders the picker through the dedicated cell renderer", async () => {
    render(<MemoryRouter><PlantingPlans /></MemoryRouter>);
    await waitForPlansToLoad();

    const latestProps = commandApiSpies.gridProps.mock.calls.at(-1)?.[0];
    const bedColumn = (latestProps?.columns ?? []).find(
      (column: { field: string }) => column.field === "bed",
    );

    expect(latestProps?.dialogEditFields).toContain("bed");
    expect(bedColumn?.editable).toBe(false);
    expect(bedColumn?.renderEditCell).toBeUndefined();
    expect(bedColumn?.valueSetter).toBeUndefined();
  });

  it("commits the picked bed through the grid command", async () => {
    apiMocks.bedList.mockResolvedValue({
      data: {
        results: [
          { id: 101, name: "Beet A", field: 11, area_sqm: 1 },
          { id: 102, name: "Beet B", field: 11, area_sqm: 3 },
        ],
      },
    });
    const user = userEvent.setup();
    render(<MemoryRouter><PlantingPlans /></MemoryRouter>);
    await waitForPlansToLoad();

    const latestProps = commandApiSpies.gridProps.mock.calls.at(-1)?.[0];
    const bedColumn = (latestProps?.columns ?? []).find(
      (column: { field: string }) => column.field === "bed",
    );
    const requests = createDialogEditCellRequests();
    requests.open(7, "bed");
    const cell = render(
      <DialogEditCellContext.Provider value={requests}>
        {bedColumn.renderCell({
          id: 7,
          field: "bed",
          value: 101,
          row: { id: 7, bed: 101, area_m2: 1 },
          hasFocus: false,
        })}
      </DialogEditCellContext.Provider>,
    );

    await screen.findByRole("combobox", { name: "Standort, Parzelle, Beet suchen" });
    await user.click(await screen.findByRole("option", { name: /^Beet B/ }));

    await waitFor(() => {
      expect(commandApiSpies.applyDialogEditValues).toHaveBeenCalledWith(
        7,
        expect.objectContaining({ bed: 102 }),
      );
    });
    expect(commandApiSpies.setDraftValues).not.toHaveBeenCalled();
    cell.unmount();
  });

  it("keeps the picker closed while an app context menu is open", async () => {
    apiMocks.bedList.mockResolvedValue({
      data: {
        results: [
          { id: 101, name: "Beet A", field: 11, area_sqm: 1 },
          { id: 102, name: "Beet B", field: 11, area_sqm: 3 },
        ],
      },
    });
    const releaseMenu = registerOpenContextMenu(Symbol("test-context-menu"));

    try {
      render(<MemoryRouter><PlantingPlans /></MemoryRouter>);
      await waitForPlansToLoad();

      const latestProps = commandApiSpies.gridProps.mock.calls.at(-1)?.[0];
      const bedColumn = (latestProps?.columns ?? []).find(
        (column: { field: string }) => column.field === "bed",
      );
      const requests = createDialogEditCellRequests();
      requests.open(7, "bed");
      const cell = render(
        <DialogEditCellContext.Provider value={requests}>
          {bedColumn.renderCell({
            id: 7,
            field: "bed",
            value: 101,
            row: { id: 7, bed: 101, area_m2: 1 },
            hasFocus: false,
          })}
        </DialogEditCellContext.Provider>,
      );

      expect(screen.queryByRole("combobox", { name: "Standort, Parzelle, Beet suchen" })).not.toBeInTheDocument();
      cell.unmount();
    } finally {
      releaseMenu();
    }
  });

  it("uses compact, resizable defaults for each date column", async () => {
    apiMocks.planList.mockResolvedValue({ data: { results: [{ id: 3, crop: 2, bed: 101, planting_date: "2026-05-01" }] } });
    render(<MemoryRouter><PlantingPlans /></MemoryRouter>);
    await waitForPlansToLoad();

    await userEvent.click(screen.getByRole("button", { name: "Terminansicht Geplant" }));
    await userEvent.click(screen.getByRole("menuitemradio", { name: "Plan mit Ist" }));

    const latestProps = commandApiSpies.gridProps.mock.calls.at(-1)?.[0];
    const columns = latestProps?.columns ?? [];
    const dateColumns = ["sowing_date", "planting_date", "harvest_date", "harvest_end_date"].map((field) =>
      columns.find((column: { field: string }) => column.field === field),
    );

    for (const column of dateColumns) {
      expect(column.width).toBeLessThanOrEqual(200);
      expect(column.minWidth).toBeLessThan(column.width);
      expect(column.maxWidth).toBeGreaterThan(column.width);
    }
    // Combined mode offers recording actual harvest dates in the existing
    // calculated harvest columns.
    const [, plantingDateColumn, ...harvestColumns] = dateColumns;
    expect(typeof plantingDateColumn?.renderEditCell).toBe("function");
    expect(harvestColumns.map((column) => column?.editable)).toEqual([true, false]);
    expect(harvestColumns.every((column) => typeof column?.renderCell === 'function')).toBe(true);
    for (const column of harvestColumns) {
      expect(latestProps?.isStandaloneEditCell({ id: 1 }, column.field)).toBe(true);
      expect(latestProps?.isStandaloneEditCell({ id: 1, seasonal_harvest: {} }, column.field)).toBe(false);
    }
  });

  it("explains the harvest start and end calculations separately", async () => {
    render(<MemoryRouter><PlantingPlans /></MemoryRouter>);
    await waitForPlansToLoad();

    const latestProps = commandApiSpies.gridProps.mock.calls.at(-1)?.[0];
    const columns = latestProps?.columns ?? [];
    const harvestStartColumn = columns.find((column: { field: string }) => column.field === "harvest_date");
    const harvestEndColumn = columns.find((column: { field: string }) => column.field === "harvest_end_date");

    const startHeader = render(<>{harvestStartColumn.renderHeader()}</>);
    await userEvent.hover(startHeader.getByText("Erntebeginn"));
    expect(await screen.findByRole("tooltip")).toHaveTextContent(
      "Wird automatisch aus Pflanztermin und Wachstumsdauer der Kultur berechnet.",
    );
    startHeader.unmount();

    const endHeader = render(<>{harvestEndColumn.renderHeader()}</>);
    await userEvent.hover(endHeader.getByText("Ernteende"));
    expect(await screen.findByRole("tooltip")).toHaveTextContent(
      "Wird automatisch aus Erntebeginn und Erntedauer der Kultur berechnet.",
    );
    endHeader.unmount();
  });

  it("couples the sowing date column with the planting date", async () => {
    apiMocks.cropList.mockResolvedValue({
      data: {
        results: [
          { id: 2, name: "Möhre", plants_per_m2: 10, cultivation_types: ["direct_sowing"] },
          { id: 5, name: "Tomate", plants_per_m2: 5, cultivation_types: ["pre_cultivation"], propagation_duration_days: 20 },
        ],
      },
    });
    render(<MemoryRouter><PlantingPlans /></MemoryRouter>);
    await waitForPlansToLoad();

    const latestProps = commandApiSpies.gridProps.mock.calls.at(-1)?.[0];
    const columns = latestProps?.columns ?? [];
    const sowingDateColumn = columns.find((column: { field: string }) => column.field === "sowing_date");
    const plantingDateColumn = columns.find((column: { field: string }) => column.field === "planting_date");

    expect(sowingDateColumn).toBeDefined();
    expect(sowingDateColumn.headerClassName).toBe("coupled-field-header coupled-field-header-start");
    expect(plantingDateColumn.headerClassName).toBe("coupled-field-header coupled-field-header-end");

    // sowing_date has no persisted backend field, so editing it doesn't flow
    // through a colDef valueSetter (MUI's row-edit commit doesn't reliably
    // keep a derived sibling's own edit-state entry in sync — see
    // planSowingDate's lastEditedDateFieldRef). Instead, preProcessEditCellProps
    // records which date field was last touched, and mapToApiData recomputes
    // planting_date from it — exercise that same path here.

    // Direct sowing: sowing date equals planting date, and is fully editable.
    const directRow = { id: 1, crop: 2, bed: 101, planting_date: "2026-05-01" };
    expect(sowingDateColumn.valueGetter(undefined, directRow)).toEqual(new Date(2026, 4, 1));
    expect(latestProps?.getCellReadOnlyReason(directRow, 'sowing_date')).toBeNull();
    sowingDateColumn.preProcessEditCellProps({
      row: directRow,
      props: { value: new Date(2026, 3, 20) },
      hasChanged: true,
    });
    const directPayload = await latestProps?.mapToApiData?.({
      ...directRow,
      sowing_date: new Date(2026, 3, 20),
    });
    expect(directPayload).toEqual(expect.objectContaining({ planting_date: "2026-04-20" }));

    // Anzucht: sowing date is planting date minus the propagation duration,
    // and editing it shifts the planting date forward by that duration.
    const anzuchtRow = { id: 2, crop: 5, bed: 101, planting_date: "2026-05-01" };
    expect(sowingDateColumn.valueGetter(undefined, anzuchtRow)).toEqual(new Date(2026, 3, 11));
    expect(latestProps?.getCellReadOnlyReason(anzuchtRow, 'sowing_date')).toBeNull();
    sowingDateColumn.preProcessEditCellProps({
      row: anzuchtRow,
      props: { value: new Date(2026, 3, 11) },
      hasChanged: true,
    });
    const anzuchtPayload = await latestProps?.mapToApiData?.({
      ...anzuchtRow,
      sowing_date: new Date(2026, 3, 11),
    });
    expect(anzuchtPayload).toEqual(expect.objectContaining({ planting_date: "2026-05-01" }));
  });

  it("couples the area column with the plants count column", async () => {
    render(<MemoryRouter><PlantingPlans /></MemoryRouter>);
    await waitForPlansToLoad();

    const latestProps = commandApiSpies.gridProps.mock.calls.at(-1)?.[0];
    const columns = latestProps?.columns ?? [];
    const areaColumn = columns.find((column: { field: string }) => column.field === "area_m2");
    const plantsColumn = columns.find((column: { field: string }) => column.field === "plants_count");

    expect(areaColumn.headerClassName).toBe("coupled-field-header coupled-field-header-start");
    expect(plantsColumn.headerClassName).toBe("coupled-field-header coupled-field-header-end");
  });

  it("shows a count from explicit rows exactly and keeps it out of inline entry", async () => {
    render(<MemoryRouter><PlantingPlans /></MemoryRouter>);
    await waitForPlansToLoad();

    const latestProps = commandApiSpies.gridProps.mock.calls.at(-1)?.[0];
    const plantsColumn = (latestProps?.columns ?? []).find((column: { field: string }) => column.field === "plants_count");
    const areaPlan = { id: 1, crop: 2, bed: 101, area_m2: 4, plants_count: 320, plant_count_method: "area" };
    const rowPlan = { ...areaPlan, id: 2, plants_count: 1048, plant_count_method: "rows", row_count: 3, row_length_m: "5.00" };

    expect(plantsColumn.valueFormatter(320, areaPlan)).toBe("≈ 320");
    expect(plantsColumn.valueFormatter(1048, rowPlan)).toBe("1.048");
    expect(latestProps?.getCellReadOnlyReason(areaPlan, "plants_count")).toBeFalsy();
    expect(latestProps?.getCellReadOnlyReason(rowPlan, "plants_count")).toBe(
      "Aus den Reihen berechnet. Ändere sie in den Details des Anbauplans.",
    );
    expect(latestProps?.getCellReadOnlyReason(rowPlan, "area_m2")).toBeFalsy();
    // A duplicate keeps its source's rows instead of silently becoming an area estimate.
    const duplicate = { ...rowPlan, id: -5, isNew: true, in_row_spacing_m: "0.300", row_spacing_m: null };
    expect(await latestProps?.mapToApiData?.(duplicate)).toEqual(expect.objectContaining({
      row_count: 3, row_length_m: "5.00", in_row_spacing_m: "0.300", row_spacing_m: null,
    }));
  });

  it("saves a row whose only change is the planning type (#2395)", async () => {
    render(<MemoryRouter><PlantingPlans /></MemoryRouter>);
    await waitForPlansToLoad();

    const latestProps = commandApiSpies.gridProps.mock.calls.at(-1)?.[0];
    const original = {
      id: 7, crop: 2, bed: 101, cultivation_type: "direct_sowing", quantity: null, notes: "",
      area_m2: 1, plants_count: 10, planting_date: "2026-04-01", planning_type: "single_cycle",
    };
    expect(await latestProps?.onBeforeSaveRow?.({ ...original }, original)).toBe("unchanged");

    const changed = { ...original, planning_type: "perennial" };
    expect(await latestProps?.onBeforeSaveRow?.(changed, original)).not.toBe("unchanged");
    expect(await latestProps?.mapToApiData?.(changed)).toEqual(expect.objectContaining({ planning_type: "perennial" }));
  });

  describe("coupled-field header line with a hidden partner column", () => {
    afterEach(() => {
      window.localStorage.removeItem("tableColumns.plantingPlans");
    });

    it("drops the line on the planting date header when the sowing date column is hidden", async () => {
      window.localStorage.setItem("tableColumns.plantingPlans", JSON.stringify({ sowing_date: false }));
      render(<MemoryRouter><PlantingPlans /></MemoryRouter>);
      await waitForPlansToLoad();

      const latestProps = commandApiSpies.gridProps.mock.calls.at(-1)?.[0];
      const columns = latestProps?.columns ?? [];
      const plantingDateColumn = columns.find((column: { field: string }) => column.field === "planting_date");

      expect(plantingDateColumn.headerClassName).toBe("coupled-field-header");
    });

    it("drops the line on the area header when the plants count column is hidden", async () => {
      window.localStorage.setItem("tableColumns.plantingPlans", JSON.stringify({ plants_count: false }));
      render(<MemoryRouter><PlantingPlans /></MemoryRouter>);
      await waitForPlansToLoad();

      const latestProps = commandApiSpies.gridProps.mock.calls.at(-1)?.[0];
      const columns = latestProps?.columns ?? [];
      const areaColumn = columns.find((column: { field: string }) => column.field === "area_m2");

      expect(areaColumn.headerClassName).toBe("coupled-field-header");
    });
  });

  it("keeps the columns array referentially stable across an unrelated re-render", async () => {
    // Regression guard: the columns useMemo reads columnVisibilityModel to
    // decide the coupled-header tint. useColumnVisibility's defaultModel is
    // itself a useMemo over defaultHiddenFieldsOnSmallScreen — an inline
    // array literal there would be a fresh reference every render, handing
    // back a new (but equal) columnVisibilityModel every render and, through
    // it, a brand new columns array (and a full DataGrid column relayout)
    // on every unrelated re-render. Opening the filter panel is a
    // representative unrelated state update that happens often during
    // normal use — the search toolbar (and its Filter button) only renders
    // once there is at least one row, hence the non-empty plan here.
    apiMocks.planList.mockResolvedValue({
      data: { results: [{ id: 9, bed: 101, crop: 2, planting_date: "2026-04-01" }] },
    });
    const user = userEvent.setup();
    render(<MemoryRouter><PlantingPlans /></MemoryRouter>);
    await waitForPlansToLoad();
    // Content-based default widths are measured after the rows load and
    // legitimately replace the columns once; compare only after that.
    await waitFor(() => {
      expect(commandApiSpies.gridProps.mock.calls.at(-1)?.[0]?.columnSizing?.defaultsPending).toBe(false);
    });

    const columnsBefore = commandApiSpies.gridProps.mock.calls.at(-1)?.[0]?.columns;
    await user.click(screen.getByRole("button", { name: "Filter" }));
    await screen.findByRole("dialog", { name: "Filter" });
    const columnsAfter = commandApiSpies.gridProps.mock.calls.at(-1)?.[0]?.columns;

    expect(columnsAfter).toBe(columnsBefore);
  });

  it("explains an unavailable planned sowing date while allowing an actual date", async () => {
    apiMocks.cropList.mockResolvedValue({
      data: {
        results: [
          { id: 6, name: "Unbekannt", plants_per_m2: 5, cultivation_types: ["pre_cultivation"] },
        ],
      },
    });
    apiMocks.planList.mockResolvedValue({ data: { results: [{ id: 3, crop: 6, bed: 101, planting_date: "2026-05-01" }] } });
    render(<MemoryRouter><PlantingPlans /></MemoryRouter>);
    await waitForPlansToLoad();

    const latestProps = commandApiSpies.gridProps.mock.calls.at(-1)?.[0];
    const columns = latestProps?.columns ?? [];
    const sowingDateColumn = columns.find((column: { field: string }) => column.field === "sowing_date");

    const row = { id: 3, crop: 6, planting_date: "2026-05-01" };
    expect(latestProps?.getCellReadOnlyReason(row, 'sowing_date')).toBe(
      'Nicht berechenbar, da für diese Kultur keine Anzuchtdauer hinterlegt ist.',
    );
    expect(latestProps?.isStandaloneEditCell(row, 'sowing_date')).toBe(false);
    expect(sowingDateColumn.cellClassName({ row })).toContain("ofp-cell-full-tooltip");

    const missingCell = render(<>{sowingDateColumn.renderCell({ row, hasFocus: false })}</>);
    const missingDash = missingCell.getByText("—");
    expect(missingDash).toBeInTheDocument();
    const trigger = missingCell.container.querySelector(".ofp-full-cell-tooltip-trigger");
    expect(trigger).not.toBeNull();
    await userEvent.hover(trigger as Element);
    expect(await screen.findByText("Nicht berechenbar, da für diese Kultur keine Anzuchtdauer hinterlegt ist.")).toBeInTheDocument();
    missingCell.unmount();

    await userEvent.click(screen.getByRole("button", { name: "Terminansicht Geplant" }));
    await userEvent.click(screen.getByRole("menuitemradio", { name: "Plan mit Ist" }));
    expect(commandApiSpies.gridProps.mock.calls.at(-1)?.[0].isStandaloneEditCell(row, 'sowing_date')).toBe(true);
  });

  it("renders unavailable calculated harvest dates with a dash and explanatory tooltip", async () => {
    apiMocks.cropList.mockResolvedValue({
      data: {
        results: [
          { id: 2, name: "Ohne Zeitangaben", plants_per_m2: 10, growth_duration_pre_cultivation_days: null, harvest_duration_days: null },
          { id: 3, name: "Nur Wachstumszeit", plants_per_m2: 10, growth_duration_pre_cultivation_days: 30, harvest_duration_days: null },
          { id: 4, name: "Vollständige Zeitangaben", plants_per_m2: 10, growth_duration_pre_cultivation_days: 30, harvest_duration_days: 7 },
        ],
      },
    });
    render(<MemoryRouter><PlantingPlans /></MemoryRouter>);
    await waitForPlansToLoad();

    const latestProps = commandApiSpies.gridProps.mock.calls.at(-1)?.[0];
    const columns = latestProps?.columns ?? [];
    const harvestStartColumn = columns.find((column: { field: string }) => column.field === "harvest_date");
    const harvestEndColumn = columns.find((column: { field: string }) => column.field === "harvest_end_date");
    const renderCell = (column: { renderCell?: (params: unknown) => ReactNode }, row: Record<string, unknown>) => (
      column.renderCell?.({
        field: column === harvestEndColumn ? "harvest_end_date" : "harvest_date",
        row,
      })
    );

    // The harvest start can be entered and moves the planting date (#3212); the end stays calculated.
    expect(latestProps?.getCellReadOnlyReason({ id: 1, crop: 4, harvest_date: '2026-05-01' }, 'harvest_date')).toBeNull();
    expect(latestProps?.getCellReadOnlyReason({ id: 1, crop: 4 }, 'harvest_date')).toBeNull();
    expect(latestProps?.getCellReadOnlyReason({ id: 1, crop: 4, harvest_end_date: '2026-05-01' }, 'harvest_end_date')).toBe(
      'Der geplante Erntetermin wird berechnet.',
    );
    expect(latestProps?.getCellReadOnlyReason({ id: 1, crop: 2 }, 'harvest_end_date')).toBe(
      'Kein geplanter Pflanztermin, daher kein geplanter Erntetermin.',
    );
    expect(latestProps?.getCellReadOnlyReason({ id: 1, crop: 2 }, 'harvest_date')).toBe(
      'Nicht berechenbar, da für diese Kultur keine Wachstumsdauer hinterlegt ist.',
    );
    expect(latestProps?.getCellReadOnlyReason({ id: 1, crop: 2, planting_date: '2026-03-20' }, 'harvest_date')).toBe(
      'Nicht berechenbar, da für diese Kultur keine Wachstumsdauer hinterlegt ist.',
    );
    expect(latestProps?.getCellReadOnlyReason({
      id: 1, crop: 4, planting_date: null, harvest_date: null, actual_harvest_start_date: '2026-06-05',
    }, 'harvest_date')).toBe(
      'Kein geplanter Erntetermin. Bearbeite den Ist-Termin in den Ansichten „Tatsächlich“ oder „Plan mit Ist“.',
    );
    expect(harvestStartColumn.cellClassName({ id: 1, field: "harvest_date" })).toBe("ofp-cell-full-tooltip");

    // Case 3: planned harvest date exists, no deviation. The editable start needs no explanation.
    const completeRow = {
      id: 1,
      crop: 4,
      planting_date: "2026-04-01",
      harvest_date: "2026-05-01",
      harvest_end_date: "2026-05-08",
    };
    const completeStart = render(<>{renderCell(harvestStartColumn, completeRow)}</>);
    expect(completeStart.getByText("1.5.2026")).toBeInTheDocument();
    expect(completeStart.container.querySelector(".ofp-full-cell-tooltip-trigger")).toBeNull();
    completeStart.unmount();
    const completeEnd = render(<>{renderCell(harvestEndColumn, completeRow)}</>);
    await userEvent.hover(completeEnd.getByText("8.5.2026"));
    const completeTooltip = await screen.findByRole("tooltip");
    expect(completeTooltip).toHaveTextContent("Ernteende");
    expect(completeTooltip).toHaveTextContent("Der geplante Erntetermin wird berechnet.");
    expect(completeTooltip).not.toHaveTextContent("Kein Datum");
    expect(completeTooltip).not.toHaveTextContent("Plan");
    completeEnd.unmount();

    // Case 4: planned planting date, crop lacks needed duration.
    const missingStart = render(<>{renderCell(harvestStartColumn, {
      id: 2,
      crop: 2,
      planting_date: "2026-03-20",
      harvest_date: null,
      harvest_end_date: null,
    })}</>);
    const missingDash = missingStart.getByText("—");
    expect(missingDash).toBeInTheDocument();
    const missingCellTrigger = missingStart.container.querySelector(".ofp-full-cell-tooltip-trigger");
    expect(missingCellTrigger).not.toBeNull();
    await userEvent.hover(missingCellTrigger as Element);
    const missingStartTooltip = await screen.findByRole("tooltip");
    expect(missingStartTooltip).toHaveTextContent("Erntebeginn");
    expect(missingStartTooltip).toHaveTextContent("Nicht berechenbar, da für diese Kultur keine Wachstumsdauer hinterlegt ist.");
    expect(missingStartTooltip).not.toHaveTextContent("Der geplante Erntetermin wird berechnet.");
    expect(missingStartTooltip).not.toHaveTextContent("Kein Datum");
    missingStart.unmount();

    const missingEnd = render(<>{renderCell(harvestEndColumn, {
      id: 3,
      crop: 2,
      planting_date: "2026-03-20",
      harvest_date: null,
      harvest_end_date: null,
    })}</>);
    const missingEndDash = missingEnd.getByText("—");
    expect(missingEndDash).toBeInTheDocument();
    await userEvent.hover(missingEndDash);
    const missingEndTooltip = await screen.findByRole("tooltip");
    expect(missingEndTooltip).toHaveTextContent("Ernteende");
    expect(missingEndTooltip).toHaveTextContent("Nicht berechenbar, da für diese Kultur weder eine Wachstumsdauer noch eine Erntedauer hinterlegt ist.");
    expect(missingEndTooltip).not.toHaveTextContent("Der geplante Erntetermin wird berechnet.");
    expect(missingEndTooltip).not.toHaveTextContent("Kein Datum");
    missingEnd.unmount();

    const partialEnd = render(<>{renderCell(harvestEndColumn, {
      id: 4,
      crop: 3,
      planting_date: "2026-03-20",
      harvest_date: "2026-05-01",
      harvest_end_date: null,
    })}</>);
    const partialDash = partialEnd.getByText("—");
    expect(partialDash).toBeInTheDocument();
    await userEvent.hover(partialDash);
    const partialEndTooltip = await screen.findByRole("tooltip");
    expect(partialEndTooltip).toHaveTextContent("Nicht berechenbar, da für diese Kultur keine Erntedauer hinterlegt ist.");
    expect(partialEndTooltip).not.toHaveTextContent("Der geplante Erntetermin wird berechnet.");
    partialEnd.unmount();

    // Case 1: no planned planting date, actual planting date recorded (history row).
    const historyRow = render(<>{renderCell(harvestStartColumn, {
      id: 5,
      crop: 4,
      cultivation_type: "pre_cultivation",
      planting_date: null,
      actual_transplanting_date: "2026-03-20",
      harvest_date: null,
      harvest_end_date: null,
      operational_harvest_start_date: "2026-05-19",
      operational_harvest_end_date: "2026-06-02",
    })}</>);
    await userEvent.hover(historyRow.getByText("—"));
    const historyTooltip = await screen.findByRole("tooltip");
    expect(historyTooltip).toHaveTextContent("Erntebeginn");
    expect(historyTooltip).toHaveTextContent("Kein geplanter Pflanztermin, daher kein geplanter Erntetermin.");
    expect(historyTooltip).toHaveTextContent("Voraussichtlich 19.5.2026, berechnet ab Ist-Pflanztermin (20.3.2026).");
    expect(historyTooltip).not.toHaveTextContent("Der geplante Erntetermin wird berechnet.");
    expect(historyTooltip).not.toHaveTextContent("Kein Datum");
    expect(screen.queryByText(/Nicht berechenbar/)).not.toBeInTheDocument();
    historyRow.unmount();

    // Case 1 with direct sowing: names Ist-Aussaattermin.
    const directHistoryRow = render(<>{renderCell(harvestEndColumn, {
      id: 6,
      crop: 4,
      cultivation_type: "direct_sowing",
      planting_date: null,
      actual_sowing_date: "2026-07-01",
      harvest_date: null,
      harvest_end_date: null,
      operational_harvest_start_date: "2026-10-09",
      operational_harvest_end_date: "2026-10-23",
    })}</>);
    await userEvent.hover(directHistoryRow.getByText("—"));
    const directTooltip = await screen.findByRole("tooltip");
    expect(directTooltip).toHaveTextContent("Ernteende");
    expect(directTooltip).toHaveTextContent("Kein geplanter Pflanztermin, daher kein geplanter Erntetermin.");
    expect(directTooltip).toHaveTextContent("Voraussichtlich 23.10.2026, berechnet ab Ist-Aussaattermin (1.7.2026).");
    expect(directTooltip).not.toHaveTextContent("Der geplante Erntetermin wird berechnet.");
    directHistoryRow.unmount();

    // Case 2: planned harvest date exists, actually planted on another day.
    const shiftedPlanned = render(<>{renderCell(harvestStartColumn, {
      id: 7,
      crop: 4,
      cultivation_type: "pre_cultivation",
      planting_date: "2026-04-01",
      actual_transplanting_date: "2026-04-05",
      harvest_date: "2026-05-01",
      harvest_end_date: "2026-05-08",
      operational_harvest_start_date: "2026-05-05",
      operational_harvest_end_date: "2026-05-12",
    })}</>);
    await userEvent.hover(shiftedPlanned.getByText("1.5.2026"));
    const shiftedTooltip = await screen.findByRole("tooltip");
    expect(shiftedTooltip).toHaveTextContent("Erntebeginn");
    expect(shiftedTooltip).toHaveTextContent("Voraussichtlich 5.5.2026, berechnet ab Ist-Pflanztermin (5.4.2026).");
    expect(shiftedTooltip).toHaveTextContent("weil Anzucht, Aussaat oder Pflanzung schon erfasst ist.");
    expect(shiftedTooltip).not.toHaveTextContent("Kein Datum");
    shiftedPlanned.unmount();

    // Expected harvest end derived from actual harvest start.
    const fromHarvestStart = render(<>{renderCell(harvestEndColumn, {
      id: 8,
      crop: 4,
      cultivation_type: "pre_cultivation",
      planting_date: "2026-04-01",
      harvest_date: "2026-05-01",
      harvest_end_date: "2026-05-08",
      actual_harvest_start_date: "2026-05-04",
      operational_harvest_end_date: "2026-05-11",
    })}</>);
    await userEvent.hover(fromHarvestStart.getByText("8.5.2026"));
    const fromHarvestStartTooltip = await screen.findByRole("tooltip");
    expect(fromHarvestStartTooltip).toHaveTextContent("Voraussichtlich 11.5.2026, berechnet ab Ist-Erntebeginn (4.5.2026).");
    expect(fromHarvestStartTooltip).toHaveTextContent("Der geplante Erntetermin wird berechnet.");
    fromHarvestStart.unmount();

    // Fallback when expected start is capped by recorded harvest end (no single basis).
    const cappedStart = render(<>{renderCell(harvestStartColumn, {
      id: 9,
      crop: 4,
      cultivation_type: "pre_cultivation",
      planting_date: "2026-04-01",
      actual_transplanting_date: "2026-04-05",
      harvest_date: "2026-05-01",
      harvest_end_date: "2026-05-08",
      recorded_harvest_end_date: "2026-04-28",
      operational_harvest_start_date: "2026-04-28",
    })}</>);
    await userEvent.hover(cappedStart.getByText("1.5.2026"));
    const cappedTooltip = await screen.findByRole("tooltip");
    expect(cappedTooltip).toHaveTextContent("Voraussichtlich 28.4.2026.");
    expect(cappedTooltip).not.toHaveTextContent("berechnet ab");
    expect(cappedTooltip).toHaveTextContent("weil Anzucht, Aussaat oder Pflanzung schon erfasst ist.");
    cappedStart.unmount();

    // Perennial plan with several planned harvest periods keeps the full list without empty Ist line.
    const perennialMulti = render(<>{renderCell(harvestStartColumn, {
      id: 10,
      crop: 4,
      planting_date: "2025-04-01",
      seasonal_harvest: {
        periods: [
          { start_date: "2026-06-01", end_date: "2026-06-15" },
          { start_date: "2026-09-01", end_date: "2026-09-20" },
        ],
        actual_start_date: null,
        actual_end_date: null,
      },
    })}</>);
    await userEvent.hover(perennialMulti.getByText("1.6.2026"));
    const perennialTooltip = await screen.findByRole("tooltip");
    expect(perennialTooltip).toHaveTextContent("Plan 1.6.2026 · 1.9.2026");
    expect(perennialTooltip).toHaveTextContent("Der geplante Erntetermin wird berechnet.");
    expect(perennialTooltip).not.toHaveTextContent("Kein Datum");
    perennialMulti.unmount();

    // Actual-only harvest date in Planned view keeps #2659 hint and omits calculated line, opens on focus.
    const actualOnlyHarvest = render(<>{harvestStartColumn.renderCell?.({
      field: "harvest_date",
      hasFocus: true,
      row: {
        id: 11,
        crop: 4,
        planting_date: null,
        harvest_date: null,
        harvest_end_date: null,
        actual_harvest_start_date: "2026-06-05",
      },
    })}</>);
    const actualOnlyTooltip = await screen.findByRole("tooltip");
    expect(actualOnlyTooltip).toHaveTextContent("Ist 5.6.2026");
    expect(actualOnlyTooltip).toHaveTextContent("Terminansichten „Tatsächlich“ und „Plan mit Ist“");
    expect(actualOnlyTooltip).not.toHaveTextContent("Der geplante Erntetermin wird berechnet.");
    actualOnlyHarvest.unmount();

    // Planned harvest start with an actual one keeps the comparison; the start can still be planned (#3212).
    const plannedAndActualHarvest = render(<>{harvestStartColumn.renderCell?.({
      field: "harvest_date",
      hasFocus: true,
      row: {
        id: 12,
        crop: 4,
        planting_date: "2026-04-01",
        harvest_date: "2026-05-01",
        harvest_end_date: "2026-05-08",
        actual_harvest_start_date: "2026-05-04",
      },
    })}</>);
    const comparisonTooltip = await screen.findByRole("tooltip");
    expect(comparisonTooltip).toHaveTextContent("Plan 1.5.2026");
    expect(comparisonTooltip).toHaveTextContent("Ist 4.5.2026");
    expect(comparisonTooltip).toHaveTextContent("3 Tage später");
    expect(comparisonTooltip).not.toHaveTextContent("Der geplante Erntetermin wird berechnet.");
    plannedAndActualHarvest.unmount();
  });

  it("shows bed-limit dialog when requested area exceeds bed area", async () => {
    mockGridRowState.row = {
      id: 1, bed: 101, crop: 2, planting_date: "2026-04-01", area_m2: "99,00",
    };
    render(<MemoryRouter><PlantingPlans /></MemoryRouter>);
    await waitForPlansToLoad();
    await userEvent.click(await screen.findByRole("button", { name: "Zeile speichern" }));

    expect(await screen.findByText("Die angegebene Fläche überschreitet die Größe dieses Beets.")).toBeInTheDocument();
    expect(screen.getByText(areaText("Beetfläche", "1,00"))).toBeInTheDocument();
    expect(screen.getByText(areaText("Angefragt", "99,00"))).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Beetfläche übernehmen" })).toBeInTheDocument();
  });

  it("shows bed-limit dialog when plants count implies an area larger than the bed", async () => {
    mockGridRowState.row = {
      id: 1, bed: 101, crop: 2, planting_date: "2026-04-01", area_m2: "0,50", plants_count: "1000",
    };
    render(<MemoryRouter><PlantingPlans /></MemoryRouter>);
    await waitForPlansToLoad();

    const latestProps = commandApiSpies.gridProps.mock.calls.at(-1)?.[0] as {
      columns: Array<{
        field: string;
        preProcessEditCellProps?: (params: { hasChanged: boolean; props: Record<string, unknown> }) => unknown;
      }>;
    };
    latestProps.columns
      .find((column) => column.field === "plants_count")
      ?.preProcessEditCellProps?.({ hasChanged: true, props: {} });

    await userEvent.click(await screen.findByRole("button", { name: "Speichern mit Enter" }));

    expect(await screen.findByText("Die angegebene Fläche überschreitet die Größe dieses Beets.")).toBeInTheDocument();
    expect(screen.getByText(areaText("Beetfläche", "1,00"))).toBeInTheDocument();
    expect(screen.getByText(areaText("Angefragt", "100,00"))).toBeInTheDocument();
    expect(commandApiSpies.apiPayload).not.toHaveBeenCalled();
  });

  it("closes the area validation dialog with Escape", async () => {
    mockGridRowState.row = {
      id: 1, bed: 101, crop: 2, planting_date: "2026-04-01", area_m2: "99",
    };
    render(<MemoryRouter><PlantingPlans /></MemoryRouter>);
    await waitForPlansToLoad();
    await userEvent.click(await screen.findByRole("button", { name: "Zeile speichern" }));

    const dialog = await screen.findByRole("dialog", {
      name: "Die angegebene Fläche überschreitet die Größe dieses Beets.",
    });
    fireEvent.keyDown(dialog, { key: "Escape" });

    await waitFor(() => {
      expect(screen.queryByRole("dialog", {
        name: "Die angegebene Fläche überschreitet die Größe dieses Beets.",
      })).not.toBeInTheDocument();
    });
    expect(commandApiSpies.saveAttemptResult).toHaveBeenLastCalledWith(false);
  });

  it("shows bed-limit dialog when saving via Enter flow", async () => {
    mockGridRowState.row = {
      id: 1, bed: 101, crop: 2, planting_date: "2026-04-01", area_m2: "99",
    };
    render(<MemoryRouter><PlantingPlans /></MemoryRouter>);
    await waitForPlansToLoad();
    await userEvent.click(await screen.findByRole("button", { name: "Speichern mit Enter" }));

    expect(await screen.findByText("Die angegebene Fläche überschreitet die Größe dieses Beets.")).toBeInTheDocument();
  });

  it("shows bed-limit dialog when saving through focus loss", async () => {
    mockGridRowState.row = {
      id: 1, bed: 101, crop: 2, planting_date: "2026-04-01", area_m2: "99",
    };
    render(<MemoryRouter><PlantingPlans /></MemoryRouter>);
    await waitForPlansToLoad();
    await userEvent.click(await screen.findByRole("button", { name: "Speichern durch Fokusverlust" }));

    expect(await screen.findByText("Die angegebene Fläche überschreitet die Größe dieses Beets.")).toBeInTheDocument();
    expect(commandApiSpies.saveAttemptResult).toHaveBeenLastCalledWith(false);
    expect(commandApiSpies.apiPayload).not.toHaveBeenCalled();
  });

  it("keeps invalid drafts editable when the conflict dialog is canceled", async () => {
    mockGridRowState.row = {
      id: 1, bed: 101, crop: 2, planting_date: "2026-04-01", area_m2: "99",
    };
    render(<MemoryRouter><PlantingPlans /></MemoryRouter>);
    await waitForPlansToLoad();
    await userEvent.click(await screen.findByRole("button", { name: "Zeile speichern" }));
    await userEvent.click(await screen.findByRole("button", { name: "Abbrechen" }));

    await waitFor(() => {
      expect(screen.queryByText("Die angegebene Fläche überschreitet die Größe dieses Beets.")).not.toBeInTheDocument();
    });
    expect(commandApiSpies.saveAttemptResult).toHaveBeenLastCalledWith(false);
    expect(commandApiSpies.setDraftValues).not.toHaveBeenCalled();
    expect(commandApiSpies.apiPayload).not.toHaveBeenCalled();
    expect(mockGridRowState.row).toMatchObject({ area_m2: "99" });
  });

  it("does not start another area validation while closing a canceled conflict dialog", async () => {
    apiMocks.bedList.mockResolvedValue({ data: { results: [{ id: 101, name: "Beet A", field: 11, area_sqm: 4 }] } });
    apiMocks.planList.mockResolvedValue({
      data: {
        results: [{
          id: 9, bed: 101, crop: 2, planting_date: "2026-04-01", harvest_date: "2026-05-01", area_usage_sqm: 4,
        }],
      },
    });
    mockGridRowState.row = {
      id: 1, bed: 101, crop: 2, planting_date: "2026-04-10", harvest_date: "2026-05-10", area_m2: "2",
    };

    render(<MemoryRouter><PlantingPlans /></MemoryRouter>);
    await waitForPlansToLoad();
    const focusLossSaveButton = await screen.findByRole("button", { name: "Speichern durch Fokusverlust" });
    await userEvent.click(await screen.findByRole("button", { name: "Zeile speichern" }));
    fireEvent.click(await screen.findByRole("button", { name: "Abbrechen" }));
    fireEvent.click(focusLossSaveButton);

    await waitFor(() => {
      expect(screen.queryByText("Für dieses Beet ist im gewählten Zeitraum keine freie Fläche verfügbar.")).not.toBeInTheDocument();
    });
    expect(screen.queryByText("Die angegebene Fläche überschreitet die verfügbare Restfläche dieses Beets.")).not.toBeInTheDocument();
    expect(commandApiSpies.saveAttemptResult).toHaveBeenLastCalledWith(false);
    expect(commandApiSpies.apiPayload).not.toHaveBeenCalled();
  });

  it("applies bed area when clicking 'Beetfläche übernehmen'", async () => {
    mockGridRowState.row = {
      id: 1, bed: 101, crop: 2, planting_date: "2026-04-01", area_m2: "99,00",
    };
    render(<MemoryRouter><PlantingPlans /></MemoryRouter>);
    await waitForPlansToLoad();
    await userEvent.click(await screen.findByRole("button", { name: "Zeile speichern" }));
    await userEvent.click(await screen.findByRole("button", { name: "Beetfläche übernehmen" }));

    expect(commandApiSpies.commitDraftValues).toHaveBeenCalledWith(1, expect.objectContaining({ area_m2: 1, plants_count: 10 }));
    expect(commandApiSpies.saveAttemptResult).toHaveBeenLastCalledWith(true);
    await waitFor(() => {
      expect(screen.queryByText("Die angegebene Fläche überschreitet die Größe dieses Beets.")).not.toBeInTheDocument();
    });
  });

  it("shows remaining-area dialog when request exceeds available area", async () => {
    apiMocks.bedList.mockResolvedValue({ data: { results: [{ id: 101, name: "Beet A", field: 11, area_sqm: 7 }] } });
    apiMocks.planList.mockResolvedValue({
      data: {
        results: [{
          id: 9, bed: 101, crop: 2, planting_date: "2026-04-01", harvest_date: "2026-05-01", area_usage_sqm: 4,
        }],
      },
    });
    mockGridRowState.row = {
      id: 1, bed: 101, crop: 2, planting_date: "2026-04-10", harvest_date: "2026-05-10", area_m2: "5",
    };
    render(<MemoryRouter><PlantingPlans /></MemoryRouter>);
    await waitForPlansToLoad();
    await userEvent.click(await screen.findByRole("button", { name: "Zeile speichern" }));

    expect(await screen.findByText("Die angegebene Fläche überschreitet die verfügbare Restfläche dieses Beets.")).toBeInTheDocument();
    expect(screen.getByText(areaText("Verfügbare Restfläche", "3,00"))).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Restfläche übernehmen" })).toBeInTheDocument();
  });

  it("commits remaining area when clicking 'Restfläche übernehmen'", async () => {
    apiMocks.bedList.mockResolvedValue({ data: { results: [{ id: 101, name: "Beet A", field: 11, area_sqm: 7 }] } });
    apiMocks.planList.mockResolvedValue({
      data: {
        results: [{
          id: 9, bed: 101, crop: 2, planting_date: "2026-04-01", harvest_date: "2026-05-01", area_usage_sqm: 4,
        }],
      },
    });
    mockGridRowState.row = {
      id: 1, bed: 101, crop: 2, planting_date: "2026-04-10", harvest_date: "2026-05-10", area_m2: "5",
    };
    render(<MemoryRouter><PlantingPlans /></MemoryRouter>);
    await waitForPlansToLoad();
    await userEvent.click(await screen.findByRole("button", { name: "Zeile speichern" }));
    await userEvent.click(await screen.findByRole("button", { name: "Restfläche übernehmen" }));

    expect(commandApiSpies.commitDraftValues).toHaveBeenCalledWith(1, expect.objectContaining({ area_m2: 3, plants_count: 30 }));
    expect(commandApiSpies.saveAttemptResult).toHaveBeenLastCalledWith(true);
    await waitFor(() => {
      expect(screen.queryByText("Die angegebene Fläche überschreitet die verfügbare Restfläche dieses Beets.")).not.toBeInTheDocument();
    });
  });

  it("shows remaining-area dialog when saving via Enter flow", async () => {
    apiMocks.bedList.mockResolvedValue({ data: { results: [{ id: 101, name: "Beet A", field: 11, area_sqm: 7 }] } });
    apiMocks.planList.mockResolvedValue({
      data: {
        results: [{
          id: 9, bed: 101, crop: 2, planting_date: "2026-04-01", harvest_date: "2026-05-01", area_usage_sqm: 4,
        }],
      },
    });
    mockGridRowState.row = {
      id: 1, bed: 101, crop: 2, planting_date: "2026-04-10", harvest_date: "2026-05-10", area_m2: "5",
    };
    render(<MemoryRouter><PlantingPlans /></MemoryRouter>);
    await waitForPlansToLoad();
    await userEvent.click(await screen.findByRole("button", { name: "Speichern mit Enter" }));

    expect(await screen.findByText("Die angegebene Fläche überschreitet die verfügbare Restfläche dieses Beets.")).toBeInTheDocument();
  });

  it("shows identical dialog details for click-save and enter-save", async () => {
    mockGridRowState.row = {
      id: 1, bed: 101, crop: 2, planting_date: "2026-04-01", area_m2: "99,00",
    };
    const { unmount } = render(<MemoryRouter><PlantingPlans /></MemoryRouter>);
    await waitForPlansToLoad();
    await userEvent.click(await screen.findByRole("button", { name: "Zeile speichern" }));
    expect(await screen.findByText(areaText("Übernommen wird", "1,00"))).toBeInTheDocument();
    unmount();

    render(<MemoryRouter><PlantingPlans /></MemoryRouter>);
    await waitForPlansToLoad(2);
    await userEvent.click(await screen.findByRole("button", { name: "Speichern mit Enter" }));
    expect(await screen.findByText(areaText("Übernommen wird", "1,00"))).toBeInTheDocument();
  });

  it("applies available area and shows snackbar for empty or max input", async () => {
    apiMocks.bedList.mockResolvedValue({ data: { results: [{ id: 101, name: "Beet A", field: 11, area_sqm: 7 }] } });
    apiMocks.planList.mockResolvedValue({
      data: {
        results: [{
          id: 9, bed: 101, crop: 2, planting_date: "2026-04-01", harvest_date: "2026-05-01", area_usage_sqm: 4,
        }],
      },
    });
    mockGridRowState.row = {
      id: 1, bed: 101, crop: 2, planting_date: "2026-04-10", harvest_date: "2026-05-10", area_m2: "max",
    };
    render(<MemoryRouter><PlantingPlans /></MemoryRouter>);
    await waitForPlansToLoad();
    await userEvent.click(await screen.findByRole("button", { name: "Zeile speichern" }));

    expect(commandApiSpies.setDraftValues).toHaveBeenCalledWith(1, expect.objectContaining({ area_m2: 3, plants_count: 30 }));
    expect(await screen.findByText(areaText("Maximal verfügbare Fläche übernommen", "3,00"))).toBeInTheDocument();
    expect(screen.queryByText("Die angegebene Fläche überschreitet die verfügbare Restfläche dieses Beets.")).not.toBeInTheDocument();
  });

  it("applies the remaining area for max input without positive-number validation", async () => {
    mockRemainingAreaScenario();
    mockGridRowState.row = {
      id: 1, bed: 101, crop: 2, planting_date: "2026-04-10", harvest_date: "2026-05-10", area_m2: "max",
    };
    render(<MemoryRouter><PlantingPlans /></MemoryRouter>);
    await waitForPlansToLoad();
    await userEvent.click(await screen.findByRole("button", { name: "Zeile speichern" }));

    await expectMaxAreaApplied();
  });

  it("asks for an explicit area when individual plants make max unknown", async () => {
    mockRemainingAreaScenario();
    apiMocks.remainingArea.mockResolvedValue({
      data: {
        bed_id: 101, bed_area_sqm: 7, has_bed_area: true, area_capacity_known: false,
        overlapping_used_area_sqm: 4, remaining_area_sqm: null, unallocated_measured_area_sqm: 3,
      },
    });
    mockGridRowState.row = {
      id: 1, bed: 101, crop: 2, planting_date: "2026-04-10", harvest_date: "2026-05-10", area_m2: "max",
    };
    render(<MemoryRouter><PlantingPlans /></MemoryRouter>);
    await waitForPlansToLoad();
    await userEvent.click(await screen.findByRole("button", { name: "Zeile speichern" }));

    expect(await screen.findByText(/Gib eine Fläche ein.*Restfläche unbekannt/)).toBeInTheDocument();
    expect(commandApiSpies.saveAttemptResult).toHaveBeenLastCalledWith(false);
    expect(commandApiSpies.setDraftValues).not.toHaveBeenCalled();
  });

  it("applies the remaining area for trimmed uppercase max input", async () => {
    mockRemainingAreaScenario();
    mockGridRowState.row = {
      id: 1, bed: 101, crop: 2, planting_date: "2026-04-10", harvest_date: "2026-05-10", area_m2: " MAX ",
    };
    render(<MemoryRouter><PlantingPlans /></MemoryRouter>);
    await waitForPlansToLoad();
    await userEvent.click(await screen.findByRole("button", { name: "Zeile speichern" }));

    await expectMaxAreaApplied();
  });

  it("applies the remaining area for empty area input", async () => {
    mockRemainingAreaScenario();
    mockGridRowState.row = {
      id: 1, bed: 101, crop: 2, planting_date: "2026-04-10", harvest_date: "2026-05-10", area_m2: "",
    };
    render(<MemoryRouter><PlantingPlans /></MemoryRouter>);
    await waitForPlansToLoad();
    await userEvent.click(await screen.findByRole("button", { name: "Zeile speichern" }));

    await expectMaxAreaApplied();
  });

  it("sends the auto-filled remaining area when the row model still contains an empty area", async () => {
    mockRemainingAreaScenario();
    const staleRow = {
      id: 1,
      bed: 101,
      crop: 2,
      cultivation_type: "direct_sowing",
      planting_date: "2026-04-10",
      harvest_date: "2026-05-10",
      area_m2: "",
    };
    render(<MemoryRouter><PlantingPlans /></MemoryRouter>);
    await waitForPlansToLoad();

    const latestProps = commandApiSpies.gridProps.mock.calls.at(-1)?.[0];
    expect(latestProps?.mapToApiData).toBeDefined();
    const payload = await latestProps?.mapToApiData?.(staleRow);

    expect(payload).toEqual(expect.objectContaining({
      area_input_value: 4,
      area_input_unit: "M2",
    }));
  });

  it("does not count same-bed rows whose German date ranges do not overlap", async () => {
    apiMocks.bedList.mockResolvedValue({ data: { results: [{ id: 101, name: "Beet 1", field: 11, area_sqm: 7 }] } });
    apiMocks.planList.mockResolvedValue({
      data: {
        results: [
          {
            id: 21,
            bed: 101,
            crop: 2,
            planting_date: "20.9.2026",
            harvest_end_date: "2.2.2027",
            area_usage_sqm: 7,
          },
          {
            id: 22,
            bed: 101,
            crop: 2,
            planting_date: "20.2.2026",
            harvest_end_date: "18.9.2026",
            area_usage_sqm: 1,
          },
        ],
      },
    });
    mockGridRowState.row = {
      id: 22,
      bed: 101,
      crop: 2,
      planting_date: "20.2.2026",
      harvest_end_date: "18.9.2026",
      area_m2: "7",
    };
    render(<MemoryRouter><PlantingPlans /></MemoryRouter>);
    await waitForPlansToLoad();
    await userEvent.click(await screen.findByRole("button", { name: "Zeile speichern" }));

    expect(commandApiSpies.saveAttemptResult).toHaveBeenLastCalledWith(true);
    expect(screen.queryByText("Für dieses Beet ist im gewählten Zeitraum keine freie Fläche verfügbar.")).not.toBeInTheDocument();
  });

  it("asks the backend capacity rule about the row's bed and period", async () => {
    apiMocks.bedList.mockResolvedValue({ data: { results: [{ id: 101, name: "Beet 1", field: 11, area_sqm: 7 }] } });
    apiMocks.remainingArea.mockResolvedValue({
      data: {
        bed_id: 101,
        bed_area_sqm: 7,
        has_bed_area: true,
        overlapping_used_area_sqm: 3,
        remaining_area_sqm: 4,
        start_date: "2026-02-20",
        end_date: "2026-09-18",
      },
    });
    mockGridRowState.row = {
      id: 22,
      bed: 101,
      crop: 2,
      planting_date: "20.2.2026",
      harvest_end_date: "18.9.2026",
      area_m2: "5",
    };
    render(<MemoryRouter><PlantingPlans /></MemoryRouter>);
    await waitForPlansToLoad();
    await userEvent.click(await screen.findByRole("button", { name: "Zeile speichern" }));

    expect(await screen.findByText("Die angegebene Fläche überschreitet die verfügbare Restfläche dieses Beets.")).toBeInTheDocument();
    expect(apiMocks.remainingArea).toHaveBeenCalledWith({
      bed_id: 101,
      start_date: "2026-02-20",
      end_date: "2026-09-18",
      crop_id: 2,
      exclude_plan_id: 22,
    });
    expect(screen.getByText(areaText("Bereits belegt", "3,00"))).toBeInTheDocument();
    expect(screen.getByText(areaText("Verfügbare Restfläche", "4,00"))).toBeInTheDocument();
  });

  it("lets the crop timing decide the period when the row's harvest end is stale", async () => {
    apiMocks.bedList.mockResolvedValue({ data: { results: [{ id: 101, name: "Beet 1", field: 11, area_sqm: 7 }] } });
    mockGridRowState.row = {
      id: 22,
      bed: 101,
      crop: 2,
      planting_date: "2026-08-01",
      harvest_end_date: "2026-07-01",
      area_m2: "5",
    };
    render(<MemoryRouter><PlantingPlans /></MemoryRouter>);
    await waitForPlansToLoad();
    await userEvent.click(await screen.findByRole("button", { name: "Zeile speichern" }));

    await waitFor(() => {
      expect(commandApiSpies.saveAttemptResult).toHaveBeenLastCalledWith(true);
    });
    expect(apiMocks.remainingArea).toHaveBeenCalledWith({
      bed_id: 101,
      start_date: "2026-08-01",
      crop_id: 2,
      exclude_plan_id: 22,
    });
  });

  it("never blocks a save when the capacity check fails", async () => {
    apiMocks.remainingArea.mockRejectedValue(new Error("offline"));
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    mockGridRowState.row = { id: 1, bed: 101, crop: 2, planting_date: "2026-04-01", area_m2: "50" };
    render(<MemoryRouter><PlantingPlans /></MemoryRouter>);
    await waitForPlansToLoad();
    await userEvent.click(await screen.findByRole("button", { name: "Zeile speichern" }));

    await waitFor(() => {
      expect(commandApiSpies.saveAttemptResult).toHaveBeenLastCalledWith(true);
    });
  });

  it("allows saving the Majoran row when the requested area fits the corrected remaining area", async () => {
    apiMocks.bedList.mockResolvedValue({ data: { results: [{ id: 101, name: "1", field: 11, area_sqm: 7 }] } });
    apiMocks.planList.mockResolvedValue({
      data: {
        results: [
          {
            id: 21,
            bed: 101,
            crop: 2,
            planting_date: "20.9.2026",
            harvest_end_date: "2.2.2027",
            area_usage_sqm: 7,
          },
          {
            id: 23,
            bed: 101,
            crop: 2,
            planting_date: "2.2.2026",
            harvest_end_date: "2.6.2026",
            area_usage_sqm: 3,
          },
          {
            id: 22,
            bed: 101,
            crop: 2,
            planting_date: "20.2.2026",
            harvest_end_date: "18.9.2026",
            area_usage_sqm: 1,
          },
        ],
      },
    });
    mockGridRowState.row = {
      id: 22,
      bed: 101,
      crop: 2,
      planting_date: "20.2.2026",
      harvest_end_date: "18.9.2026",
      area_m2: "4",
    };
    render(<MemoryRouter><PlantingPlans /></MemoryRouter>);
    await waitForPlansToLoad();
    await userEvent.click(await screen.findByRole("button", { name: "Zeile speichern" }));

    expect(commandApiSpies.saveAttemptResult).toHaveBeenLastCalledWith(true);
    expect(screen.queryByText("Die angegebene Fläche überschreitet die verfügbare Restfläche dieses Beets.")).not.toBeInTheDocument();
  });
});
