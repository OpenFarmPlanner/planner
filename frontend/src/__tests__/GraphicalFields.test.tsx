import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { act, useState, type ReactElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AxiosError } from "axios";
import { createTheme, ThemeProvider } from '@mui/material/styles';
import { GraphicalCanvasTools } from '../pages/GraphicalCanvasTools';
import GraphicalFields from "../pages/GraphicalFields";
import type { BedLayoutEntry, FieldLayoutEntry, LocationBoundaryOrigin } from "../api/api";
import type { GraphicAreaMovePayload } from "../api/types";
import type { GraphicalCameraState } from "../pages/graphicalFieldsGeometry";
import { GLOBAL_SNACKBAR_EVENT, type GlobalSnackbarDetail } from "../utils/globalSnackbar";

vi.mock('../commands/useCommandContext', () => ({ useRegisterCommands: vi.fn() }));

interface LayoutData {
  bed_layouts: BedLayoutEntry[];
  field_layouts: FieldLayoutEntry[];
  location_boundary?: LocationBoundaryOrigin | null;
  move_revision?: string;
}

const mockUseHierarchyData = vi.fn();
const createFieldMock = vi.hoisted(() => vi.fn());
const createBedMock = vi.hoisted(() => vi.fn());
const bulkCreateBedMock = vi.hoisted(() => vi.fn());
const listAllLocationsMock = vi.hoisted(() => vi.fn());
const listAllFieldsMock = vi.hoisted(() => vi.fn());
const listAllBedsMock = vi.hoisted(() => vi.fn());
const listAreaPlansMock = vi.hoisted(() => vi.fn());
const { listByLocationMock, moveByLocationMock } = vi.hoisted(() => ({
  listByLocationMock: vi.fn(async (): Promise<{ data: LayoutData }> => ({
    data: { bed_layouts: [], field_layouts: [] },
  })),
  moveByLocationMock: vi.fn<(locationId: number, body: GraphicAreaMovePayload) => Promise<{
    data: LayoutData & { batch_id: number };
  }>>(),
}));
const storedLayouts = new Map<number, LayoutData>();

function committedLayout(locationId: number, body: GraphicAreaMovePayload): LayoutData & { batch_id: number } {
  const previous = storedLayouts.get(locationId)!;
  const position = (id: number, old: LocationBoundaryOrigin) => body.ids.includes(id)
    ? { x: old.x + body.dx, y: old.y + body.dy } : old;
  const location = mockUseHierarchyData().locations.find((row: { id: number }) => row.id === locationId);
  const fields = [...previous.field_layouts, ...(body.kind === 'field' ? body.inferred.map(({ id, x, y }) => (
    { field: id, location: locationId, x, y })) : [])];
  const beds = [...previous.bed_layouts, ...(body.kind === 'bed' ? body.inferred.map(({ id, x, y }) => (
    { bed: id, location: locationId, x, y })) : [])];
  const locationBoundary = previous.location_boundary ?? (body.kind === 'field' && location?.width_m && location?.length_m
    ? { x: Math.min(...fields.map(row => row.x)), y: Math.min(...fields.map(row => row.y)) } : null);
  const result = {
    bed_layouts: body.kind === 'bed' ? beds.map(row => ({ ...row, ...position(row.bed, row) })) : beds,
    field_layouts: body.kind === 'field' ? fields.map(row => ({ ...row, ...position(row.field, row) })) : fields,
    location_boundary: locationBoundary,
    move_revision: body.revision,
    batch_id: 1,
  };
  storedLayouts.set(locationId, result);
  return result;
}
const mockStageApi = {
  pointer: { x: 0, y: 0 },
  handlers: {} as {
    onMouseDown?: (event: { evt: MouseEvent; target: { getStage: () => object } }) => void;
    onMouseMove?: (event: { evt: MouseEvent; target: { getStage: () => object } }) => void;
    onMouseUp?: (event: { evt: MouseEvent; target: { getStage: () => object } }) => void;
    onClick?: (event: { evt: MouseEvent; target: { getStage: () => object } }) => void;
    onTouchStart?: (event: { evt: TouchEvent; target: { getStage: () => object } }) => void;
    onTouchMove?: (event: { evt: TouchEvent; target: { getStage: () => object } }) => void;
    onTouchEnd?: (event: { evt: TouchEvent }) => void;
  },
  setPointer(x: number, y: number) {
    this.pointer = { x, y };
  },
};

type MockDragTarget = {
  position: (position: { x: number; y: number }) => void;
  x: () => number;
  y: () => number;
  stopDrag: () => void;
  hit?: object;
  isAncestorOf: (node: object) => boolean;
};
type MockDragEvent = { evt?: Event; target: MockDragTarget; currentTarget?: MockDragTarget };

const mockKonvaNodes: Record<string, {
  hitKey?: string;
  getPosition: () => { x: number; y: number };
  setPosition: (position: { x: number; y: number }) => void;
  handlers: {
    onDragStart?: (event: MockDragEvent) => void;
    onDragMove?: (event: MockDragEvent) => void;
    onDragEnd?: (event: MockDragEvent) => void;
  };
}> = {};

const createKonvaTarget = (positionRef: {
  current: { x: number; y: number };
}) => ({
  position: ({ x, y }: { x: number; y: number }) => {
    positionRef.current = { x, y };
  },
  x: () => positionRef.current.x,
  y: () => positionRef.current.y,
  stopDrag: () => undefined,
  hit: undefined as object | undefined,
  isAncestorOf(node: object) { return this.hit === node; },
});

function startMockDrag(node: (typeof mockKonvaNodes)[string], target: MockDragTarget) {
  if (node.hitKey) {
    const hit = {
      getStage: () => ({}),
      getAttrs: () => ({ 'data-graphical-object-key': node.hitKey }),
      hasName: () => false,
      draggable: () => true,
      getParent: () => null,
    };
    target.hit = hit;
    mockStageApi.handlers.onMouseDown?.({ evt: new MouseEvent('mousedown', { button: 0 }), target: hit });
  }
  node.handlers.onDragStart?.({ evt: new Event('dragstart'), target });
}

function dragMockNode(node: (typeof mockKonvaNodes)[string], position: LocationBoundaryOrigin) {
  const target = createKonvaTarget({ current: node.getPosition() });
  act(() => {
    startMockDrag(node, target);
    target.position(position);
    node.handlers.onDragMove?.({ evt: new Event('mousemove'), target });
    node.handlers.onDragEnd?.({ evt: new Event('mouseup'), target });
  });
}

const stageCamera = () => {
  const stage = screen.getByTestId("konva-stage");
  return { x: Number(stage.getAttribute("data-x")), y: Number(stage.getAttribute("data-y")) };
};

/** A mouse pan gesture on the stage container, as the browser delivers it (#2115). */
function mousePointerDrag(from: { x: number; y: number }, to: { x: number; y: number }, button: 0 | 1) {
  const container = screen.getByTestId("konva-stage-container");
  const buttons = button === 1 ? 4 : 1;
  fireEvent.pointerDown(container, { pointerType: "mouse", pointerId: 7, button, buttons, clientX: from.x, clientY: from.y });
  fireEvent.pointerMove(container, { pointerType: "mouse", pointerId: 7, button: -1, buttons, clientX: to.x, clientY: to.y });
  fireEvent.pointerUp(container, { pointerType: "mouse", pointerId: 7, button, buttons: 0, clientX: to.x, clientY: to.y });
}

function plainStageDrag(from: { x: number; y: number }, to: { x: number; y: number }) {
  const target = { getStage() { return this; } };
  mockStageApi.setPointer(from.x, from.y);
  mockStageApi.handlers.onMouseDown?.({ evt: new MouseEvent("mousedown", { button: 0, buttons: 1 }), target });
  mockStageApi.setPointer(to.x, to.y);
  mockStageApi.handlers.onMouseMove?.({ evt: new MouseEvent("mousemove", { button: 0, buttons: 1 }), target });
  mockStageApi.handlers.onMouseUp?.({ evt: new MouseEvent("mouseup", { button: 0 }), target });
}

const LOCATION_EDIT_MODE_BANNER =
  "Flächenbearbeitung aktiv: Parzellen und Beete dieses Standorts können verschoben werden.";

const createTouchLikeEvent = (
  type: string,
  points: Array<{ clientX: number; clientY: number }>,
): TouchEvent => {
  const event = new Event(type, { bubbles: true, cancelable: true }) as TouchEvent;
  Object.defineProperty(event, "touches", {
    value: points,
    configurable: true,
  });
  return event;
};

vi.mock("../components/hierarchy/hooks/useHierarchyData", async importOriginal => ({
  ...await importOriginal<typeof import("../components/hierarchy/hooks/useHierarchyData")>(),
  useHierarchyData: () => mockUseHierarchyData(),
}));

vi.mock("../api/api", async () => {
  const actual =
    await vi.importActual<typeof import("../api/api")>("../api/api");
  return {
    ...actual,
    locationAPI: { ...actual.locationAPI, listAll: listAllLocationsMock },
    fieldAPI: { ...actual.fieldAPI, create: createFieldMock, listAll: listAllFieldsMock },
    bedAPI: {
      ...actual.bedAPI,
      create: createBedMock,
      bulkCreate: bulkCreateBedMock,
      listAll: listAllBedsMock,
    },
    plantingPlanAPI: { ...actual.plantingPlanAPI, listForArea: listAreaPlansMock },
    layoutAPI: {
      ...actual.layoutAPI,
      listByLocation: async (id: number) => {
        const { data } = await listByLocationMock();
        const layouts = { move_revision: 'layout-revision', ...data };
        storedLayouts.set(id, layouts);
        return { data: layouts };
      },
      moveByLocation: moveByLocationMock,
    },
  };
});

