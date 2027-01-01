import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ThemeProvider } from '@mui/material/styles';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import theme from '../theme';
import type { Crop, PlantingPlan } from '../api/types';
import { HarvestDialog } from '../harvests/HarvestDialog';
import { CropLossDialog } from '../planting-plans/CropLossDialog';
import { GraphicalObjectOverlays } from '../pages/GraphicalObjectOverlays';
import type { GraphicalIndividualPlant } from '../pages/graphicalIndividualPlants';
import type { CropLayoutEntry } from '../pages/GraphicalCropLayouts';

const mocks = vi.hoisted(() => ({
  listAllCrops: vi.fn(),
  harvestCreate: vi.fn(),
  harvestSuggestions: vi.fn(),
  cropLossCreate: vi.fn(),
}));

vi.mock('../api/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/api')>();
  return {
    ...actual,
    cropAPI: { ...actual.cropAPI, listAll: mocks.listAllCrops },
    harvestAPI: {
      ...actual.harvestAPI,
      create: mocks.harvestCreate,
      suggestions: mocks.harvestSuggestions,
    },
    cropLossAPI: {
      ...actual.cropLossAPI,
      create: mocks.cropLossCreate,
    },
  };
});

const bunchCrop = {
  id: 8,
  name: 'Radieschen',
  variety: 'Sora',
  default_harvest_unit: 'bunch',
  average_harvest_bunch_weight_g: 220,
} as Crop;

beforeEach(() => {
  vi.clearAllMocks();
  mocks.listAllCrops.mockResolvedValue({ results: [bunchCrop] });
  mocks.harvestSuggestions.mockResolvedValue({ data: [] });
  mocks.harvestCreate.mockResolvedValue({ data: { id: 101 } });
  mocks.cropLossCreate.mockResolvedValue({ data: { id: 201 } });
});

describe('Quick contextual HarvestDialog (#1518)', () => {
  it('preselects crop/variety, default unit, 100% allocation, shows plan context, focuses quantity, and creates one record', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    const onSaved = vi.fn();

    render(
      <HarvestDialog
        plan={{ id: 42, crop: 8, cropLabel: 'Radieschen (Sora)', label: 'Feld A | Beet 2 · 2026 · 01.04.2026' }}
        initialCrops={[bunchCrop]}
        initialDate="2026-05-12"
        onClose={onClose}
        onSaved={onSaved}
      />,
    );

    const dialog = screen.getByRole('dialog', { name: 'Ernte hinzufügen' });
    const context = within(dialog).getByTestId('harvest-plan-context');
    expect(context).toHaveTextContent('Radieschen (Sora)');
    expect(context).toHaveTextContent('Feld A | Beet 2 · 2026 · 01.04.2026');

    const quantityInput = within(dialog).getByRole('textbox', { name: 'Erntemenge' });
    expect(quantityInput).toHaveAttribute('inputmode', 'decimal');
    await waitFor(() => expect(quantityInput).toHaveFocus());
    expect(within(dialog).getByRole('combobox', { name: 'Einheit' })).toHaveTextContent('Bund');

    await user.type(quantityInput, '12');
    expect(within(dialog).getByRole('textbox', { name: 'Zugeordnete Menge' })).toHaveValue('12');

    await user.click(within(dialog).getByRole('button', { name: 'Speichern' }));
    await waitFor(() => {
      expect(mocks.harvestCreate).toHaveBeenCalledTimes(1);
      expect(mocks.harvestCreate).toHaveBeenCalledWith({
        crop: 8,
        unit: 'bunch',
        date: '2026-05-12',
        quantity: '12',
        note: '',
        allocations: [{ planting_plan: 42, quantity: '12', harvested_area_sqm: null }],
      });
    });
    expect(onSaved).toHaveBeenCalledTimes(1);
  });

  it('hides plan context if allocation is removed for standalone harvest and retains inputs on error or cancel', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();

    render(
      <HarvestDialog
        plan={{ id: 42, crop: 8, cropLabel: 'Radieschen (Sora)', label: 'Beet 2 · 2026' }}
        initialCrops={[bunchCrop]}
        initialDate="2026-05-12"
        onClose={onClose}
        onSaved={vi.fn()}
      />,
    );

    const dialog = screen.getByRole('dialog');
    await user.type(within(dialog).getByRole('textbox', { name: 'Erntemenge' }), '7');
    mocks.harvestCreate.mockRejectedValueOnce(new Error('network error'));
    await user.click(within(dialog).getByRole('button', { name: 'Speichern' }));
    expect(await within(dialog).findByRole('alert')).toBeVisible();
    expect(within(dialog).getByRole('textbox', { name: 'Erntemenge' })).toHaveValue('7');

    // Removing the preselected allocation drops the context banner and allows unassigned workflow
    await user.click(within(dialog).getByRole('button', { name: 'Zuordnung 1 entfernen' }));
    expect(within(dialog).queryByTestId('harvest-plan-context')).not.toBeInTheDocument();

    await user.click(within(dialog).getByRole('button', { name: 'Abbrechen' }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(mocks.harvestCreate).toHaveBeenCalledTimes(1);
  });
});