vi.mock("react-konva", async () => {
  const React = await import("react");

  type MockNodeProps = Record<string, unknown> & { children?: React.ReactNode };

  const MockNode = React.forwardRef<HTMLDivElement, MockNodeProps>(
    ({ children, ...props }, ref) => {
      const {
        cornerRadius,
        hitStrokeWidth,
        dragDistance,
        listening,
        scaleX,
        scaleY,
        onTap,
        onDragStart,
        onDragMove,
        onDragEnd,
        onDblTap,
        onDblClick,
        _useStrictMode,
        x,
        y,
        ...domProps
      } = props;
      void cornerRadius;
      void hitStrokeWidth;
      void dragDistance;
      void listening;
      void scaleX;
      void scaleY;
      void onTap;
      void onDblTap;
      void onDblClick;
      void _useStrictMode;

      const testId =
        typeof props["data-testid"] === "string" ? props["data-testid"] : null;
      const hitKey = typeof props["data-graphical-drag-key"] === "string" ? props["data-graphical-drag-key"] : undefined;
      const positionRef = React.useRef({
        x: Number(x ?? 0),
        y: Number(y ?? 0),
      });

      // react-konva applies node props during the commit, so the position must not lag behind it (#2932).
      React.useLayoutEffect(() => {
        positionRef.current = { x: Number(x ?? 0), y: Number(y ?? 0) };
      }, [x, y]);

      React.useEffect(() => {
        if (!testId) return;
        mockKonvaNodes[testId] = {
          hitKey,
          getPosition: () => positionRef.current,
          setPosition: (position) => {
            positionRef.current = position;
          },
          handlers: {
            onDragStart: typeof onDragStart === "function" ? ((event: MockDragEvent) =>
              (onDragStart as (event: MockDragEvent) => void)({ currentTarget: event.target, ...event })) : undefined,
            onDragMove: typeof onDragMove === "function" ? ((event: MockDragEvent) =>
              (onDragMove as (event: MockDragEvent) => void)({ currentTarget: event.target, ...event })) : undefined,
            onDragEnd: typeof onDragEnd === "function" ? ((event: MockDragEvent) =>
              (onDragEnd as (event: MockDragEvent) => void)({ currentTarget: event.target, ...event })) : undefined,
          },
        };
        return () => {
          delete mockKonvaNodes[testId];
        };
      }, [testId, hitKey, onDragStart, onDragMove, onDragEnd]);

      return (
        <div
          ref={ref}
          data-x={String(x ?? 0)}
          data-y={String(y ?? 0)}
          data-strict-mode={String(Boolean(_useStrictMode))}
          {...domProps}
        >
          {children}
        </div>
      );
    },
  );

  const MockStage = React.forwardRef<object, MockNodeProps>(
    (
      {
        children,
        onMouseDown,
        onMouseMove,
        onMouseUp,
        onClick,
        onTouchStart,
        onTouchMove,
        onTouchEnd,
        x,
        y,
        scaleX,
        scaleY,
        ...props
      },
      ref,
    ) => {
      React.useEffect(() => {
        mockStageApi.handlers.onMouseDown =
          onMouseDown as typeof mockStageApi.handlers.onMouseDown;
        mockStageApi.handlers.onMouseMove =
          onMouseMove as typeof mockStageApi.handlers.onMouseMove;
        mockStageApi.handlers.onMouseUp =
          onMouseUp as typeof mockStageApi.handlers.onMouseUp;
        mockStageApi.handlers.onClick =
          onClick as typeof mockStageApi.handlers.onClick;
        mockStageApi.handlers.onTouchStart =
          onTouchStart as typeof mockStageApi.handlers.onTouchStart;
        mockStageApi.handlers.onTouchMove =
          onTouchMove as typeof mockStageApi.handlers.onTouchMove;
        mockStageApi.handlers.onTouchEnd =
          onTouchEnd as typeof mockStageApi.handlers.onTouchEnd;
      }, [onClick, onMouseDown, onMouseMove, onMouseUp, onTouchEnd, onTouchMove, onTouchStart]);

      const containerRef = React.useRef<HTMLDivElement>(null);
      const contentRef = React.useRef<HTMLDivElement>(null);
      React.useImperativeHandle(ref, () => ({
        container: () => containerRef.current,
        getContent: () => contentRef.current,
        getPointerPosition: () => mockStageApi.pointer,
        getRelativePointerPosition: () => ({
          x: (mockStageApi.pointer.x - Number(x ?? 0)) / Number(scaleX ?? 1),
          y: (mockStageApi.pointer.y - Number(y ?? 0)) / Number(scaleY ?? 1),
        }),
        x: () => Number(x ?? 0), y: () => Number(y ?? 0), scaleX: () => Number(scaleX ?? 1),
        stopDrag: () => undefined,
        find: () => [],
        batchDraw: () => undefined,
      }));

      const stageTarget = {
        getStage: () => stageTarget,
        container: () => document.createElement('div'),
      };

      return (
        <div ref={containerRef} data-testid="konva-stage-container">
        <div
          ref={contentRef}
          data-testid="konva-stage"
          data-x={String(x ?? 0)}
          data-y={String(y ?? 0)}
          data-scale-x={String(scaleX ?? 1)}
          data-scale-y={String(scaleY ?? 1)}
          draggable={Boolean(props.draggable)}
          onMouseDown={(event) => {
            mockStageApi.setPointer(event.clientX, event.clientY);
            onMouseDown?.({ evt: event.nativeEvent, target: stageTarget });
          }}
          onMouseMove={(event) => {
            mockStageApi.setPointer(event.clientX, event.clientY);
            onMouseMove?.({ evt: event.nativeEvent, target: stageTarget });
          }}
          onMouseUp={(event) => {
            mockStageApi.setPointer(event.clientX, event.clientY);
            onMouseUp?.({ evt: event.nativeEvent, target: stageTarget });
          }}
          onTouchStart={(event) => {
            const touch = event.touches[0];
            if (touch) {
              mockStageApi.setPointer(touch.clientX, touch.clientY);
            }
            onTouchStart?.({ evt: event.nativeEvent, target: stageTarget });
          }}
          onTouchMove={(event) => {
            const touch = event.touches[0];
            if (touch) {
              mockStageApi.setPointer(touch.clientX, touch.clientY);
            }
            onTouchMove?.({ evt: event.nativeEvent, target: stageTarget });
          }}
          onTouchEnd={event => {
            onTouchEnd?.({ evt: event.nativeEvent });
          }}
        >
          {children}
        </div>
        </div>
      );
    },
  );

  return {
    Stage: MockStage,
    Layer: MockNode,
    Group: MockNode,
    Rect: MockNode,
    Line: MockNode,
    Text: ({
      text,
      listening,
      scaleX,
      scaleY,
      ...props
    }: Record<string, unknown> & { text?: string }) => {
      void listening;
      void scaleX;
      void scaleY;
      return <div {...props}>{text}</div>;
    },
    // The resize handles of an area whose measurements are open, e.g. the one area left selected after a drag (#2336).
    Transformer: React.forwardRef<object, MockNodeProps>((_props, ref) => {
      React.useImperativeHandle(ref, () => ({
        nodes: () => undefined, getLayer: () => null, stopTransform: () => undefined, getActiveAnchor: () => null,
      }));
      return null;
    }),
  };
});

async function renderGraphic(element: ReactElement) {
  const view = render(element);
  await screen.findByTestId('konva-stage');
  return view;
}

it.each(['light', 'dark'] as const)('keeps compact canvas tools and their active state available in the %s theme', mode => {
  const theme = createTheme({ palette: { mode, background: { paper: mode === 'light' ? '#fafafa' : '#121212' } } });
  const action = vi.fn();
  render(<ThemeProvider theme={theme}>
    <GraphicalCanvasTools width={375} height={600} fullscreen={false} onZoom={action} onFit={action}
      onFullscreen={action} onRotate={action} onTriggerChange={action} warnings={null}
      individualPlants={{ active: true, toggle: action }} />
  </ThemeProvider>);
  const toolbar = screen.getByTestId('graphical-canvas-tools');
  expect(toolbar).toHaveStyle({ backgroundColor: theme.palette.background.paper });
  fireEvent.click(screen.getByRole('button', { name: 'Weitere Grafikwerkzeuge' }));
  expect(screen.getByRole('button', { name: 'Einzelpflanzen', pressed: true })).toBeVisible();
  expect(screen.getByRole('button', { name: 'Ansicht um 90° nach rechts drehen' })).toBeVisible();
});

describe("GraphicalFields", async () => {
  const setViewportSize = (width: number, height: number): void => {
    Object.defineProperty(window, "innerWidth", {
      configurable: true,
      writable: true,
      value: width,
    });
    Object.defineProperty(window, "innerHeight", {
      configurable: true,
      writable: true,
      value: height,
    });
    act(() => {
      window.dispatchEvent(new Event("resize"));
    });
  };

  beforeEach(() => {
    setViewportSize(1280, 900);
    mockStageApi.setPointer(0, 0);
    mockStageApi.handlers = {};
    listByLocationMock.mockClear();
    createBedMock.mockReset();
    bulkCreateBedMock.mockReset();
    listAllLocationsMock.mockReset();
    listAllFieldsMock.mockReset();
    listAllBedsMock.mockReset();
    listAreaPlansMock.mockReset().mockResolvedValue({ results: [] });
    storedLayouts.clear();
    moveByLocationMock.mockReset().mockImplementation(async (id, body) => ({ data: committedLayout(id, body) }));
    Object.keys(mockKonvaNodes).forEach((key) => delete mockKonvaNodes[key]);
    mockUseHierarchyData.mockReturnValue({
      loading: false,
      error: null,
      fetchData: vi.fn().mockResolvedValue(undefined),
      applyRemoval: vi.fn(),
      locations: [{ id: 1, name: "Hof Nord" }],
      fields: [
        {
          id: 10,
          name: "Parzelle A",
          location: 1,
          area_sqm: 1200,
          width_m: 20,
          length_m: 40,
        },
      ],
      beds: [
        {
          id: 100,
          name: "Beet 1",
          field: 10,
          area_sqm: 80,
          width_m: 4,
          length_m: 10,
        },
      ],
    });
  });

  it('opens a non-modal bed preview from the keyboard and only navigates through Details', async () => {
    const onOpenDetails = vi.fn();
    await renderGraphic(<GraphicalFields canEditAreas onOpenDetails={onOpenDetails} />);
    const bed = await screen.findByRole('button', { name: 'Beet · Beet 1' });
    fireEvent.click(bed);
    expect(screen.getByRole('region', { name: 'Beet 1' })).toHaveFocus();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(onOpenDetails).not.toHaveBeenCalled();
    expect(listAreaPlansMock).not.toHaveBeenCalled();
    // The name, then its kind and parent, then its size, without a generic heading (#2124).
    const preview = screen.getByRole('region', { name: 'Beet 1' });
    expect(within(preview).getByRole('heading', { level: 2 })).toHaveTextContent(/^Beet 1$/);
    expect(within(preview).getByText('Beet · Parzelle A')).toBeVisible();
    expect(within(preview).getByText('10 × 4 m · 80 m²')).toBeVisible();
    expect(within(preview).queryByRole('button', { name: 'Mehrere auswählen' })).not.toBeInTheDocument();
    expect(within(preview).queryByRole('button', { name: 'Pflanzen hinzufügen' })).not.toBeInTheDocument();
    fireEvent.click(within(preview).getByRole('button', { name: 'Beetdetails öffnen' }));
    expect(onOpenDetails).toHaveBeenCalledWith('bed', 100);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('region', { name: 'Beet 1' })).not.toBeInTheDocument();
    expect(bed).toHaveFocus();
  });

  it('shows the selection in the sidebar instead of a floating popup and keeps the collapse (#1993)', async () => {
    await renderGraphic(<GraphicalFields canEditAreas />);
    const sidebar = await screen.findByRole('complementary', { name: 'Seitenleiste der Grafik' });
    fireEvent.click(await screen.findByRole('button', { name: 'Beet · Beet 1' }));
    const preview = screen.getByRole('region', { name: 'Beet 1' });
    expect(sidebar).toContainElement(preview);
    expect(within(sidebar).queryByRole('heading', { level: 1 })).not.toBeInTheDocument();
    fireEvent.click(within(sidebar).getByRole('button', { name: 'Seitenleiste einklappen' }));
    expect(sidebar).toHaveAttribute('data-expanded', 'false');
    expect(JSON.parse(window.localStorage.getItem('graphicalSidebar') ?? 'null')).toBe('collapsed');
    fireEvent.keyDown(document, { key: 'Escape' });
    fireEvent.click(await screen.findByRole('button', { name: 'Beet · Beet 1' }));
    // Selecting again keeps the explicit collapse.
    expect(sidebar).toHaveAttribute('data-expanded', 'false');
    fireEvent.click(within(sidebar).getByRole('button', { name: 'Seitenleiste ausklappen' }));
    expect(sidebar).toHaveAttribute('data-expanded', 'true');
    window.localStorage.removeItem('graphicalSidebar');
  });

  it('draws the selected bed and its parcel above their peers without saving (#2127)', async () => {
    const data = mockUseHierarchyData();
    const field = { ...data.fields[0], length_m: 10, width_m: 10 };
    const bed = data.beds[0];
    mockUseHierarchyData.mockReturnValue({ ...data,
      fields: [field, { ...field, id: 11, name: 'Parzelle B' }],
      beds: [bed, { ...bed, id: 101, name: 'Beet 2' }, { ...bed, id: 102, name: 'Beet 3', field: 11 }],
    });
    const drawOrder = (prefix: string) => screen.getAllByTestId(new RegExp(`^${prefix}-\\d+$`))
      .map(node => node.getAttribute('data-testid'));
    await renderGraphic(<GraphicalFields canEditAreas />);
    await screen.findByTestId('bed-group-102');
    expect(drawOrder('field-group')).toEqual(['field-group-10', 'field-group-11']);
    expect(drawOrder('bed-group')).toEqual(['bed-group-100', 'bed-group-101', 'bed-group-102']);
    const children = screen.getByTestId('bed-group-100').querySelectorAll('[data-testid]');
    fireEvent.click(screen.getByRole('button', { name: 'Beet · Beet 1' }));
    // The whole bed group with its fill, label and children moves; its parcel rises with it.
    expect(drawOrder('field-group')).toEqual(['field-group-11', 'field-group-10']);
    expect(drawOrder('bed-group')).toEqual(['bed-group-102', 'bed-group-101', 'bed-group-100']);
    expect(screen.getByTestId('bed-group-100').querySelectorAll('[data-testid]')).toHaveLength(children.length);
    expect(screen.getByTestId('bed-group-100')).toContainElement(screen.getByTestId('bed-rect-100'));
    expect(screen.getByTestId('graphical-object-highlight')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Beet · Beet 3' }));
    expect(drawOrder('field-group')).toEqual(['field-group-10', 'field-group-11']);
    expect(drawOrder('bed-group')).toEqual(['bed-group-100', 'bed-group-101', 'bed-group-102']);
    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByTestId('graphical-object-highlight')).not.toBeInTheDocument());
    expect(drawOrder('field-group')).toEqual(['field-group-10', 'field-group-11']);
    expect(drawOrder('bed-group')).toEqual(['bed-group-100', 'bed-group-101', 'bed-group-102']);
    expect(moveByLocationMock).not.toHaveBeenCalled();
  });

  it("keeps field world geometry identical between desktop and mobile viewport sizes", async () => {
    setViewportSize(1280, 900);
    const desktopRender = await renderGraphic(<GraphicalFields canEditAreas />);

    const desktopField = await screen.findByTestId("field-rect-10");
    const desktopGeometry = {
      x: screen.getByTestId("field-group-10").getAttribute("data-x"),
      y: desktopField.getAttribute("data-y"),
      width: desktopField.getAttribute("width"),
      height: desktopField.getAttribute("height"),
    };
    desktopRender.unmount();

    setViewportSize(375, 812);
    await renderGraphic(<GraphicalFields canEditAreas />);

    const mobileField = await screen.findByTestId("field-rect-10");
    const mobileGeometry = {
      x: screen.getByTestId("field-group-10").getAttribute("data-x"),
      y: mobileField.getAttribute("data-y"),
      width: mobileField.getAttribute("width"),
      height: mobileField.getAttribute("height"),
    };

    expect(mobileGeometry).toEqual(desktopGeometry);
  });

  it("defaults to horizontal lengths and restores the layout after four turns without saving", async () => {
    await renderGraphic(<GraphicalFields canEditAreas />);
    const field = await screen.findByTestId("field-rect-10");
    const bed = screen.getByTestId("bed-rect-100");
    expect(Number(field.getAttribute("width"))).toBeGreaterThan(Number(field.getAttribute("height")));
    expect(Number(bed.getAttribute("width"))).toBeGreaterThan(Number(bed.getAttribute("height")));
    const initial = mockKonvaNodes["bed-group-100"].getPosition();
    const originalWidth = bed.getAttribute("width");
    for (let i = 0; i < 4; i += 1) {
      fireEvent.click(screen.getByRole("button", { name: "Ansicht um 90° nach rechts drehen" }));
      for (const label of screen.queryAllByTestId(/^bed-label-/)) expect(label).toHaveAttribute("rotation", "0");
    }
    expect(mockKonvaNodes["bed-group-100"].getPosition()).toEqual(initial);
    expect(screen.getByTestId("bed-rect-100")).toHaveAttribute("width", originalWidth);
    expect(moveByLocationMock).not.toHaveBeenCalled();
  });

  it.each([0, 90, 180, 270] as const)("saves field and bed drags in stored coordinates at %s degrees", async rotation => {
    listByLocationMock.mockResolvedValueOnce({ data: {
      field_layouts: [{ field: 10, location: 1, x: 1200, y: 800, version: 1 }],
      bed_layouts: [{ bed: 100, location: 1, x: 100, y: 100, version: 1 }],
    } });
    await renderGraphic(<GraphicalFields canEditAreas />);
    await waitFor(() => expect(mockKonvaNodes["field-group-10"].getPosition().y).toBe(1200));
    if (rotation === 0) fireEvent.click(screen.getByRole("button", { name: "Ansicht um 90° nach links drehen" }));
    for (let angle = 90; angle < rotation; angle += 90) {
      fireEvent.click(screen.getByRole("button", { name: "Ansicht um 90° nach rechts drehen" }));
    }
    fireEvent.click(screen.getByRole("button", { name: "Flächen bearbeiten" }));
    const drag = (id: string) => {
      const node = mockKonvaNodes[id];
      const start = node.getPosition();
      dragMockNode(node, { x: start.x + 30, y: start.y + 10 });
    };
    drag("field-group-10");
    const [dx, dy] = ({ 0: [30, 10], 90: [10, -30], 180: [-30, -10], 270: [-10, 30] })[rotation]!;
    await waitFor(() => expect(storedLayouts.get(1)?.field_layouts[0]).toMatchObject({ field: 10, x: 1200 + dx, y: 800 + dy }));
    // Dragging the parcel leaves it selected; close its toolbar so dragging the bed moves the bed (#2742).
    fireEvent.keyDown(await screen.findByTestId("graphical-area-dimensions"), { key: 'Escape' });
    await waitFor(() => expect(screen.getByTestId("bed-group-100")).toHaveAttribute('draggable', 'true'));
    drag("bed-group-100");
    await waitFor(() => expect(moveByLocationMock).toHaveBeenLastCalledWith(1,
      expect.objectContaining({ kind: 'bed', ids: [100], revision: 'layout-revision' })));
    const saved = storedLayouts.get(1)!.bed_layouts[0];
    const quarterTurn = rotation === 90 || rotation === 270;
    const surface = screen.getByTestId("field-usable-area-10");
    const width = Number(surface.getAttribute("width"));
    const height = Number(surface.getAttribute("height"));
    expect(width / height).toBeCloseTo(quarterTurn ? 2 : 0.5);
    const displayStoredWidth = quarterTurn ? height : width;
    const displayStoredHeight = quarterTurn ? width : height;
    // Persisted coordinates still use the original 340 × 676 layout surface.
    expect(saved.x).toBeCloseTo(100 + dx * 340 / displayStoredWidth);
    expect(saved.y).toBeCloseTo(100 + dy * 676 / displayStoredHeight);
  });

  it.each(['light', 'dark'] as const)("uses the same physical outline and %s theme surface in view mode", async mode => {
    const paper = mode === 'light' ? '#fafafa' : '#121212';
    const theme = createTheme({ palette: { mode, background: { paper } } });
    await renderGraphic(<ThemeProvider theme={theme}><GraphicalFields canEditAreas /></ThemeProvider>);

    const field = await screen.findByTestId("field-rect-10");
    const usable = screen.getByTestId("field-usable-area-10");
    const geometry = (element: HTMLElement) => ({
      x: Number(element.getAttribute("data-x")),
      y: Number(element.getAttribute("data-y")),
      width: Number(element.getAttribute("width")),
      height: Number(element.getAttribute("height")),
    });
    const fieldBox = geometry(field);
    expect(screen.queryByTestId("field-margin-10")).not.toBeInTheDocument();
    expect(geometry(usable)).toEqual(fieldBox);
    expect(fieldBox).toEqual({ x: 0, y: 0, width: 720, height: 360 });
    expect(usable).toHaveAttribute("fill", paper);
  });

  it('finds separate screen positions for the site and both parcel names', async () => {
    const data = mockUseHierarchyData();
    const field = { ...data.fields[0], length_m: 10, width_m: 10 };
    mockUseHierarchyData.mockReturnValue({ ...data, beds: [],
      locations: [{ ...data.locations[0], length_m: 70, width_m: 40 }],
      fields: [field, { ...field, id: 11, name: 'Parzelle B' }],
    });
    listByLocationMock.mockResolvedValueOnce({ data: {
      location_boundary: { x: 120, y: 120 }, bed_layouts: [],
      field_layouts: [{ field: 10, location: 1, x: 120, y: 1200 }, { field: 11, location: 1, x: 120, y: 650 }],
    } });
    await renderGraphic(<GraphicalFields canEditAreas interactionMode="edit" />);
    const first = await screen.findByTestId('field-label-10');
    const second = screen.getByTestId('field-label-11');
    const site = screen.getByTestId('location-boundary-label-1');
    expect(first).toHaveTextContent('Parzelle A');
    expect(second).toHaveTextContent('Parzelle B');
    for (const parcel of [first, second]) {
      const separated = ([['x', 'width'], ['y', 'height']] as const).some(([axis, size]) => {
        const parcelStart = Number(parcel.getAttribute(axis));
        const siteStart = Number(site.getAttribute(axis));
        return parcelStart + Number(parcel.getAttribute(size)) <= siteStart
          || siteStart + Number(site.getAttribute(size)) <= parcelStart;
      });
      expect(separated).toBe(true);
    }
  });

  it("moves the usable area along with a dragged field", async () => {
    await renderGraphic(<GraphicalFields canEditAreas />);
    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "Flächen bearbeiten" }));
    });
    await screen.findByTestId("field-rect-10");
    const node = mockKonvaNodes["field-group-10"];
    const start = node.getPosition();
    const target = { current: { x: start.x + 40, y: start.y + 25 } };

    dragMockNode(node, target.current);

    await waitFor(() => {
      const field = screen.getByTestId("field-rect-10");
      const usable = screen.getByTestId("field-usable-area-10");
      expect(mockKonvaNodes["field-group-10"].getPosition().x).not.toBe(start.x);
      expect(screen.getByTestId("field-group-10")).toContainElement(usable);
      expect(Number(usable.getAttribute("data-x"))).toBe(Number(field.getAttribute("data-x")));
      expect(Number(usable.getAttribute("data-y"))).toBe(Number(field.getAttribute("data-y")));
    });
  }, 15000);

  it("keeps beds at their local offsets during the drag and restores a rejected drop", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    let rejectSave!: (error: Error) => void;
    moveByLocationMock.mockImplementationOnce(() => new Promise((_, reject) => { rejectSave = reject; }));
    try {
      await renderGraphic(<GraphicalFields canEditAreas />);
      await screen.findByTestId("bed-rect-100");
      fireEvent.click(screen.getByRole("button", { name: "Flächen bearbeiten" }));
      const node = mockKonvaNodes["field-group-10"];
      const from = node.getPosition();
      const bedOffset = mockKonvaNodes["bed-group-100"].getPosition();
      const target = { current: { ...from } };
      const drag = createKonvaTarget(target);
      act(() => startMockDrag(node, drag));
      for (const delta of [20, 40]) {
        target.current = { x: from.x + delta, y: from.y + delta };
        act(() => node.handlers.onDragMove?.({ evt: new Event("mousemove"), target: drag }));
        expect(target.current).not.toEqual(from);
        expect(mockKonvaNodes["bed-group-100"].getPosition()).toEqual(bedOffset);
        expect(screen.getByTestId("field-group-10")).toContainElement(screen.getByTestId("bed-rect-100"));
        expect(moveByLocationMock).not.toHaveBeenCalled();
      }
      act(() => node.handlers.onDragEnd?.({ evt: new Event("mouseup"), target: drag }));
      expect(mockKonvaNodes["field-group-10"].getPosition()).not.toEqual(from);
      expect(moveByLocationMock).toHaveBeenCalledTimes(1);
      expect(moveByLocationMock).toHaveBeenLastCalledWith(1, expect.objectContaining({ kind: 'field', ids: [10] }));

      await act(async () => rejectSave(new Error("Save rejected")));
      expect(mockKonvaNodes["field-group-10"].getPosition()).toEqual(from);
      expect(mockKonvaNodes["bed-group-100"].getPosition()).toEqual(bedOffset);
      expect(screen.getByText("Die Positionen konnten nicht gespeichert werden.")).toBeInTheDocument();
    } finally {
      log.mockRestore();
    }
  });

  it("restores a drop refused by the deploy write lock and says the app is being updated (#584)", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    moveByLocationMock.mockRejectedValueOnce((new AxiosError(
      "Service Unavailable", "ERR_BAD_RESPONSE", { method: "post" } as never, undefined, {
        status: 503, statusText: "Service Unavailable", headers: {}, config: {} as never,
        data: { code: "write_locked", detail: "OpenFarmPlanner is being updated.", retry_after: 60 },
      })));
    try {
      await renderGraphic(<GraphicalFields canEditAreas />);
      await screen.findByTestId("bed-rect-100");
      fireEvent.click(screen.getByRole("button", { name: "Flächen bearbeiten" }));
      const node = mockKonvaNodes["field-group-10"];
      const from = node.getPosition();
      dragMockNode(node, { x: from.x + 40, y: from.y + 25 });

      const alert = await screen.findByRole("alert");
      expect(alert).toHaveTextContent("Die Positionen konnten nicht gespeichert werden.");
      expect(alert).toHaveTextContent(
        "OpenFarmPlanner wird gerade aktualisiert. Du kannst gleich wieder speichern.",
      );
      expect(mockKonvaNodes["field-group-10"].getPosition()).toEqual(from);
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); });
      expect(moveByLocationMock).toHaveBeenCalledTimes(1);
    } finally {
      log.mockRestore();
    }
  });

  it("handles cancellation and ignores a bed drag bubbling through its parcel", async () => {
    await renderGraphic(<GraphicalFields canEditAreas />);
    await screen.findByTestId("bed-rect-100");
    fireEvent.click(screen.getByRole("button", { name: "Flächen bearbeiten" }));
    const node = mockKonvaNodes["field-group-10"];
    const { getPosition, handlers } = node;
    const from = getPosition();
    const target = { current: { x: from.x + 40, y: from.y + 25 } };
    const field = createKonvaTarget(target);
    const bed = createKonvaTarget({ current: { x: 10, y: 40 } });
    act(() => {
      startMockDrag(node, field);
      handlers.onDragMove?.({ evt: new Event('touchmove'), target: field });
      handlers.onDragEnd?.({ evt: new Event("mouseup"), target: bed, currentTarget: field });
      handlers.onDragEnd?.({ evt: new Event("touchcancel"), target: field });
    });
    expect(target.current).toEqual(from);
    expect(moveByLocationMock).not.toHaveBeenCalled();
  });

  it("waits for a dropped parcel to save when returning to the graphic", async () => {
    let completeSave!: () => void;
    moveByLocationMock.mockImplementationOnce((id, request) => new Promise((resolve) => {
      completeSave = () => {
        const data = committedLayout(id, request);
        listByLocationMock.mockResolvedValueOnce({ data });
        resolve({ data });
      };
    }));
    const firstView = await renderGraphic(<GraphicalFields canEditAreas />);
    await screen.findByTestId("field-group-10");
    fireEvent.click(screen.getByRole("button", { name: "Flächen bearbeiten" }));
    const node = mockKonvaNodes["field-group-10"];
    const from = node.getPosition();
    dragMockNode(node, { x: from.x + 40, y: from.y + 25 });
    const dropped = node.getPosition();
    firstView.unmount();

    render(<GraphicalFields canEditAreas />);
    expect(screen.getByRole("progressbar")).toBeInTheDocument();
    expect(listByLocationMock).toHaveBeenCalledTimes(1);
    await act(async () => completeSave());
    await screen.findByTestId("field-group-10");
    expect(mockKonvaNodes["field-group-10"].getPosition()).toEqual(dropped);
    expect(dropped).not.toEqual(from);
  });

  it("renders the edit mode toggle and allows toggling it by click", async () => {
    await renderGraphic(<GraphicalFields canEditAreas />);

    expect(await screen.findByRole("button", { name: "Flächen bearbeiten" })).toBeInTheDocument();
    expect(
      screen.queryByText(
        LOCATION_EDIT_MODE_BANNER,
      ),
    ).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Flächen bearbeiten" })).toHaveAttribute("aria-pressed", "false");

    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "Flächen bearbeiten" }));
    });

    expect(screen.getByRole("button", { name: "Flächen bearbeiten" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.queryByText(LOCATION_EDIT_MODE_BANNER)).not.toBeInTheDocument();
  }, 15000);

  it("renders fit-to-view and zoom controls", async () => {
    await renderGraphic(<GraphicalFields canEditAreas />);
    expect(await screen.findByRole("button", { name: "Flächen bearbeiten" })).toBeInTheDocument();

    expect(screen.getByRole("button", { name: "Hineinzoomen" })).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Herauszoomen" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Alles einpassen" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Vollbild öffnen" }),
    ).toBeInTheDocument();
  }, 15000);

  it("pans each way with arrows while Graphic has focus", async () => {
    await renderGraphic(<GraphicalFields canEditAreas />);
    const zoom = screen.getByRole('button', { name: 'Hineinzoomen' });
    for (let index = 0; index < 12; index++) fireEvent.click(zoom);
    const stage = screen.getByTestId('konva-stage');
    const x = () => Number(stage.getAttribute('data-x'));
    const y = () => Number(stage.getAttribute('data-y'));
    const initial = [x(), y()];

    fireEvent.keyDown(document.body, { key: 'ArrowLeft' });
    expect([x(), y()]).toEqual(initial);
    const workspace = stage.closest('[role="region"]')!;
    fireEvent.keyDown(workspace, { key: 'ArrowLeft' });
    expect(x()).toBeGreaterThan(initial[0]);
    fireEvent.keyDown(workspace, { key: 'ArrowRight' });
    expect(x()).toBeCloseTo(initial[0]);
    fireEvent.keyDown(workspace, { key: 'ArrowUp' });
    expect(y()).toBeGreaterThan(initial[1]);
    fireEvent.keyDown(workspace, { key: 'ArrowDown' });
    expect(y()).toBeCloseTo(initial[1]);
    expect(moveByLocationMock).not.toHaveBeenCalled();
  }, 15000);

  it("keeps dragging and the pressed state consistent with the edit mode toggle", async () => {
    await renderGraphic(<GraphicalFields canEditAreas />);

    expect(screen.getByRole("button", { name: "Flächen bearbeiten" })).toHaveAttribute("aria-pressed", "false");
    expect(await screen.findByTestId("field-group-10")).toHaveAttribute(
      "draggable",
      "false",
    );
    expect(screen.getByTestId("field-group-10")).toHaveAttribute(
      "data-strict-mode",
      "false",
    );

    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "Flächen bearbeiten" }));
    });

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Flächen bearbeiten" })).toHaveAttribute("aria-pressed", "true");
      expect(screen.getByTestId("field-group-10")).toHaveAttribute(
        "draggable",
        "true",
      );
    });
    expect(screen.queryByText(LOCATION_EDIT_MODE_BANNER)).not.toBeInTheDocument();
  }, 15000);

  it("renders and edits only the selected location with the controlled topbar mode", async () => {
    const data = mockUseHierarchyData();
    mockUseHierarchyData.mockReturnValue({ ...data,
      locations: [...data.locations, { id: 2, name: 'Hof Süd' }],
      fields: [...data.fields, { ...data.fields[0], id: 20, name: 'Parzelle B', location: 2 }],
    });
    const view = await renderGraphic(<GraphicalFields canEditAreas showModeToggle={false} selectedLocationId={2} interactionMode="view" />);
    expect(await screen.findByTestId('field-group-20')).toHaveAttribute('draggable', 'false');
    expect(screen.queryByTestId('field-rect-10')).not.toBeInTheDocument();
    expect(screen.getAllByTestId('konva-stage')).toHaveLength(1);
    expect(view.container.querySelector('.MuiAccordion-root')).toBeNull();
    view.rerender(<GraphicalFields canEditAreas showModeToggle={false} selectedLocationId={2} interactionMode="edit" />);
    expect(screen.getByTestId('field-group-20')).toHaveAttribute('draggable', 'true');
    expect(screen.queryByText(LOCATION_EDIT_MODE_BANNER)).not.toBeInTheDocument();
  });

  it("renders compact overlay zoom controls inside the graphic container", async () => {
    await renderGraphic(<GraphicalFields canEditAreas />);

    expect(screen.queryByText("Hineinzoomen")).not.toBeInTheDocument();
    expect(screen.queryByText("Herauszoomen")).not.toBeInTheDocument();
    expect(screen.queryByText("Alles einpassen")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Hineinzoomen" })).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Herauszoomen" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Alles einpassen" }),
    ).toBeInTheDocument();
  }, 15000);

  it("pans with a middle-button drag and draws a selection box on a plain drag in view mode (#2115)", async () => {
    await renderGraphic(<GraphicalFields canEditAreas />);

    act(() => {
      for (let i = 0; i < 12; i += 1) fireEvent.click(screen.getByRole("button", { name: "Hineinzoomen" }));
    });

    const start = stageCamera();
    expect(screen.getByTestId("konva-stage")).toHaveAttribute("draggable", "false");

    act(() => plainStageDrag({ x: 100, y: 120 }, { x: 165, y: 195 }));
    expect(stageCamera()).toEqual(start);

    act(() => mousePointerDrag({ x: 100, y: 120 }, { x: 165, y: 195 }, 1));
    expect(stageCamera()).toEqual({ x: start.x + 65, y: start.y + 75 });
  }, 15000);

  it("changes fit-to-view only on explicit trigger and keeps the viewport when switching modes", async () => {
    await renderGraphic(<GraphicalFields canEditAreas />);

    act(() => {
      for (let i = 0; i < 12; i += 1) fireEvent.click(screen.getByRole("button", { name: "Hineinzoomen" }));
    });

    const stage = screen.getByTestId("konva-stage");
    const initialX = Number(stage.getAttribute("data-x"));
    const initialY = Number(stage.getAttribute("data-y"));

    act(() => mousePointerDrag({ x: 40, y: 50 }, { x: 85, y: 105 }, 1));

    const movedStage = screen.getByTestId("konva-stage");
    const movedX = Number(movedStage.getAttribute("data-x"));
    const movedY = Number(movedStage.getAttribute("data-y"));
    expect(movedX).toBe(initialX + 45);
    expect(movedY).toBe(initialY + 55);

    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "Flächen bearbeiten" }));
      fireEvent.click(screen.getByRole("button", { name: "Ansicht" }));
    });

    const modeToggledStage = screen.getByTestId("konva-stage");
    expect(Number(modeToggledStage.getAttribute("data-x"))).toBe(movedX);
    expect(Number(modeToggledStage.getAttribute("data-y"))).toBe(movedY);

    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "Alles einpassen" }));
    });

    const resetStage = screen.getByTestId("konva-stage");
    expect(Number.isFinite(Number(resetStage.getAttribute("data-x")))).toBe(true);
    expect(Number.isFinite(Number(resetStage.getAttribute("data-y")))).toBe(true);
  }, 15000);

  it("draws a selection box instead of panning on a plain drag in edit mode and pans with Space + drag (#2115)", async () => {
    await renderGraphic(<GraphicalFields canEditAreas />);
    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "Flächen bearbeiten" }));
    });

    act(() => {
      for (let i = 0; i < 12; i += 1) fireEvent.click(screen.getByRole("button", { name: "Hineinzoomen" }));
    });

    const start = stageCamera();
    const fieldStartPosition = mockKonvaNodes["field-group-10"].getPosition();

    act(() => plainStageDrag({ x: 120, y: 140 }, { x: 180, y: 210 }));
    expect(stageCamera()).toEqual(start);

    // A primary drag without Space belongs to Konva: no pan.
    act(() => mousePointerDrag({ x: 120, y: 140 }, { x: 180, y: 210 }, 0));
    expect(stageCamera()).toEqual(start);

    const workspace = screen.getByRole("region", { name: "Standort: Hof Nord" });
    act(() => { workspace.focus(); });
    fireEvent.keyDown(workspace, { key: " ", code: "Space" });
    act(() => mousePointerDrag({ x: 120, y: 140 }, { x: 180, y: 210 }, 0));
    fireEvent.keyUp(workspace, { key: " ", code: "Space" });
    expect(stageCamera()).toEqual({ x: start.x + 60, y: start.y + 70 });
    expect(mockKonvaNodes["field-group-10"].getPosition()).toEqual(fieldStartPosition);

    // Released Space no longer pans.
    act(() => mousePointerDrag({ x: 120, y: 140 }, { x: 150, y: 150 }, 0));
    expect(stageCamera()).toEqual({ x: start.x + 60, y: start.y + 70 });
  }, 15000);

  it("offers the box tool only where touch input is available (#2115)", async () => {
    const { unmount } = await renderGraphic(<GraphicalFields canEditAreas />);
    expect(screen.queryByRole("button", { name: "Mit Rahmen auswählen" })).not.toBeInTheDocument();
    unmount();

    vi.stubGlobal("matchMedia", vi.fn().mockImplementation((query: string) => ({
      matches: query === "(any-pointer: coarse)", media: query, onchange: null,
      addEventListener: vi.fn(), removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })));
    await renderGraphic(<GraphicalFields canEditAreas />);
    expect(screen.getByRole("button", { name: "Mit Rahmen auswählen" })).toBeInTheDocument();
  }, 15000);

  it("leaves Space to text fields and ends a pan on Escape (#2115)", async () => {
    await renderGraphic(<GraphicalFields canEditAreas />);
    act(() => {
      for (let i = 0; i < 12; i += 1) fireEvent.click(screen.getByRole("button", { name: "Hineinzoomen" }));
    });
    const start = stageCamera();
    const input = document.createElement("input");
    document.body.appendChild(input);
    try {
      act(() => { input.focus(); });
      const space = fireEvent.keyDown(input, { key: " ", code: "Space" });
      expect(space).toBe(true);
      act(() => mousePointerDrag({ x: 100, y: 100 }, { x: 140, y: 130 }, 0));
      fireEvent.keyUp(input, { key: " ", code: "Space" });
      expect(stageCamera()).toEqual(start);
    } finally {
      input.remove();
    }

    const container = screen.getByTestId("konva-stage-container");
    act(() => {
      fireEvent.pointerDown(container, { pointerType: "mouse", pointerId: 3, button: 1, buttons: 4, clientX: 100, clientY: 100 });
      fireEvent.pointerMove(container, { pointerType: "mouse", pointerId: 3, buttons: 4, clientX: 120, clientY: 110 });
    });
    expect(stageCamera()).toEqual({ x: start.x + 20, y: start.y + 10 });
    fireEvent.keyDown(window, { key: "Escape" });
    act(() => {
      fireEvent.pointerMove(container, { pointerType: "mouse", pointerId: 3, buttons: 4, clientX: 200, clientY: 200 });
      fireEvent.pointerUp(container, { pointerType: "mouse", pointerId: 3, button: 1, buttons: 0, clientX: 200, clientY: 200 });
    });
    expect(stageCamera()).toEqual({ x: start.x + 20, y: start.y + 10 });
  }, 15000);

  it("does not start panning in edit mode when pointer down starts on an interactive object", async () => {
    await renderGraphic(<GraphicalFields canEditAreas />);
    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "Flächen bearbeiten" }));
    });

    const stage = screen.getByTestId("konva-stage");
    const startX = Number(stage.getAttribute("data-x"));
    const startY = Number(stage.getAttribute("data-y"));
    const stageObject = { container: () => ({ style: {} }) };
    const nonStageTarget = {
      getStage: () => stageObject, hasName: () => false, draggable: () => true, getParent: () => null,
      getAttrs: () => ({ 'data-graphical-object-key': 'field:10' }),
    };

    act(() => {
      mockStageApi.setPointer(120, 140);
      mockStageApi.handlers.onMouseDown?.({
        evt: new MouseEvent("mousedown", { button: 0 }),
        target: nonStageTarget,
      });
      mockStageApi.setPointer(190, 240);
      mockStageApi.handlers.onMouseMove?.({
        evt: new MouseEvent("mousemove", { button: 0 }),
        target: nonStageTarget,
      });
      mockStageApi.handlers.onMouseUp?.({
        evt: new MouseEvent("mouseup", { button: 0 }),
        target: nonStageTarget,
      });
    });

    expect(Number(screen.getByTestId("konva-stage").getAttribute("data-x"))).toBe(startX);
    expect(Number(screen.getByTestId("konva-stage").getAttribute("data-y"))).toBe(startY);
  }, 15000);

  it("does not pan on mouse or touch drags starting on a draggable draft stem (#2938, #2996)", async () => {
    await renderGraphic(<GraphicalFields canEditAreas />);

    const stage = screen.getByTestId("konva-stage");
    const startX = Number(stage.getAttribute("data-x"));
    const startY = Number(stage.getAttribute("data-y"));
    const stageObject = { container: () => ({ style: {} }) };
    const draftStemTarget = {
      getStage: () => stageObject,
      hasName: () => false,
      draggable: () => false,
      getAttr: (name: string) => (name === "data-draft-stem" ? true : undefined),
      getAttrs: () => ({ "data-graphical-object-key": "plant:stem-1", "data-draft-stem": true }),
      getParent: () => ({ draggable: () => true, getAttrs: () => ({}) }),
    };

    act(() => {
      mockStageApi.setPointer(120, 140);
      mockStageApi.handlers.onMouseDown?.({
        evt: new MouseEvent("mousedown", { button: 0, buttons: 1 }),
        target: draftStemTarget,
      });
      mockStageApi.setPointer(190, 240);
      mockStageApi.handlers.onMouseMove?.({
        evt: new MouseEvent("mousemove", { button: 0, buttons: 1 }),
        target: draftStemTarget,
      });
      mockStageApi.handlers.onMouseUp?.({
        evt: new MouseEvent("mouseup", { button: 0 }),
        target: draftStemTarget,
      });
    });

    expect(Number(screen.getByTestId("konva-stage").getAttribute("data-x"))).toBe(startX);
    expect(Number(screen.getByTestId("konva-stage").getAttribute("data-y"))).toBe(startY);

    act(() => {
      mockStageApi.setPointer(120, 140);
      mockStageApi.handlers.onTouchStart?.({
        evt: createTouchLikeEvent("touchstart", [{ clientX: 120, clientY: 140 }]),
        target: draftStemTarget,
      });
      mockStageApi.setPointer(190, 240);
      mockStageApi.handlers.onTouchMove?.({
        evt: createTouchLikeEvent("touchmove", [{ clientX: 190, clientY: 240 }]),
        target: draftStemTarget,
      });
      mockStageApi.handlers.onTouchEnd?.({
        evt: createTouchLikeEvent("touchend", []),
      });
    });

    expect(Number(screen.getByTestId("konva-stage").getAttribute("data-x"))).toBe(startX);
    expect(Number(screen.getByTestId("konva-stage").getAttribute("data-y"))).toBe(startY);
  }, 15000);

  it("supports one-finger touch panning on empty canvas in edit mode", async () => {
    await renderGraphic(<GraphicalFields canEditAreas />);
    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "Flächen bearbeiten" }));
    });

    act(() => {
      for (let i = 0; i < 12; i += 1) fireEvent.click(screen.getByRole("button", { name: "Hineinzoomen" }));
    });

    const stage = screen.getByTestId("konva-stage");
    const startX = Number(stage.getAttribute("data-x"));
    const startY = Number(stage.getAttribute("data-y"));
    const stageTarget = {
      getStage() {
        return this;
      },
    };

    act(() => {
      mockStageApi.setPointer(80, 100);
      mockStageApi.handlers.onTouchStart?.({
        evt: createTouchLikeEvent("touchstart", [{ clientX: 80, clientY: 100 }]),
        target: stageTarget,
      });
      mockStageApi.setPointer(140, 155);
      mockStageApi.handlers.onTouchMove?.({
        evt: createTouchLikeEvent("touchmove", [{ clientX: 140, clientY: 155 }]),
        target: stageTarget,
      });
      mockStageApi.handlers.onTouchEnd?.({ evt: createTouchLikeEvent("touchend", []) });
    });

    expect(Number(screen.getByTestId("konva-stage").getAttribute("data-x"))).toBeGreaterThanOrEqual(startX);
    expect(Number(screen.getByTestId("konva-stage").getAttribute("data-y"))).toBeGreaterThanOrEqual(startY);
  }, 15000);

  it("prevents object dragging in view mode and keeps the object position unchanged", async () => {
    await renderGraphic(<GraphicalFields canEditAreas />);

    const fieldRect = await screen.findByTestId("field-group-10");
    expect(fieldRect).toHaveAttribute("draggable", "false");

    const node = mockKonvaNodes["field-group-10"];
    const startPosition = node.getPosition();
    node.setPosition({ x: startPosition.x + 50, y: startPosition.y + 30 });

    act(() => {
      node.handlers.onDragMove?.({
        evt: new Event("drag"),
        target: createKonvaTarget({ current: node.getPosition() }),
      });
      node.handlers.onDragEnd?.({
        evt: new Event("dragend"),
        target: createKonvaTarget({ current: node.getPosition() }),
      });
    });

    expect(node.getPosition()).toEqual({
      x: startPosition.x + 50,
      y: startPosition.y + 30,
    });

    await waitFor(() => {
      expect(screen.getByTestId("field-group-10")).toHaveAttribute(
        "data-x",
        String(startPosition.x),
      );
      expect(screen.getByTestId("field-group-10")).toHaveAttribute(
        "data-y",
        String(startPosition.y),
      );
    });
  }, 15000);

  it("allows object dragging in edit mode and persists the updated position", async () => {
    await renderGraphic(<GraphicalFields canEditAreas />);
    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "Flächen bearbeiten" }));
    });

    const fieldRect = await screen.findByTestId("field-group-10");
    expect(fieldRect).toHaveAttribute("draggable", "true");
    expect(fieldRect).toHaveAttribute("data-strict-mode", "false");

    const node = mockKonvaNodes["field-group-10"];
    const startPosition = node.getPosition();
    const dragTargetRef = {
      current: { x: startPosition.x + 40, y: startPosition.y + 25 },
    };

    dragMockNode(node, dragTargetRef.current);

    await waitFor(() => {
      const moved = screen.getByTestId("field-group-10");
      expect(Number(moved.getAttribute("data-x"))).not.toBe(startPosition.x);
      expect(Number(moved.getAttribute("data-y"))).not.toBe(startPosition.y);
    });
  }, 15000);

  describe("location boundary", () => {
    // Field 10 is 20 × 40 m, i.e. 360 × 720 stored canvas units at 18 per metre.
    const FIELD_SIZE = { width: 360, height: 720 };
    const withLocationSize = (width_m: number, length_m: number) => {
      const data = mockUseHierarchyData();
      mockUseHierarchyData.mockReturnValue({
        ...data,
        locations: [{ id: 1, name: "Hof Nord", width_m, length_m }],
      });
    };
    const dragField = (dx: number, dy: number) => {
      const node = mockKonvaNodes["field-group-10"];
      const start = node.getPosition();
      dragMockNode(node, { x: start.x + dx, y: start.y + dy });
    };
    const lastSavedField = async (): Promise<FieldLayoutEntry> => {
      await waitFor(() => expect(moveByLocationMock).toHaveBeenLastCalledWith(1, expect.objectContaining({ kind: 'field' })));
      await waitFor(() => expect(screen.getByTestId('field-group-10')).toHaveAttribute('draggable', 'true'));
      return storedLayouts.get(1)!.field_layouts[0];
    };
    const enterEditMode = () => fireEvent.click(screen.getByRole("button", { name: "Flächen bearbeiten" }));

    it.each([0, 90] as const)("keeps a dragged plot inside the fixed boundary at %s degrees", async (rotation) => {
      withLocationSize(30, 60);
      listByLocationMock.mockResolvedValueOnce({ data: {
        field_layouts: [{ field: 10, location: 1, x: 1100, y: 800, version: 1 }],
        bed_layouts: [{ bed: 100, location: 1, x: 40, y: 40, version: 1 }],
        location_boundary: { x: 1000, y: 700 },
      } });
      await renderGraphic(<GraphicalFields canEditAreas />);
      await screen.findByTestId("location-boundary-1");
      if (rotation === 0) fireEvent.click(screen.getByRole("button", { name: "Ansicht um 90° nach links drehen" }));
      const boundaryBefore = screen.getByTestId("location-boundary-1").outerHTML;
      enterEditMode();

      // Boundary 540 × 1080 at (1000, 700): x may run 1000..1180, y 700..1060.
      for (const [dx, dy] of [[5000, 5000], [-5000, -5000], [5000, -5000], [-5000, 5000]] as const) {
        moveByLocationMock.mockClear();
        dragField(dx, dy);
        const saved = await lastSavedField();
        expect([1000, 1180]).toContain(Math.round(saved.x));
        expect([700, 1060]).toContain(Math.round(saved.y));
      }
      // A saved origin is never re-sent and the boundary does not move.
      expect(moveByLocationMock.mock.calls.some(([, body]) => "location_boundary" in body)).toBe(false);
      expect(screen.getByTestId("location-boundary-1").outerHTML).toBe(boundaryBefore);
      expect(screen.queryByTestId("location-boundary-overflow-hint")).not.toBeInTheDocument();
    });

    it("moves the beds with their plot", async () => {
      withLocationSize(30, 60);
      listByLocationMock.mockResolvedValueOnce({ data: {
        field_layouts: [{ field: 10, location: 1, x: 1100, y: 800, version: 1 }],
        bed_layouts: [{ bed: 100, location: 1, x: 40, y: 40, version: 1 }],
        location_boundary: { x: 1000, y: 700 },
      } });
      await renderGraphic(<GraphicalFields canEditAreas />);
      await screen.findByTestId("location-boundary-1");
      const offset = () => mockKonvaNodes["bed-group-100"].getPosition();
      expect(screen.getByTestId("field-group-10")).toContainElement(screen.getByTestId("bed-rect-100"));
      const before = offset();
      enterEditMode();
      dragField(5000, 5000);
      await lastSavedField();
      await waitFor(() => expect(offset()).toEqual(before));
      expect(moveByLocationMock.mock.calls.every(([, body]) => body.kind === 'field')).toBe(true);
    });

    it("fixes the boundary where it is drawn the first time a plot moves", async () => {
      withLocationSize(30, 60);
      listByLocationMock.mockResolvedValueOnce({ data: {
        field_layouts: [{ field: 10, location: 1, x: 1100, y: 800, version: 1 }],
        bed_layouts: [],
      } });
      await renderGraphic(<GraphicalFields canEditAreas />);
      await screen.findByTestId("location-boundary-1");
      enterEditMode();

      // Without a saved origin the boundary starts at the plot (1100, 800).
      dragField(5000, 5000);
      await waitFor(() => expect(storedLayouts.get(1)?.location_boundary).toEqual({ x: 1100, y: 800 }));
      // At the default quarter turn view +x/+y is stored -y/+x; boundary 540 × 1080.
      const saved = await lastSavedField();
      expect([Math.round(saved.x), Math.round(saved.y)]).toEqual([1280, 800]);

      // The plot left the corner, yet the boundary stays put: it can reach x 1100 again.
      moveByLocationMock.mockClear();
      dragField(-5000, -5000);
      const back = await lastSavedField();
      expect([Math.round(back.x), Math.round(back.y)]).toEqual([1100, 1160]);
      expect(moveByLocationMock.mock.calls.some(([, body]) => "location_boundary" in body)).toBe(false);
    });

    it("flags but does not move a plot that lies outside, and pulls it in once dragged", async () => {
      withLocationSize(30, 60);
      listByLocationMock.mockResolvedValueOnce({ data: {
        field_layouts: [{ field: 10, location: 1, x: 3000, y: 3000, version: 1 }],
        bed_layouts: [],
        location_boundary: { x: 1000, y: 700 },
      } });
      await renderGraphic(<GraphicalFields canEditAreas />);
      const field = await screen.findByTestId("field-rect-10");
      expect(field).toHaveAttribute("data-outside-location", "true");
      expect(screen.getByTestId("location-boundary-overflow-hint")).toBeInTheDocument();
      expect(moveByLocationMock).not.toHaveBeenCalled();

      enterEditMode();
      dragField(1, 1);
      const saved = await lastSavedField();
      expect(saved.x).toBeGreaterThanOrEqual(1000);
      expect(saved.x + FIELD_SIZE.width).toBeLessThanOrEqual(1000 + 540);
      expect(saved.y).toBeGreaterThanOrEqual(700);
      expect(saved.y + FIELD_SIZE.height).toBeLessThanOrEqual(700 + 1080);
      await waitFor(() => expect(screen.queryByTestId("location-boundary-overflow-hint")).not.toBeInTheDocument());
    });

    it("lets a plot larger than the site slide only while it covers the site", async () => {
      // 10 m wide (180 units) is narrower than the 360-unit plot.
      withLocationSize(10, 60);
      listByLocationMock.mockResolvedValueOnce({ data: {
        field_layouts: [{ field: 10, location: 1, x: 910, y: 800, version: 1 }],
        bed_layouts: [],
        location_boundary: { x: 1000, y: 700 },
      } });
      await renderGraphic(<GraphicalFields canEditAreas />);
      await screen.findByTestId("location-boundary-1");
      expect(screen.getByTestId("field-rect-10")).toHaveAttribute("data-outside-location", "true");
      fireEvent.click(screen.getByRole("button", { name: "Ansicht um 90° nach links drehen" }));
      enterEditMode();

      for (const dx of [5000, -5000]) {
        moveByLocationMock.mockClear();
        dragField(dx, 0);
        const saved = await lastSavedField();
        // Allowed x: 1000 + 180 - 360 = 820 up to 1000.
        expect([820, 1000]).toContain(Math.round(saved.x));
      }
      expect(screen.getByTestId("location-boundary-overflow-hint")).toBeInTheDocument();
    });

    it("keeps the free workspace when the location has no dimensions", async () => {
      listByLocationMock.mockResolvedValueOnce({ data: {
        field_layouts: [{ field: 10, location: 1, x: 1100, y: 800, version: 1 }],
        bed_layouts: [],
      } });
      await renderGraphic(<GraphicalFields canEditAreas />);
      await screen.findByTestId("field-rect-10");
      expect(screen.queryByTestId("location-boundary-1")).not.toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: "Ansicht um 90° nach links drehen" }));
      enterEditMode();
      dragField(3000, 2000);
      const saved = await lastSavedField();
      expect([Math.round(saved.x), Math.round(saved.y)]).toEqual([4100, 2800]);
      expect(moveByLocationMock.mock.calls.some(([, body]) => "location_boundary" in body)).toBe(false);
    });
  });

  it("supports large horizontal and vertical placement range without early boundary clipping", async () => {
    await renderGraphic(<GraphicalFields canEditAreas />);
    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "Flächen bearbeiten" }));
    });

    const node = mockKonvaNodes["field-group-10"];
    const dragTargetRef = {
      current: { x: 10000, y: 120 },
    };

    dragMockNode(node, dragTargetRef.current);

    await waitFor(() => {
      const moved = screen.getByTestId("field-group-10");
      expect(Number(moved.getAttribute("data-x"))).toBeGreaterThan(9000);
      expect(Number(moved.getAttribute("data-y"))).toBeLessThan(1000);
    });
  }, 15000);

  it("persists layout changes only in edit mode", async () => {
    await renderGraphic(<GraphicalFields canEditAreas />);

    const viewNode = mockKonvaNodes["field-group-10"];
    act(() => {
      viewNode.handlers.onDragEnd?.({
        evt: new Event("dragend"),
        target: createKonvaTarget({
          current: {
            x: viewNode.getPosition().x + 25,
            y: viewNode.getPosition().y + 15,
          },
        }),
      });
    });

    await waitFor(() => {
      expect(moveByLocationMock).not.toHaveBeenCalled();
    });

    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "Flächen bearbeiten" }));
    });

    const editNode = mockKonvaNodes["field-group-10"];
    const position = editNode.getPosition();
    dragMockNode(editNode, { x: position.x + 25, y: position.y + 15 });

    await waitFor(() => {
      expect(moveByLocationMock).toHaveBeenCalledTimes(1);
    });
  }, 15000);

  it("stops active edit interactions cleanly when switching back to view mode", async () => {
    await renderGraphic(<GraphicalFields canEditAreas />);
    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "Flächen bearbeiten" }));
    });

    const node = mockKonvaNodes["field-group-10"];
    const startPosition = node.getPosition();
    const dragTargetRef = {
      current: { x: startPosition.x + 35, y: startPosition.y + 20 },
    };

    act(() => {
      node.handlers.onDragMove?.({
        evt: new Event("drag"),
        target: createKonvaTarget(dragTargetRef),
      });
    });

    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "Ansicht" }));
    });

    await waitFor(() => {
      const resetNode = screen.getByTestId("field-group-10");
      expect(resetNode).toHaveAttribute("draggable", "false");
      expect(resetNode).toHaveAttribute("data-x", String(startPosition.x));
      expect(resetNode).toHaveAttribute("data-y", String(startPosition.y));
    });
  }, 15000);

  it("toggles edit mode via Alt+E but ignores the shortcut while typing in an input", async () => {
    await renderGraphic(<GraphicalFields canEditAreas />);
    await screen.findByRole("button", { name: "Flächen bearbeiten" });
    expect(screen.getByRole("button", { name: "Flächen bearbeiten" })).toHaveAttribute("aria-pressed", "false");

    act(() => {
      fireEvent.keyDown(window, { key: "e", altKey: true });
    });

    expect(screen.getByRole("button", { name: "Flächen bearbeiten" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.queryByText(LOCATION_EDIT_MODE_BANNER)).not.toBeInTheDocument();

    const input = document.createElement("input");
    document.body.appendChild(input);
    input.focus();

    act(() => {
      fireEvent.keyDown(window, { key: "e", altKey: true });
    });

    expect(screen.getByRole("button", { name: "Flächen bearbeiten" })).toHaveAttribute("aria-pressed", "true");

    input.blur();
    document.body.removeChild(input);
  }, 15000);
  it('retains each location camera and rotation across location and list/graphic switches', async () => {
    const data = mockUseHierarchyData();
    mockUseHierarchyData.mockReturnValue({ ...data,
      locations: [...data.locations, { id: 2, name: 'Hof Süd' }],
      fields: [...data.fields, { ...data.fields[0], id: 20, location: 2 }],
    });
    function Workspace() {
      const [selected, select] = useState(1);
      const [visible, show] = useState(true);
      const [camera, setCamera] = useState<GraphicalCameraState>({ viewports: {}, rotations: {} });
      return <>
        <button onClick={() => select(id => id === 1 ? 2 : 1)}>Switch location</button>
        <button onClick={() => show(value => !value)}>Switch representation</button>
        {visible ? <GraphicalFields canEditAreas selectedLocationId={selected} cameraState={camera} onCameraStateChange={setCamera} /> : null}
      </>;
    }
    render(<Workspace />);
    await screen.findByTestId('field-rect-10');
    fireEvent.click(screen.getByRole('button', { name: 'Ansicht um 90° nach rechts drehen' }));
    for (let index = 0; index < 10; index++) fireEvent.click(screen.getByRole('button', { name: 'Hineinzoomen' }));
    fireEvent.keyDown(screen.getByTestId('konva-stage'), { key: 'ArrowLeft' });
    const camera = () => {
      const stage = screen.getByTestId('konva-stage');
      return ['data-scale-x', 'data-x', 'data-y'].map(attribute => stage.getAttribute(attribute));
    };
    const firstCamera = camera();
    const firstGeometry = screen.getByTestId('field-rect-10').getAttribute('width');
    fireEvent.click(screen.getByRole('button', { name: 'Switch location' }));
    await screen.findByTestId('field-rect-20');
    expect(screen.queryByTestId('field-rect-10')).not.toBeInTheDocument();
    expect(camera()).not.toEqual(firstCamera);
    fireEvent.click(screen.getByRole('button', { name: 'Switch location' }));
    await screen.findByTestId('field-rect-10');
    expect(camera()).toEqual(firstCamera);
    expect(screen.getByTestId('field-rect-10').getAttribute('width')).toBe(firstGeometry);
    fireEvent.click(screen.getByRole('button', { name: 'Switch representation' }));
    expect(screen.queryByTestId('konva-stage')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Switch representation' }));
    await screen.findByTestId('field-rect-10');
    expect(camera()).toEqual(firstCamera);
    expect(screen.getByTestId('field-rect-10').getAttribute('width')).toBe(firstGeometry);
    expect(moveByLocationMock).not.toHaveBeenCalled();
  });

  it('falls back to an available location when the selected location was removed', async () => {
    await renderGraphic(<GraphicalFields canEditAreas selectedLocationId={99} />);
    expect(await screen.findByTestId('field-rect-10')).toBeInTheDocument();
    expect(screen.getAllByTestId('konva-stage')).toHaveLength(1);
    expect(screen.getByRole('region', { name: 'Standort: Hof Nord' })).toBeInTheDocument();
    expect(moveByLocationMock).not.toHaveBeenCalled();
  });

  it('waits for saved layouts before showing a remembered camera', async () => {
    let release: (result: { data: LayoutData }) => void = () => {};
    const pending = new Promise<{ data: LayoutData }>(resolve => { release = resolve; });
    listByLocationMock.mockReturnValueOnce(pending);
    render(<GraphicalFields canEditAreas cameraState={{ viewports: { 1: { scale: 2, x: -100, y: -200 } }, rotations: {} }} />);
    expect(screen.getByRole('progressbar')).toBeInTheDocument();
    expect(screen.queryByTestId('konva-stage')).not.toBeInTheDocument();
    await act(async () => { release({ data: { bed_layouts: [], field_layouts: [] } }); });
    expect(await screen.findByTestId('konva-stage')).toHaveAttribute('data-scale-x', '2');
    expect(screen.getByTestId('konva-stage')).toHaveAttribute('data-x', '-100');
  });

  it('reports a failed layout fetch and retries without exposing an editable fallback layout', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      listByLocationMock.mockRejectedValueOnce(new Error('Temporary layout failure'));
      render(<GraphicalFields canEditAreas interactionMode="edit" />);
      expect(await screen.findByRole('alert')).toHaveTextContent('Die Grafik konnte nicht geladen werden. Versuche es erneut.');
      expect(screen.queryByTestId('konva-stage')).not.toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Erneut versuchen' }));
      expect(await screen.findByTestId('konva-stage')).toBeInTheDocument();
      expect(listByLocationMock).toHaveBeenCalledTimes(2);
      expect(moveByLocationMock).not.toHaveBeenCalled();
    } finally { log.mockRestore(); }
  });

  it('places a new parcel inside an empty 20 × 15 m location boundary and blocks oversized drafts without fallback (#2486)', async () => {
    const data = mockUseHierarchyData();
    mockUseHierarchyData.mockReturnValue({
      ...data,
      locations: [{ id: 1, name: 'Hof Nord', length_m: 20, width_m: 15 }],
      fields: [],
      beds: [],
    });
    listByLocationMock.mockResolvedValueOnce({
      data: { field_layouts: [], bed_layouts: [], location_boundary: { x: 10000, y: 10000 } },
    });
    await renderGraphic(<GraphicalFields canEditAreas interactionMode="edit" />);
    await screen.findByTestId('location-boundary-1');

    fireEvent.click(screen.getByRole('button', { name: 'Parzelle hinzufügen' }));
    const panel = await screen.findByRole('region', { name: 'Neue Parzelle' });
    fireEvent.change(within(panel).getByRole('textbox', { name: 'Name' }), { target: { value: 'esf' } });
    fireEvent.change(within(panel).getByRole('textbox', { name: 'Länge (m)' }), { target: { value: '10' } });
    fireEvent.change(within(panel).getByRole('textbox', { name: 'Breite (m)' }), { target: { value: '4,5' } });

    const preview = await screen.findByTestId('field-rect--1');
    expect(preview).not.toHaveAttribute('data-outside-location', 'true');
    expect(screen.queryByTestId('location-boundary-overflow-hint')).not.toBeInTheDocument();
    expect(within(panel).queryByTestId('graphical-area-draft-no-fit')).not.toBeInTheDocument();
    expect(within(panel).getByRole('button', { name: 'Speichern' })).toBeEnabled();

    // Oversized dimensions keep the draft open, omit any out-of-bounds automatic fallback, and show field errors on Save (#2711).
    const lengthInput = within(panel).getByRole('textbox', { name: 'Länge (m)' });
    const widthInput = within(panel).getByRole('textbox', { name: 'Breite (m)' });
    const saveButton = within(panel).getByRole('button', { name: 'Speichern' });
    fireEvent.change(lengthInput, { target: { value: '25' } });
    expect(await within(panel).findByTestId('graphical-area-draft-no-fit')).toBeInTheDocument();
    expect(screen.queryByTestId('field-rect--1')).not.toBeInTheDocument();
    expect(saveButton).toBeEnabled();
    fireEvent.click(saveButton);
    expect(lengthInput).toHaveAttribute('aria-invalid', 'true');
    expect(widthInput).toHaveAttribute('aria-invalid', 'true');
    await waitFor(() => expect(lengthInput).toHaveFocus());
    expect(within(panel).getByTestId('graphical-area-draft-no-fit')).toBeInTheDocument();

    // Revising back to a fitting length restores the in-bounds preview and clears field errors.
    fireEvent.change(lengthInput, { target: { value: '12' } });
    expect(await screen.findByTestId('field-rect--1')).not.toHaveAttribute('data-outside-location', 'true');
    expect(within(panel).queryByTestId('graphical-area-draft-no-fit')).not.toBeInTheDocument();
    expect(lengthInput).toHaveAttribute('aria-invalid', 'false');
    expect(widthInput).toHaveAttribute('aria-invalid', 'false');
    expect(saveButton).toBeEnabled();

    // Escape closes the creation form without writing and restores normal edit mode.
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Neue Parzelle' })).not.toBeInTheDocument());
    expect(screen.queryByTestId('field-rect--1')).not.toBeInTheDocument();
  });

  it('keeps the parcel draft and explains a taken name at the name field until it changes (#3011)', async () => {
    const data = mockUseHierarchyData();
    mockUseHierarchyData.mockReturnValue({
      ...data,
      locations: [{ id: 1, name: 'Hof Nord', length_m: 20, width_m: 15 }],
      fields: [],
      beds: [],
    });
    listByLocationMock.mockResolvedValueOnce({
      data: { field_layouts: [], bed_layouts: [], location_boundary: { x: 10000, y: 10000 } },
    });
    createFieldMock.mockRejectedValueOnce(Object.assign(new Error('Request failed'), {
      isAxiosError: true,
      response: {
        status: 400, headers: {},
        data: { code: 'validation_error', field_errors: { name: [{ code: 'field_name_taken' }] } },
      },
    }));
    createFieldMock.mockResolvedValueOnce({ data: { id: 11, name: 'B' } });
    await renderGraphic(<GraphicalFields canEditAreas interactionMode="edit" />);
    await screen.findByTestId('location-boundary-1');

    fireEvent.click(screen.getByRole('button', { name: 'Parzelle hinzufügen' }));
    const panel = await screen.findByRole('region', { name: 'Neue Parzelle' });
    const name = within(panel).getByRole('textbox', { name: 'Name' });
    fireEvent.change(name, { target: { value: 'A' } });
    fireEvent.change(within(panel).getByRole('textbox', { name: 'Länge (m)' }), { target: { value: '10' } });
    fireEvent.change(within(panel).getByRole('textbox', { name: 'Breite (m)' }), { target: { value: '4' } });
    const save = within(panel).getByRole('button', { name: 'Speichern' });
    await screen.findByTestId('field-rect--1');
    fireEvent.click(save);

    await waitFor(() => expect(name).toHaveAccessibleDescription(
      'Eine Parzelle mit diesem Namen existiert in diesem Standort bereits.',
    ));
    expect(name).toHaveAttribute('aria-invalid', 'true');
    await waitFor(() => expect(name).toHaveFocus());
    expect(within(panel).queryByRole('alert')).not.toBeInTheDocument();
    expect(save).toBeEnabled();

    fireEvent.change(name, { target: { value: 'B' } });
    expect(name).toHaveAttribute('aria-invalid', 'false');
    fireEvent.click(save);

    await waitFor(() => expect(screen.queryByRole('region', { name: 'Neue Parzelle' })).not.toBeInTheDocument());
    const [rejected, saved] = createFieldMock.mock.calls.map(call => call[0]);
    expect(saved).toEqual({ ...rejected, name: 'B' });
  });

  it('shows placeholder parcel notice in Planning mode and jumps into Edit areas focusing the first missing input (#2631)', async () => {
    const data = mockUseHierarchyData();
    mockUseHierarchyData.mockReturnValue({
      ...data,
      locations: [{ id: 1, name: 'Hof Nord', length_m: 60, width_m: 40 }],
      fields: [
        { id: 10, name: 'Weststreifen', location: 1, length_m: 20, width_m: null, area_sqm: null },
      ],
      beds: [],
    });
    listByLocationMock.mockResolvedValue({ data: { field_layouts: [], bed_layouts: [] } });

    const { unmount } = await renderGraphic(<GraphicalFields canEditAreas showModeToggle />);
    expect(await screen.findByTestId('field-rect-10')).toHaveAttribute('data-placeholder', 'true');
    expect(screen.getByTestId('field-rect-10')).toHaveAttribute('data-placeholder-kind', 'missingWidth');
    expect(screen.queryByTestId('graphical-geometry-warnings')).not.toBeInTheDocument();

    fireEvent.click(document.querySelector('[data-graphical-object-target="field:10"]') as HTMLElement);
    const notice = await screen.findByTestId('parcel-placeholder-notice');
    expect(notice).toHaveTextContent('Breite fehlt');
    const enterButton = within(notice).getByRole('button', { name: 'Maße eintragen' });

    fireEvent.click(enterButton);
    const editor = await screen.findByTestId('graphical-area-dimensions');
    expect(within(editor).getByTestId('parcel-placeholder-notice')).toBeInTheDocument();
    const widthInput = within(editor).getByRole('textbox', { name: 'Breite (m)' });
    await waitFor(() => expect(widthInput).toHaveFocus());
    unmount();

    // Without area-edit permission: read-only wording and no action button.
    await renderGraphic(<GraphicalFields canEditAreas={false} showModeToggle />);
    await screen.findByTestId('field-rect-10');
    fireEvent.click(document.querySelector('[data-graphical-object-target="field:10"]') as HTMLElement);
    const readOnlyNotice = await screen.findByTestId('parcel-placeholder-notice');
    expect(readOnlyNotice).toHaveTextContent('Länge und Breite kann jemand mit Bearbeitungsrecht für Anbauflächen eintragen.');
    expect(within(readOnlyNotice).queryByRole('button', { name: 'Maße eintragen' })).not.toBeInTheDocument();
  });

  it('links a selected bed to its parcel in Edit areas and protects unsaved measurements (#2742)', async () => {
    await renderGraphic(<GraphicalFields canEditAreas interactionMode="edit" />);
    await screen.findByTestId('bed-group-100');

    // Click bed 100 on the canvas to open its dimension editor in Edit areas mode.
    const bedHit = {
      getStage: () => ({}),
      getAttrs: () => ({ 'data-graphical-object-key': 'bed:100' }),
      getAttr: (name: string) => (name === 'data-graphical-object-key' ? 'bed:100' : undefined),
      hasName: () => false,
      draggable: () => true,
      getParent: () => null,
    };
    act(() => {
      mockStageApi.handlers.onMouseDown?.({
        evt: new MouseEvent('mousedown', { button: 0, clientX: 60, clientY: 60 }),
        target: bedHit,
      });
      mockStageApi.handlers.onMouseUp?.({
        evt: new MouseEvent('mouseup', { button: 0, clientX: 60, clientY: 60 }),
        target: bedHit,
      });
      mockStageApi.handlers.onClick?.({
        evt: new MouseEvent('click', { button: 0, clientX: 60, clientY: 60 }),
        target: bedHit,
      });
    });

    const toolbar = await screen.findByTestId('graphical-area-dimensions');
    expect(within(toolbar).getByRole('heading')).toHaveTextContent('Beet 1');
    const parentLink = within(toolbar).getByRole('button', { name: 'Parzelle: Parzelle A' });
    expect(parentLink).toBeVisible();

    // Unsaved explicit measurement edit blocks switching selection via the parent link.
    const lengthInput = within(toolbar).getByRole('textbox', { name: 'Länge (m)' });
    fireEvent.change(lengthInput, { target: { value: '9' } });
    fireEvent.click(parentLink);
    expect(within(screen.getByTestId('graphical-area-dimensions')).getByRole('heading')).toHaveTextContent('Beet 1');

    // Reverting via Escape clears the unsaved edit; clicking the link now selects the parcel.
    fireEvent.keyDown(lengthInput, { key: 'Escape' });
    await waitFor(() => expect(lengthInput).toHaveValue('10'));
    fireEvent.click(within(screen.getByTestId('graphical-area-dimensions')).getByRole('button', { name: 'Parzelle: Parzelle A' }));
    await waitFor(() => {
      expect(within(screen.getByTestId('graphical-area-dimensions')).getByRole('heading')).toHaveTextContent('Parzelle A');
    });
  });

  it('links a selected bed to its parcel in Planning mode (#2742)', async () => {
    await renderGraphic(<GraphicalFields showModeToggle activeSeasonId={1} />);
    await screen.findByTestId('bed-rect-100');

    // Select bed 100 -> link goes up to its parcel.
    fireEvent.click(document.querySelector('[data-graphical-object-target="bed:100"]') as HTMLElement);
    const preview = await screen.findByTestId('graphical-object-preview');
    expect(within(preview).getByRole('heading')).toHaveTextContent('Beet 1');
    fireEvent.click(within(preview).getByRole('button', { name: 'Parzelle: Parzelle A' }));
    await waitFor(() => {
      expect(within(screen.getByTestId('graphical-object-preview')).getByRole('heading')).toHaveTextContent('Parzelle A');
    });
  });

  it('disables bed dragging while its parcel is selected and avoids double-moving a jointly selected bed (#2742)', async () => {
    await renderGraphic(<GraphicalFields canEditAreas interactionMode="edit" />);
    await screen.findByTestId('field-group-10');
    await screen.findByTestId('bed-group-100');

    // Unselected parcel: bed is directly draggable.
    expect(screen.getByTestId('bed-group-100')).toHaveAttribute('draggable', 'true');
    expect(screen.getByTestId('field-group-10')).toHaveAttribute('draggable', 'true');

    // Select parcel 10 and bed 100 together via Shift+click on object targets.
    const fieldTarget = document.querySelector('[data-graphical-object-target="field:10"]') as HTMLElement;
    const bedTarget = document.querySelector('[data-graphical-object-target="bed:100"]') as HTMLElement;
    fireEvent.click(fieldTarget, { shiftKey: true });
    fireEvent.click(bedTarget, { shiftKey: true });

    // While parcel 10 is selected, bed 100 yields drag gestures to its parcel group.
    await waitFor(() => {
      expect(screen.getByTestId('bed-group-100')).toHaveAttribute('draggable', 'false');
    });
    expect(screen.getByTestId('field-group-10')).toHaveAttribute('draggable', 'true');

    // Drag parcel 10 when initiated from a press on bed 100 (descendant hit).
    const fieldNode = mockKonvaNodes['field-group-10'];
    const startFieldPos = fieldNode.getPosition();
    const startBedLocalPos = {
      x: Number(screen.getByTestId('bed-group-100').getAttribute('data-x')),
      y: Number(screen.getByTestId('bed-group-100').getAttribute('data-y')),
    };
    const target = createKonvaTarget({ current: { ...startFieldPos } });
    const descendantHit = {
      getStage: () => ({}),
      getAttrs: () => ({ 'data-graphical-object-key': 'bed:100' }),
      hasName: () => false,
      draggable: () => false,
      getParent: () => null,
    };
    target.hit = descendantHit;

    act(() => {
      mockStageApi.handlers.onMouseDown?.({
        evt: new MouseEvent('mousedown', { button: 0, clientX: 50, clientY: 50 }),
        target: descendantHit,
      });
      fieldNode.handlers.onDragStart?.({ evt: new Event('dragstart'), target });
      target.position({ x: startFieldPos.x + 40, y: startFieldPos.y + 20 });
      fieldNode.handlers.onDragMove?.({ evt: new Event('mousemove'), target });
    });

    // Parcel follows 1:1, bed keeps its exact local offset inside the parcel (zero double-move),
    // and both parcel and bed selection outlines stay visible during the drag.
    expect(Number(screen.getByTestId('field-group-10').getAttribute('data-x'))).toBeCloseTo(startFieldPos.x + 40, 3);
    expect(Number(screen.getByTestId('field-group-10').getAttribute('data-y'))).toBeCloseTo(startFieldPos.y + 20, 3);
    expect(Number(screen.getByTestId('bed-group-100').getAttribute('data-x'))).toBeCloseTo(startBedLocalPos.x, 3);
    expect(Number(screen.getByTestId('bed-group-100').getAttribute('data-y'))).toBeCloseTo(startBedLocalPos.y, 3);
    const outlinesDuringDrag = [...document.querySelectorAll('[data-selection-key]')]
      .map(node => node.getAttribute('data-selection-key'));
    expect(outlinesDuringDrag).toContain('field:10');
    expect(outlinesDuringDrag).toContain('bed:100');

    act(() => {
      fieldNode.handlers.onDragEnd?.({ evt: new Event('mouseup'), target });
    });
    // Default view rotation is 90°, so visual (+40, +20) saves as stored (+20, -40) with no bed move.
    await waitFor(() => expect(moveByLocationMock).toHaveBeenCalledTimes(1));
    expect(moveByLocationMock).toHaveBeenCalledWith(1, expect.objectContaining({
      kind: 'field',
      ids: [10],
      dx: 20,
      dy: -40,
    }));
  });

  it('keeps the single-bed taken-name error after the background reload finishes and clears it on retry (#3099)', async () => {
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { useHierarchyData: actualUseHierarchyData } = await vi.importActual<
      typeof import("../components/hierarchy/hooks/useHierarchyData")
    >("../components/hierarchy/hooks/useHierarchyData");
    const duplicateMessage = 'Ein Beet mit diesem Namen existiert in dieser Parzelle bereits.';

    const locations = [{ id: 1, name: 'Hof Nord' }];
    const fields = [{ id: 10, name: 'Parzelle A', location: 1, area_sqm: 1200, width_m: 20, length_m: 40 }];
    const initialBeds = [{ id: 100, name: 'Beet 1', field: 10, area_sqm: 40, width_m: 4, length_m: 10 }];
    const reloadedBeds = [
      ...initialBeds,
      { id: 101, name: 'Beet 2', field: 10, area_sqm: 40, width_m: 4, length_m: 10 },
    ];
    let resolveReload!: (value: { results: typeof reloadedBeds }) => void;
    const reloadPromise = new Promise<{ results: typeof reloadedBeds }>((resolve) => {
      resolveReload = resolve;
    });

    listAllLocationsMock.mockResolvedValue({ results: locations });
    listAllFieldsMock.mockResolvedValue({ results: fields });
    listAllBedsMock
      .mockResolvedValueOnce({ results: initialBeds })
      .mockReturnValueOnce(reloadPromise);

    createBedMock
      .mockRejectedValueOnce(new AxiosError(
        'Request failed with status code 400',
        'ERR_BAD_REQUEST',
        undefined,
        undefined,
        {
          status: 400,
          statusText: 'Bad Request',
          headers: {},
          config: {} as never,
          data: { code: 'validation_error', field_errors: { name: [{ code: 'bed_name_taken' }] } },
        },
      ))
      .mockResolvedValueOnce({
        data: { id: 102, name: 'Beet 3', field: 10, area_sqm: 40, width_m: 4, length_m: 10 },
      });

    const Harness = () => {
      const hierarchy = actualUseHierarchyData(true);
      return <GraphicalFields canEditAreas interactionMode="edit" hierarchyData={hierarchy} />;
    };

    try {
      await renderGraphic(<Harness />);
      await screen.findByTestId('bed-rect-100');

      const bedHit = {
        getStage: () => ({}),
        getAttrs: () => ({ 'data-graphical-object-key': 'bed:100' }),
        getAttr: (name: string) => (name === 'data-graphical-object-key' ? 'bed:100' : undefined),
        hasName: () => false,
        draggable: () => true,
        getParent: () => null,
      };
      act(() => {
        mockStageApi.handlers.onMouseDown?.({
          evt: new MouseEvent('mousedown', { button: 0, clientX: 60, clientY: 60 }),
          target: bedHit,
        });
        mockStageApi.handlers.onMouseUp?.({
          evt: new MouseEvent('mouseup', { button: 0, clientX: 60, clientY: 60 }),
          target: bedHit,
        });
        mockStageApi.handlers.onClick?.({
          evt: new MouseEvent('click', { button: 0, clientX: 60, clientY: 60 }),
          target: bedHit,
        });
      });
      await screen.findByTestId('graphical-area-dimensions');

      const workspace = screen.getByRole('region', { name: 'Standort: Hof Nord' });
      workspace.focus();
      fireEvent.keyDown(workspace, { key: 'd', ctrlKey: true });

      expect(await screen.findByRole('alert')).toHaveTextContent(duplicateMessage);
      expect(createBedMock).toHaveBeenCalledTimes(1);
      expect(createBedMock).toHaveBeenNthCalledWith(1, expect.objectContaining({ name: 'Beet 2', field: 10 }));
      await waitFor(() => expect(listAllBedsMock).toHaveBeenCalledTimes(2));

      await act(async () => {
        resolveReload({ results: reloadedBeds });
        await reloadPromise;
      });

      // The error stays visible after the background hierarchy reload completes,
      // and the graphic remains interactive (selection/dimensions panel stays open).
      expect(screen.getByRole('alert')).toHaveTextContent(duplicateMessage);
      expect(screen.getByTestId('graphical-area-dimensions')).toBeInTheDocument();

      // Retrying Ctrl+D picks the next free name (#3028) and removes the error on success.
      fireEvent.keyDown(workspace, { key: 'd', ctrlKey: true });
      await waitFor(() => expect(createBedMock).toHaveBeenCalledTimes(2));
      expect(createBedMock).toHaveBeenNthCalledWith(2, expect.objectContaining({ name: 'Beet 3', field: 10 }));
      await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
    } finally {
      errorLog.mockRestore();
    }
  });

  it('keeps the multi-bed taken-name error after reload with preserveError and clears it on retry (#3099)', async () => {
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { useHierarchyData: actualUseHierarchyData } = await vi.importActual<
      typeof import("../components/hierarchy/hooks/useHierarchyData")
    >("../components/hierarchy/hooks/useHierarchyData");
    const duplicateMessage = 'Ein Beet mit diesem Namen existiert in dieser Parzelle bereits.';

    const locations = [{ id: 1, name: 'Hof Nord' }];
    const fields = [{ id: 10, name: 'Parzelle A', location: 1, area_sqm: 1200, width_m: 20, length_m: 40 }];
    const initialBeds = [
      { id: 100, name: 'Beet 1', field: 10, area_sqm: 40, width_m: 4, length_m: 10 },
      { id: 101, name: 'Beet 2', field: 10, area_sqm: 40, width_m: 4, length_m: 10 },
    ];
    const reloadedBeds = [
      ...initialBeds,
      { id: 102, name: 'Beet 3', field: 10, area_sqm: 40, width_m: 4, length_m: 10 },
      { id: 103, name: 'Beet 4', field: 10, area_sqm: 40, width_m: 4, length_m: 10 },
    ];
    let resolveReload!: (value: { results: typeof reloadedBeds }) => void;
    const reloadPromise = new Promise<{ results: typeof reloadedBeds }>((resolve) => {
      resolveReload = resolve;
    });

    listAllLocationsMock.mockResolvedValue({ results: locations });
    listAllFieldsMock.mockResolvedValue({ results: fields });
    listAllBedsMock
      .mockResolvedValueOnce({ results: initialBeds })
      .mockReturnValueOnce(reloadPromise);

    bulkCreateBedMock
      .mockRejectedValueOnce(new AxiosError(
        'Request failed with status code 400',
        'ERR_BAD_REQUEST',
        undefined,
        undefined,
        {
          status: 400,
          statusText: 'Bad Request',
          headers: {},
          config: {} as never,
          data: {
            code: 'validation_error',
            field_errors: { beds: [{ code: 'bed_name_taken', message: 'Taken' }] },
            taken_names: ['Beet 3', 'Beet 4'],
          },
        },
      ))
      .mockResolvedValueOnce({
        data: [
          { id: 104, name: 'Beet 5', field: 10, area_sqm: 40, width_m: 4, length_m: 10 },
          { id: 105, name: 'Beet 6', field: 10, area_sqm: 40, width_m: 4, length_m: 10 },
        ],
        headers: {},
      });

    const snackbars: GlobalSnackbarDetail[] = [];
    const onSnackbar = (event: Event) => {
      snackbars.push((event as CustomEvent<GlobalSnackbarDetail>).detail);
    };
    window.addEventListener(GLOBAL_SNACKBAR_EVENT, onSnackbar);
    const fetchDataSpy = vi.fn();

    const Harness = () => {
      const hierarchy = actualUseHierarchyData(true);
      const wrappedHierarchy = {
        ...hierarchy,
        fetchData: async (options?: Parameters<typeof hierarchy.fetchData>[0]) => {
          fetchDataSpy(options);
          return hierarchy.fetchData(options);
        },
      };
      return <GraphicalFields canEditAreas interactionMode="edit" hierarchyData={wrappedHierarchy} />;
    };

    try {
      await renderGraphic(<Harness />);
      await screen.findByTestId('bed-rect-101');

      const bed1 = document.querySelector('[data-graphical-object-target="bed:100"]') as HTMLElement;
      const bed2 = document.querySelector('[data-graphical-object-target="bed:101"]') as HTMLElement;
      fireEvent.click(bed1, { shiftKey: true });
      fireEvent.click(bed2, { shiftKey: true });

      const workspace = screen.getByRole('region', { name: 'Standort: Hof Nord' });
      workspace.focus();
      fireEvent.keyDown(workspace, { key: 'd', ctrlKey: true });

      await waitFor(() => expect(snackbars).toHaveLength(1));
      expect(snackbars[0]).toMatchObject({ severity: 'error', message: duplicateMessage });
      expect(bulkCreateBedMock).toHaveBeenCalledTimes(1);
      expect(bulkCreateBedMock.mock.calls[0][0].beds.map((bed: { name: string }) => bed.name)).toEqual(['Beet 3', 'Beet 4']);
      await waitFor(() => expect(fetchDataSpy).toHaveBeenCalledWith({ showLoading: false, preserveError: true }));

      await act(async () => {
        resolveReload({ results: reloadedBeds });
        await reloadPromise;
      });

      // No snackbar replaced or dismissed the error after reload finished.
      expect(snackbars).toHaveLength(1);
      expect(snackbars[0]).toMatchObject({ severity: 'error', message: duplicateMessage });

      // Retrying Ctrl+D uses free names (#3028) and replaces the error with the success notice.
      fireEvent.keyDown(workspace, { key: 'd', ctrlKey: true });
      await waitFor(() => expect(bulkCreateBedMock).toHaveBeenCalledTimes(2));
      expect(bulkCreateBedMock.mock.calls[1][0].beds.map((bed: { name: string }) => bed.name)).toEqual(['Beet 5', 'Beet 6']);
      await waitFor(() => expect(snackbars).toHaveLength(2));
      expect(snackbars[1].severity).toBe('success');
    } finally {
      window.removeEventListener(GLOBAL_SNACKBAR_EVENT, onSnackbar);
      errorLog.mockRestore();
    }
  });

  it('fits a crop layout link to the measured canvas width when plans finish before layouts (#2391)', async () => {
    setViewportSize(1440, 900);
    const originalClientWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientWidth');
    const originalClientHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientHeight');
    const originalScrollIntoView = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollIntoView');
    Object.defineProperty(Element.prototype, 'scrollIntoView', { configurable: true, value: vi.fn() });
    Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
      configurable: true,
      get(this: HTMLElement) {
        if (this.getAttribute('tabindex') === '-1' && this.querySelector('[data-testid="konva-stage"]')) return 834;
        return 1168;
      },
    });
    Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
      configurable: true,
      get() { return 640; },
    });

    const data = mockUseHierarchyData();
    mockUseHierarchyData.mockReturnValue({
      ...data,
      fields: [{ id: 10, name: 'Parzelle A', location: 1, area_sqm: 32, width_m: 4, length_m: 8 }],
      beds: [{ id: 100, name: 'Beet 1', field: 10, area_sqm: 12, width_m: 2.4, length_m: 5 }],
    });
    listAreaPlansMock.mockResolvedValue({
      results: [{
        id: 77,
        season: 1,
        bed: 100,
        field: 10,
        crop: 5,
        crop_name: 'Möhre',
        layout_location_id: 1,
        planting_date: '2026-04-01',
        harvest_date: '2026-07-10',
        occupancy_end_date: '2026-07-10',
        cultivation_type: 'direct_sowing',
        plants_count: 80,
        area_usage_sqm: 2,
        row_spacing_m: 0.25,
        in_row_spacing_m: 0.1,
        updated_at: '2026-04-01T12:00:00Z',
        layout: { kind: 'rows', x_m: 0.7, y_m: 1.5, width_m: 1, length_m: 2 },
      }],
    });
    let releaseLayouts!: (value: { data: LayoutData }) => void;
    listByLocationMock.mockImplementationOnce(() => new Promise(resolve => { releaseLayouts = resolve; }));

    try {
      render(
        <GraphicalFields
          canEditIndividualPlants
          activeSeasonId={1}
          individualSeason={{ id: 1, start_date: '2026-01-01', end_date: '2026-12-31' }}
          displayMode="crops"
          cropReference={{ kind: 'date', date: '2026-05-01', today: false }}
          requestedCropLayout={{ planId: 77, locationId: 1, requestKey: 'link-2391' }}
        />,
      );
      await waitFor(() => expect(listAreaPlansMock).toHaveBeenCalled());
      await waitFor(() => expect(releaseLayouts).toBeDefined());
      await act(async () => {
        releaseLayouts({ data: { bed_layouts: [], field_layouts: [] } });
      });

      const stage = await screen.findByTestId('konva-stage');
      // 5 m bed at 18 px/m = 90 world px; with 834 px canvas and 168 px desktop fit padding: (834 - 168) / 90 = 7.40.
      // Before the fix, the link fitted against the 1424 px fallback width and zoomed to 13.96.
      await waitFor(() => {
        expect(Number(stage.getAttribute('data-scale-x'))).toBeCloseTo(7.4, 2);
      });
    } finally {
      if (originalClientWidth) Object.defineProperty(HTMLElement.prototype, 'clientWidth', originalClientWidth);
      if (originalClientHeight) Object.defineProperty(HTMLElement.prototype, 'clientHeight', originalClientHeight);
      if (originalScrollIntoView) Object.defineProperty(Element.prototype, 'scrollIntoView', originalScrollIntoView);
      else delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
    }
  });

});