describe('Quick contextual CropLossDialog (#1518)', () => {
  it('shows unambiguous plan context, offers opt-in affected plant count without prefilling, and creates one incident', async () => {
    const user = userEvent.setup();
    const onSaved = vi.fn();

    render(
      <ThemeProvider theme={theme}>
        <CropLossDialog
          planId={77}
          initialDate="2026-06-05"
          planContext={{ cropLabel: 'Apfel (Elstar)', details: 'Obstgarten · 2024 · 15.03.2024' }}
          suggestedAffectedPlants={1}
          onClose={vi.fn()}
          onSaved={onSaved}
        />
      </ThemeProvider>,
    );

    const dialog = screen.getByRole('dialog', { name: 'Ausfall erfassen' });
    const context = within(dialog).getByTestId('crop-loss-plan-context');
    expect(context).toHaveTextContent('Apfel (Elstar)');
    expect(context).toHaveTextContent('Obstgarten · 2024 · 15.03.2024');

    // Extent is NOT silently prefilled before explicit grower confirmation
    const extent = within(dialog).getByRole('textbox', { name: 'Ausmaß (optional)' });
    expect(extent).toHaveValue('');
    const applyBtn = within(dialog).getByRole('button', { name: '1 ausgewählte Pflanze als Ausmaß übernehmen' });
    await user.click(applyBtn);
    expect(extent).toHaveValue('1');
    expect(within(dialog).getByRole('combobox', { name: 'Einheit' })).toHaveTextContent('Pflanzen');
    expect(applyBtn).toBeDisabled();

    await user.click(within(dialog).getByRole('combobox', { name: 'Ursache' }));
    await user.click(screen.getByRole('option', { name: 'Frost' }));
    await user.click(within(dialog).getByRole('button', { name: 'Speichern' }));

    await waitFor(() => {
      expect(mocks.cropLossCreate).toHaveBeenCalledWith({
        planting_plan: 77,
        date: '2026-06-05',
        loss_type: 'partial',
        cause: 'frost',
        note: '',
        extent_value: '1',
        extent_unit: 'plants',
      });
    });
    expect(onSaved).toHaveBeenCalledTimes(1);
  });

  it('hides opt-in plant count when switching to total loss and leaves data untouched on cancel', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();

    render(
      <ThemeProvider theme={theme}>
        <CropLossDialog
          planId={77}
          initialDate="2026-06-05"
          planContext={{ cropLabel: 'Apfel (Elstar)', details: 'Obstgarten · 2024' }}
          suggestedAffectedPlants={3}
          onClose={onClose}
          onSaved={vi.fn()}
        />
      </ThemeProvider>,
    );

    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByRole('button', { name: '3 ausgewählte Pflanzen als Ausmaß übernehmen' })).toBeVisible();

    await user.click(within(dialog).getByRole('combobox', { name: 'Art des Ausfalls' }));
    await user.click(screen.getByRole('option', { name: 'Totalausfall' }));
    expect(within(dialog).queryByRole('button', { name: /ausgewählte/ })).not.toBeInTheDocument();

    await user.click(within(dialog).getByRole('button', { name: 'Abbrechen' }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(mocks.cropLossCreate).not.toHaveBeenCalled();
  });
});

describe('GraphicalObjectOverlays Record loss integration (#1518 Graphic follow-up)', () => {
  const emptyTasks = {
    tasksByBed: new Map(),
    tasksByPlan: new Map(),
    loading: false,
    failed: false,
    planTasksLoading: false,
    planTasksFailed: false,
    refresh: vi.fn(),
  };

  const makePlant = (overrides: Partial<PlantingPlan> = {}): GraphicalIndividualPlant => ({
    key: 'plant:91:stem-1',
    type: 'plant',
    id: 91,
    stemId: 'stem-1',
    name: 'Apfel (Elstar)',
    index: 1,
    count: 2,
    parent: { kind: 'field', id: 4 },
    rect: { x: 10, y: 10, width: 20, height: 20 },
    point: { x: 20, y: 20 },
    plan: {
      id: 91,
      crop: 12,
      crop_name: 'Apfel',
      crop_variety: 'Elstar',
      bed: null,
      parcel: 4,
      planting_date: '2024-03-15',
      carried_over: true,
      origin_season_label: '2024',
      individual_positions: [
        { id: 'stem-1', x_m: 1, y_m: 1 },
        { id: 'stem-2', x_m: 3, y_m: 1 },
      ],
      individual_count: 2,
      crop_loss_count: 1,
      ...overrides,
    },
    crop: {
      plan: { id: 91, name: 'Apfel (Elstar)', crop: 12, start: '2024-03-15', end: '2029-12-31' },
      phase: 'occupancy',
      recordedHarvest: false,
    },
    cropProjected: true,
    phase: null,
  });

  it('exposes Record loss in individual-plant inspector and three-dot menu even for continuing read-only plants while preserving counts', async () => {
    const user = userEvent.setup();
    const inspectorHost = document.createElement('div');
    document.body.appendChild(inspectorHost);
    const plant = makePlant();
    const onRecordPlantLoss = vi.fn();
    const openMenu = vi.fn();

    const objects = new Map([[plant.key, plant]]);
    const { rerender } = render(
      <GraphicalObjectOverlays
        interaction={{
          selection: plant.key,
          menu: null,
          hint: null,
          select: vi.fn(),
          openMenu,
          closeMenu: vi.fn(),
          close: vi.fn(),
          begin: vi.fn(),
          moved: vi.fn(),
          release: vi.fn(),
          cancelPress: vi.fn(),
          didLongPress: () => false,
          noteDevice: vi.fn(),
          dismissHint: vi.fn(),
        }}
        objects={objects}
        viewport={{ scale: 1, offsetX: 0, offsetY: 0 }}
        stageWidth={800}
        stageHeight={600}
        openDetails={vi.fn()}
        canEditPlant={() => false}
        onEditPlant={vi.fn()}
        onRecordPlantLoss={onRecordPlantLoss}
        onFocusObject={vi.fn()}
        onZoomObject={vi.fn()}
        bedTasks={emptyTasks as never}
        plantTasks={emptyTasks as never}
        canComplete
        showLocationLabel={false}
        inspectorTarget={inspectorHost}
      />,
    );

    const inspector = within(inspectorHost).getByTestId('graphical-object-preview');
    expect(within(inspector).getByTestId('individual-plant-counts')).toHaveTextContent('2 von 2 positioniert');
    expect(within(inspector).getByText('1 Ausfall')).toBeVisible();

    const recordBtn = within(inspector).getByRole('button', { name: 'Ausfall erfassen' });
    await user.click(recordBtn);
    expect(onRecordPlantLoss).toHaveBeenCalledWith(plant, recordBtn);

    // Three-dot button is present on individual plant inspector and opens plant menu
    const moreBtn = within(inspector).getByRole('button', { name: 'Weitere Aktionen' });
    await user.click(moreBtn);
    expect(openMenu).toHaveBeenCalled();

    // Render with context menu open on the plant -> Record loss sits in its own group after details
    rerender(
      <GraphicalObjectOverlays
        interaction={{
          selection: plant.key,
          menu: { key: plant.key, point: { x: 100, y: 100 }, trigger: moreBtn, gesture: 'desktop' },
          hint: null,
          select: vi.fn(),
          openMenu,
          closeMenu: vi.fn(),
          close: vi.fn(),
          begin: vi.fn(),
          moved: vi.fn(),
          release: vi.fn(),
          cancelPress: vi.fn(),
          didLongPress: () => false,
          noteDevice: vi.fn(),
          dismissHint: vi.fn(),
        }}
        objects={objects}
        viewport={{ scale: 1, offsetX: 0, offsetY: 0 }}
        stageWidth={800}
        stageHeight={600}
        openDetails={vi.fn()}
        canEditPlant={() => false}
        onEditPlant={vi.fn()}
        onRecordPlantLoss={onRecordPlantLoss}
        onFocusObject={vi.fn()}
        onZoomObject={vi.fn()}
        bedTasks={emptyTasks as never}
        plantTasks={emptyTasks as never}
        canComplete
        showLocationLabel={false}
        inspectorTarget={inspectorHost}
      />,
    );

    const menu = screen.getByRole('menu', { name: 'Apfel (Elstar)' });
    const items = within(menu).getAllByRole('menuitem');
    expect(items.map(item => item.textContent)).toEqual([
      'Anbauplan-Details',
      'Zur Kultur',
      'Ausfall erfassen',
    ]);
    await user.click(within(menu).getByRole('menuitem', { name: 'Ausfall erfassen' }));
    expect(onRecordPlantLoss).toHaveBeenCalledTimes(2);

    inspectorHost.remove();
  });

  it('exposes Record loss on selected crop layout inspector and shows refreshed loss count', async () => {
    const user = userEvent.setup();
    const inspectorHost = document.createElement('div');
    document.body.appendChild(inspectorHost);
    const onRecordCropLayoutLoss = vi.fn();

    const bedObj = {
      key: 'bed:5',
      type: 'bed' as const,
      id: 5,
      name: 'Beet 1',
      metrics: { width_m: 1.2, length_m: 10 },
      rect: { x: 0, y: 0, width: 120, height: 400 },
    };
    const cropLayout: CropLayoutEntry = {
      plan: {
        id: 55,
        crop: 3,
        crop_name: 'Karotte',
        bed: 5,
        planting_date: '2026-04-01',
        crop_loss_count: 2,
        layout: { kind: 'rows', x_m: 0, y_m: 0, width_m: 1.2, length_m: 5 },
      },
      proposed: false,
      taskOnly: false,
    };

    render(
      <GraphicalObjectOverlays
        interaction={{
          selection: bedObj.key,
          menu: null,
          hint: null,
          select: vi.fn(),
          openMenu: vi.fn(),
          closeMenu: vi.fn(),
          close: vi.fn(),
          begin: vi.fn(),
          moved: vi.fn(),
          release: vi.fn(),
          cancelPress: vi.fn(),
          didLongPress: () => false,
          noteDevice: vi.fn(),
          dismissHint: vi.fn(),
        }}
        objects={new Map([[bedObj.key, bedObj]])}
        viewport={{ scale: 1, offsetX: 0, offsetY: 0 }}
        stageWidth={800}
        stageHeight={600}
        openDetails={vi.fn()}
        canEditPlant={() => false}
        onEditPlant={vi.fn()}
        onFocusObject={vi.fn()}
        onZoomObject={vi.fn()}
        cropLayout={cropLayout}
        onOpenCropLayoutPlan={vi.fn()}
        onRecordCropLayoutLoss={onRecordCropLayoutLoss}
        bedTasks={emptyTasks as never}
        plantTasks={emptyTasks as never}
        canComplete
        showLocationLabel={false}
        inspectorTarget={inspectorHost}
      />,
    );

    const inspector = within(inspectorHost).getByTestId('graphical-object-preview');
    expect(within(inspector).getByText(/2 Ausfälle/)).toBeVisible();
    const recordBtn = within(inspector).getByRole('button', { name: 'Ausfall erfassen' });
    await user.click(recordBtn);
    expect(onRecordCropLayoutLoss).toHaveBeenCalledWith(recordBtn);

    inspectorHost.remove();
  });

  it.each([
    ['direct_sowing', 'Aussaattermin 1.4.2026'],
    ['pre_cultivation', 'Pflanztermin 1.4.2026'],
    ['', 'Pflanztermin 1.4.2026'],
  ] as const)('names the date of a selected "%s" crop layout (#3356)', (cultivationType, text) => {
    const inspectorHost = document.createElement('div');
    document.body.appendChild(inspectorHost);
    const bed = {
      key: 'bed:5', type: 'bed' as const, id: 5, name: 'Beet 1',
      metrics: { width_m: 1.2, length_m: 10 }, rect: { x: 0, y: 0, width: 120, height: 400 },
    };
    const interaction = {
      selection: bed.key, menu: null, hint: null, select: vi.fn(), openMenu: vi.fn(), closeMenu: vi.fn(),
      close: vi.fn(), begin: vi.fn(), moved: vi.fn(), release: vi.fn(), cancelPress: vi.fn(),
      didLongPress: () => false, noteDevice: vi.fn(), dismissHint: vi.fn(),
    };

    render(
      <GraphicalObjectOverlays
        interaction={interaction} objects={new Map([[bed.key, bed]])}
        viewport={{ scale: 1, offsetX: 0, offsetY: 0 }} stageWidth={800} stageHeight={600}
        openDetails={vi.fn()} canEditPlant={() => false} onEditPlant={vi.fn()}
        onFocusObject={vi.fn()} onZoomObject={vi.fn()}
        cropLayout={{
          plan: {
            id: 55, crop: 3, crop_name: 'Karotte', bed: 5, planting_date: '2026-04-01',
            cultivation_type: cultivationType,
            layout: { kind: 'rows', x_m: 0, y_m: 0, width_m: 1.2, length_m: 5 },
          },
          proposed: false, taskOnly: false,
        }}
        onOpenCropLayoutPlan={vi.fn()}
        bedTasks={emptyTasks as never} plantTasks={emptyTasks as never}
        canComplete showLocationLabel={false} inspectorTarget={inspectorHost}
      />,
    );

    expect(within(inspectorHost).getByText(text, { exact: false })).toBeVisible();
    inspectorHost.remove();
  });
});
