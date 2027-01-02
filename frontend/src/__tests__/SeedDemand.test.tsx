import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router';
import type { Crop, CropSupplierData } from '../api/types';
import SeedDemandPage from '../pages/SeedDemand';
import { CommandProvider } from '../commands/CommandProvider';
import { FocusManagerProvider } from '../focus/FocusManager';
import { UsCustomaryProject } from './helpers/unitSystem';

const { listMock, saveSelectionMock, cropListMock, cropGetMock, planListMock, locationListMock, fieldListMock, bedListMock, supplierListMock, fetchAllMock, downloadMock } = vi.hoisted(() => ({
  fetchAllMock: vi.fn(),
  downloadMock: vi.fn(),
  supplierListMock: vi.fn(),
  cropGetMock: vi.fn(),
  listMock: vi.fn(),
  saveSelectionMock: vi.fn(),
  cropListMock: vi.fn(),
  planListMock: vi.fn(),
  locationListMock: vi.fn(),
  fieldListMock: vi.fn(),
  bedListMock: vi.fn(),
}));
const projectRequirementState = vi.hoisted(() => ({
  shouldShowProjectRequiredState: false,
  missingProjectReason: null as null | 'no_projects' | 'no_active_project',
  activeProjectId: undefined as number | undefined,
}));

vi.mock('../api/api', async () => {
  const actual = await vi.importActual<typeof import('../api/api')>('../api/api');
  return {
    ...actual,
    fetchAllPaginated: fetchAllMock,
    seedDemandAPI: {
      list: listMock,
      saveSupplierSelection: saveSelectionMock,
    },
    cropAPI: {
      list: cropListMock,
      listAll: async () => (await cropListMock()).data,
      get: cropGetMock,
    },
    plantingPlanAPI: {
      list: planListMock,
      listAll: async () => (await planListMock()).data,
    },
    locationAPI: {
      list: locationListMock,
      listAll: async () => (await locationListMock()).data,
    },
    fieldAPI: {
      list: fieldListMock,
      listAll: async () => (await fieldListMock()).data,
    },
    bedAPI: {
      list: bedListMock,
      listAll: async () => (await bedListMock()).data,
    },
    supplierAPI: {
      list: supplierListMock,
    },
  };
});

vi.mock('../export/tabularFile', () => ({ downloadTabularFile: downloadMock }));

vi.mock('../i18n', () => ({
  useTranslation: () => ({
    t: (key: string, options: Record<string, unknown> = {}) => {
      const translations: Record<string, string> = {
        'seedDemand.requiredAmountUnavailable': 'Nicht berechenbar ({{reason}})',
        'seedDemand.requiredAmountUnavailableTooltip': 'Fehlende Angabe: {{reason}}.',
        'seedDemand.requiredAmountUnavailableMultipleTooltip': 'Fehlende Angaben: {{reasons}}.',
        'seedDemand.calculationBlockers.missingArea': 'Beetfläche fehlt',
        'seedDemand.calculationBlockers.missingRowSpacing': 'Reihenabstand fehlt',
        'seedDemand.calculationBlockers.missingTkg': 'TKG fehlt',
        'seedDemand.calculationBlockers.missingData': 'notwendige Angaben fehlen',
        'seedDemand.packageBlockers.requiredAmountUnavailable': 'Kein Packungsvorschlag. {{details}}',
        'seedDemand.inputActions.area': 'Beetfläche ergänzen',
        'seedDemand.inputActions.rowSpacing': 'Reihenabstand ergänzen',
      };
      return Object.entries(options).reduce(
        (text, [name, value]) => text.replace(`{{${name}}}`, String(value)),
        translations[key] ?? key,
      );
    },
    // The global search reads the UI language for its manual results.
    i18n: { language: 'de', resolvedLanguage: 'de' },
  }),
}));

// The editor itself is covered by CropSupplierDataSection/CropForm tests; here
// only its placement over Seed demand matters.
vi.mock('../crops/CropSupplierOfferEditor', () => ({
  CropSupplierOfferEditor: ({ crop, offer, onSaved, onClose }: {
    crop: Crop; offer?: CropSupplierData; onSaved: (crop: Crop) => void; onClose: () => void;
  }) => (
    <div role="dialog" aria-label="offer-editor">
      <span>{`${crop.name}:${offer?.id ?? 'new'}`}</span>
      <button type="button" onClick={() => { onSaved(crop); onClose(); }}>editor-save</button>
      <button type="button" onClick={onClose}>editor-cancel</button>
    </div>
  ),
}));

vi.mock('../hooks/useProjectRequirement', () => ({
  useProjectRequirement: () => projectRequirementState,
}));

describe('SeedDemandPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.localStorage.clear();
    projectRequirementState.shouldShowProjectRequiredState = false;
    projectRequirementState.missingProjectReason = null;
    saveSelectionMock.mockResolvedValue({ data: { crop_id: 1, selected_supplier_id: 10 } });
    cropListMock.mockResolvedValue({
      data: { results: [{ id: 1, name: 'Basis', seed_rate_value: 1, seed_rate_direct_value: null, seed_rate_pre_cultivation_value: null }] },
    });
    planListMock.mockResolvedValue({ data: { results: [{ id: 1 }] } });
    locationListMock.mockResolvedValue({ data: { results: [{ id: 1, name: 'Hof' }] } });
    fieldListMock.mockResolvedValue({ data: { results: [{ id: 1, name: 'Feld 1', location: 1 }] } });
    bedListMock.mockResolvedValue({ data: { results: [{ id: 1, name: 'Beet 1' }] } });
    supplierListMock.mockResolvedValue({ data: { count: 2, results: [{ id: 10 }, { id: 11 }] } });
  });

  it('shows field-first progressive requirement and no table header when no locations exist', async () => {
    listMock.mockResolvedValue({ data: { count: 0, next: null, previous: null, results: [] } });
    locationListMock.mockResolvedValue({ data: { results: [] } });
    fieldListMock.mockResolvedValue({ data: { results: [] } });
    bedListMock.mockResolvedValue({ data: { results: [] } });

    render(
      <MemoryRouter>
        <FocusManagerProvider><CommandProvider>
          <SeedDemandPage />
        </CommandProvider></FocusManagerProvider>
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByText('seedDemand.progressive.fields.title')).toBeInTheDocument();
    });
    expect(screen.queryByText('seedDemand.columns.crop')).not.toBeInTheDocument();
    expect(screen.queryByText('Keine Einträge vorhanden')).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'common:setupActions.createField' })).toHaveAttribute(
      'href',
      '/app/fields-beds?action=add-parcel',
    );
    expect(screen.queryByRole('link', { name: 'common:setupActions.createBed' })).not.toBeInTheDocument();
  });

  it('shows field-step requirement when a location exists but no fields exist', async () => {
    listMock.mockResolvedValue({ data: { count: 0, next: null, previous: null, results: [] } });
    fieldListMock.mockResolvedValue({ data: { results: [] } });
    bedListMock.mockResolvedValue({ data: { results: [] } });

    render(
      <MemoryRouter>
        <FocusManagerProvider><CommandProvider>
          <SeedDemandPage />
        </CommandProvider></FocusManagerProvider>
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByText('seedDemand.progressive.fields.title')).toBeInTheDocument();
    });
    expect(screen.getByRole('link', { name: 'common:setupActions.createField' })).toHaveAttribute(
      'href',
      '/app/fields-beds?action=add-parcel',
    );
    expect(screen.queryByRole('link', { name: 'common:setupActions.createBed' })).not.toBeInTheDocument();
  });

  it('shows crop-step requirement when locations and beds exist but crops are missing', async () => {
    listMock.mockResolvedValue({ data: { count: 0, next: null, previous: null, results: [] } });
    cropListMock.mockResolvedValue({ data: { results: [] } });
    planListMock.mockResolvedValue({ data: { results: [] } });

    render(
      <MemoryRouter>
        <FocusManagerProvider><CommandProvider>
          <SeedDemandPage />
        </CommandProvider></FocusManagerProvider>
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByText('seedDemand.progressive.crops.title')).toBeInTheDocument();
    });
    expect(screen.getByRole('link', { name: 'common:setupActions.openCropLibrary' })).toHaveAttribute(
      'href',
      '/app/crops?library=true',
    );
    expect(screen.getByRole('link', { name: 'common:setupActions.createCrop' })).toHaveAttribute(
      'href',
      '/app/crops?create=true',
    );
  });

  it('shows plan-step requirement when crops exist but plans are missing', async () => {
    listMock.mockResolvedValue({ data: { count: 0, next: null, previous: null, results: [] } });
    cropListMock.mockResolvedValue({
      data: { results: [{ id: 1, name: 'Karotte', seed_rate_value: 2, seed_rate_direct_value: null, seed_rate_pre_cultivation_value: null }] },
    });
    planListMock.mockResolvedValue({ data: { results: [] } });

    render(
      <MemoryRouter>
        <FocusManagerProvider><CommandProvider>
          <SeedDemandPage />
        </CommandProvider></FocusManagerProvider>
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByText('seedDemand.progressive.plans.title')).toBeInTheDocument();
    });
    expect(screen.getByRole('link', { name: 'common:setupActions.createPlan' })).toBeInTheDocument();
  });

  it('shows no-results empty state when requirements are fulfilled but no rows are calculated', async () => {
    listMock.mockResolvedValue({ data: { count: 0, next: null, previous: null, results: [] } });
    cropListMock.mockResolvedValue({
      data: { results: [{ id: 1, name: 'Karotte', seed_rate_value: 2, seed_rate_direct_value: null, seed_rate_pre_cultivation_value: null }] },
    });
    planListMock.mockResolvedValue({ data: { results: [{ id: 1 }] } });

    render(
      <MemoryRouter>
        <FocusManagerProvider><CommandProvider>
          <SeedDemandPage />
        </CommandProvider></FocusManagerProvider>
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByText('seedDemand.columns.crop')).toBeInTheDocument();
    });
    expect(screen.getByText('seedDemand.emptyStates.noResultsTitle')).toBeInTheDocument();
    expect(screen.getByText('seedDemand.emptyStates.noResultsDescription')).toBeInTheDocument();
  });

  it('shows project-required info instead of a technical error when no project exists', async () => {
    projectRequirementState.shouldShowProjectRequiredState = true;
    projectRequirementState.missingProjectReason = 'no_projects';

    render(
      <MemoryRouter>
        <FocusManagerProvider><CommandProvider>
          <SeedDemandPage />
        </CommandProvider></FocusManagerProvider>
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByText('projectRequired.noProjectsTitle')).toBeInTheDocument();
    });
    expect(screen.getByRole('button', { name: 'projectRequired.createProjectAction' })).toBeInTheDocument();
    expect(screen.queryByText('seedDemand.loadError')).not.toBeInTheDocument();
    expect(listMock).not.toHaveBeenCalled();
  });

  it('still shows a load error for real API failures with active project context', async () => {
    listMock.mockRejectedValueOnce(new Error('network failed'));

    render(
      <MemoryRouter>
        <FocusManagerProvider><CommandProvider>
          <SeedDemandPage />
        </CommandProvider></FocusManagerProvider>
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByText('seedDemand.loadError')).toBeInTheDocument();
    });
    expect(screen.queryByText('seedDemand.progressive.fields.title')).not.toBeInTheDocument();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'runtime.retryAction' }));
    await waitFor(() => expect(listMock).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());

  });

  it('shows crop with variety in parentheses', async () => {
    listMock.mockResolvedValue({
      data: {
        count: 1,
        next: null,
        previous: null,
        results: [
          {
            crop_id: 1,
            crop_name: 'Bohne',
            variety: 'Canadian Wonder',
            supplier: 'Reinsaat',
            supplier_options: [{ supplier_id: 10, supplier_name: 'Reinsaat' }],
            selected_supplier_id: 10,
            required_amount_value: 184.2,
            required_amount_unit: 'g',
            total_grams: 184.2,
            package_suggestion: {
              selection: [{ size_value: 25, size_unit: 'g', count: 8 }],
              total_amount: 200,
              overage: 15.8,
              pack_count: 8,
            },
            warning: null,
          },
        ],
      },
    });

    render(
      <MemoryRouter>
        <FocusManagerProvider><CommandProvider>
          <SeedDemandPage />
        </CommandProvider></FocusManagerProvider>
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByRole('link', { name: 'Bohne (Canadian Wonder)' })).toBeInTheDocument();
    });

    expect(screen.getByRole('link', { name: 'Bohne (Canadian Wonder)' })).toHaveAttribute(
      'href',
      '/app/crops?cropId=1'
    );

    expect(screen.getByText('25 common:units.grams × 8')).toBeInTheDocument();
    expect(screen.queryByText(/Vorschlag:/)).not.toBeInTheDocument();
    expect(screen.queryByText(/over:/i)).not.toBeInTheDocument();
  });

  it('shows amounts and packages in ounces in a project with US customary units (#3231)', async () => {
    listMock.mockResolvedValue({
      data: {
        count: 1,
        next: null,
        previous: null,
        results: [
          {
            crop_id: 1,
            crop_name: 'Bohne',
            variety: 'Canadian Wonder',
            supplier: 'Reinsaat',
            supplier_options: [{ supplier_id: 10, supplier_name: 'Reinsaat' }],
            selected_supplier_id: 10,
            required_amount_value: 184.2,
            required_amount_unit: 'g',
            total_grams: 184.2,
            package_suggestion: {
              selection: [{ size_value: 25, size_unit: 'g', count: 8 }],
              total_amount: 200,
              overage: 15.8,
              pack_count: 8,
            },
            warning: null,
          },
        ],
      },
    });

    render(
      <UsCustomaryProject><MemoryRouter>
        <FocusManagerProvider><CommandProvider>
          <SeedDemandPage />
        </CommandProvider></FocusManagerProvider>
      </MemoryRouter></UsCustomaryProject>
    );

    expect(await screen.findByText('6,5 common:units.ounces')).toBeInTheDocument();
    expect(screen.getByText('0,88 common:units.ounces × 8')).toBeInTheDocument();
    expect(screen.queryByText(/common:units\.grams/)).not.toBeInTheDocument();
  });

  it('uses the localized crop display name when the API provides one', async () => {
    listMock.mockResolvedValue({
      data: {
        count: 1,
        next: null,
        previous: null,
        results: [
          {
            crop_id: 1,
            crop_name: 'Ackerbohne',
            crop_display_name: 'Broad bean',
            crop_display_language_code: 'en',
            variety: 'Hangdown',
            supplier: 'Open Seeds',
            supplier_options: [{ supplier_id: 10, supplier_name: 'Open Seeds' }],
            selected_supplier_id: 10,
            required_amount_value: 100,
            required_amount_unit: 'g',
            total_grams: 100,
            package_suggestion: null,
            warning: null,
          },
        ],
      },
    });

    render(
      <MemoryRouter>
        <FocusManagerProvider><CommandProvider>
          <SeedDemandPage />
        </CommandProvider></FocusManagerProvider>
      </MemoryRouter>
    );

    expect(await screen.findByRole('link', { name: 'Broad bean (Hangdown)' })).toBeInTheDocument();
    expect(screen.queryByText('Ackerbohne (Hangdown)')).not.toBeInTheDocument();
  });

  it('opens row actions from the right-click context menu and copies the visible row as TSV', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });
    listMock.mockResolvedValue({
      data: {
        count: 1,
        next: null,
        previous: null,
        results: [
          {
            crop_id: 1,
            crop_name: 'Bohne',
            variety: 'Canadian Wonder',
            supplier: 'Reinsaat',
            supplier_options: [{ supplier_id: 10, supplier_name: 'Reinsaat' }],
            selected_supplier_id: 10,
            required_amount_value: 184.2,
            required_amount_unit: 'g',
            total_grams: 184.2,
            package_suggestion: {
              selection: [{ size_value: 25, size_unit: 'g', count: 8 }],
              total_amount: 200,
              overage: 15.8,
              pack_count: 8,
            },
            warning: null,
          },
        ],
      },
    });

    render(
      <MemoryRouter>
        <FocusManagerProvider><CommandProvider>
          <SeedDemandPage />
        </CommandProvider></FocusManagerProvider>
      </MemoryRouter>
    );

    const cropLink = await screen.findByRole('link', { name: 'Bohne (Canadian Wonder)' });
    const row = cropLink.closest('tr');
    expect(row).not.toBeNull();

    const contextMenuEvent = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
    const stopPropagationSpy = vi.spyOn(contextMenuEvent, 'stopPropagation');
    fireEvent(row as HTMLTableRowElement, contextMenuEvent);
    expect(screen.getByRole('menuitem', { name: 'seedDemand.contextMenu.openCrop' })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: 'seedDemand.contextMenu.editCrop' })).toBeInTheDocument();
    expect(contextMenuEvent.defaultPrevented).toBe(true);
    expect(stopPropagationSpy).toHaveBeenCalled();
    fireEvent.click(screen.getByRole('menuitem', { name: 'actions.copyRow' }));

    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith(
        'Bohne (Canadian Wonder)\t184,20 common:units.grams\tReinsaat\t25 common:units.grams × 8',
      );
    });
  });

  it('opens the app context menu when right-clicking directly on an icon inside the row (not the native browser menu)', async () => {
    listMock.mockResolvedValue({
      data: {
        count: 1,
        next: null,
        previous: null,
        results: [
          {
            crop_id: 1,
            crop_name: 'Bohne',
            variety: 'Canadian Wonder',
            supplier: 'Reinsaat',
            supplier_options: [{ supplier_id: 10, supplier_name: 'Reinsaat' }],
            selected_supplier_id: 10,
            required_amount_value: 184.2,
            required_amount_unit: 'g',
            total_grams: 184.2,
            package_suggestion: null,
            warning: null,
          },
        ],
      },
    });

    render(
      <MemoryRouter>
        <FocusManagerProvider><CommandProvider>
          <SeedDemandPage />
        </CommandProvider></FocusManagerProvider>
      </MemoryRouter>
    );

    const cropLink = await screen.findByRole('link', { name: 'Bohne (Canadian Wonder)' });
    const actionsButton = screen.getByRole('button', { name: 'common:actions.actions' });
    // The right-click lands on the icon's inner <path>, an SVGElement, not the
    // <button> (HTMLElement) itself - this is what a real right-click on a
    // MUI icon hits, and is the regression this test guards against.
    const iconPath = actionsButton.querySelector('svg path');
    expect(iconPath).not.toBeNull();

    const contextMenuEvent = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
    fireEvent(iconPath as Element, contextMenuEvent);

    expect(screen.getByRole('menuitem', { name: 'seedDemand.contextMenu.openCrop' })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: 'seedDemand.contextMenu.editCrop' })).toBeInTheDocument();
    // The native browser context menu must not appear alongside the app's own.
    expect(contextMenuEvent.defaultPrevented).toBe(true);
    expect(cropLink).toBeInTheDocument();
  });

  it('opens the app context menu from a touch long-press on the row, and suppresses the trailing click', async () => {
    listMock.mockResolvedValue({
      data: {
        count: 1,
        next: null,
        previous: null,
        results: [
          {
            crop_id: 1,
            crop_name: 'Bohne',
            variety: 'Canadian Wonder',
            supplier: 'Reinsaat',
            supplier_options: [{ supplier_id: 10, supplier_name: 'Reinsaat' }],
            selected_supplier_id: 10,
            required_amount_value: 184.2,
            required_amount_unit: 'g',
            total_grams: 184.2,
            package_suggestion: null,
            warning: null,
          },
        ],
      },
    });

    render(
      <MemoryRouter>
        <FocusManagerProvider><CommandProvider>
          <SeedDemandPage />
        </CommandProvider></FocusManagerProvider>
      </MemoryRouter>
    );

    const cropLink = await screen.findByRole('link', { name: 'Bohne (Canadian Wonder)' });
    const row = cropLink.closest('tr') as HTMLTableRowElement;

    let touchEndEvent: TouchEvent;
    vi.useFakeTimers();
    try {
      fireEvent.touchStart(row, { touches: [{ identifier: 1, clientX: 10, clientY: 10 }] });
      act(() => {
        vi.advanceTimersByTime(600);
      });
      // A real browser would synthesize a trailing click from this touchend
      // unless its default is prevented — jsdom doesn't perform that
      // synthesis itself, so defaultPrevented is the testable proxy here.
      touchEndEvent = new TouchEvent('touchend', { bubbles: true, cancelable: true });
      fireEvent(row, touchEndEvent);
    } finally {
      vi.useRealTimers();
    }

    expect(screen.getByRole('menuitem', { name: 'seedDemand.contextMenu.openCrop' })).toBeInTheDocument();
    expect(touchEndEvent!.defaultPrevented).toBe(true);
  });

  it('does not open the context menu on a short tap of a seed demand row', async () => {
    listMock.mockResolvedValue({
      data: {
        count: 1,
        next: null,
        previous: null,
        results: [
          {
            crop_id: 1,
            crop_name: 'Bohne',
            variety: 'Canadian Wonder',
            supplier: 'Reinsaat',
            supplier_options: [{ supplier_id: 10, supplier_name: 'Reinsaat' }],
            selected_supplier_id: 10,
            required_amount_value: 184.2,
            required_amount_unit: 'g',
            total_grams: 184.2,
            package_suggestion: null,
            warning: null,
          },
        ],
      },
    });

    render(
      <MemoryRouter>
        <FocusManagerProvider><CommandProvider>
          <SeedDemandPage />
        </CommandProvider></FocusManagerProvider>
      </MemoryRouter>
    );

    const cropLink = await screen.findByRole('link', { name: 'Bohne (Canadian Wonder)' });
    const row = cropLink.closest('tr') as HTMLTableRowElement;

    vi.useFakeTimers();
    try {
      fireEvent.touchStart(row, { touches: [{ identifier: 1, clientX: 10, clientY: 10 }] });
      fireEvent.touchEnd(row);
      act(() => {
        vi.advanceTimersByTime(600);
      });
    } finally {
      vi.useRealTimers();
    }

    expect(screen.queryByRole('menuitem', { name: 'seedDemand.contextMenu.openCrop' })).not.toBeInTheDocument();
  });

  it('still opens the icon normally on left-click after the context-menu fix (unchanged behavior)', async () => {
    listMock.mockResolvedValue({
      data: {
        count: 1,
        next: null,
        previous: null,
        results: [
          {
            crop_id: 1,
            crop_name: 'Bohne',
            variety: 'Canadian Wonder',
            supplier: 'Reinsaat',
            supplier_options: [{ supplier_id: 10, supplier_name: 'Reinsaat' }],
            selected_supplier_id: 10,
            required_amount_value: 184.2,
            required_amount_unit: 'g',
            total_grams: 184.2,
            package_suggestion: null,
            warning: null,
          },
        ],
      },
    });

    render(
      <MemoryRouter>
        <FocusManagerProvider><CommandProvider>
          <SeedDemandPage />
        </CommandProvider></FocusManagerProvider>
      </MemoryRouter>
    );

    await screen.findByRole('link', { name: 'Bohne (Canadian Wonder)' });
    fireEvent.click(screen.getByRole('button', { name: 'common:actions.actions' }));

    expect(screen.getByRole('menuitem', { name: 'seedDemand.contextMenu.openCrop' })).toBeInTheDocument();
  });

  it('leaves the native browser context menu untouched outside the table', async () => {
    listMock.mockResolvedValue({
      data: {
        count: 1,
        next: null,
        previous: null,
        results: [
          {
            crop_id: 1,
            crop_name: 'Bohne',
            variety: 'Canadian Wonder',
            supplier: 'Reinsaat',
            supplier_options: [{ supplier_id: 10, supplier_name: 'Reinsaat' }],
            selected_supplier_id: 10,
            required_amount_value: 184.2,
            required_amount_unit: 'g',
            total_grams: 184.2,
            package_suggestion: null,
            warning: null,
          },
        ],
      },
    });

    render(
      <MemoryRouter>
        <FocusManagerProvider><CommandProvider>
          <SeedDemandPage />
        </CommandProvider></FocusManagerProvider>
      </MemoryRouter>
    );

    await screen.findByRole('link', { name: 'Bohne (Canadian Wonder)' });

    const contextMenuEvent = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
    fireEvent(document.body, contextMenuEvent);

    expect(contextMenuEvent.defaultPrevented).toBe(false);
    expect(screen.queryByRole('menuitem', { name: 'seedDemand.contextMenu.openCrop' })).not.toBeInTheDocument();
  });

  it('opens row actions from the inline actions menu', async () => {
    listMock.mockResolvedValue({
      data: {
        count: 1,
        next: null,
        previous: null,
        results: [
          {
            crop_id: 1,
            crop_name: 'Bohne',
            variety: 'Canadian Wonder',
            supplier: 'Reinsaat',
            supplier_options: [{ supplier_id: 10, supplier_name: 'Reinsaat' }],
            selected_supplier_id: 10,
            required_amount_value: 184.2,
            required_amount_unit: 'g',
            total_grams: 184.2,
            package_suggestion: null,
            warning: null,
          },
        ],
      },
    });

    render(
      <MemoryRouter>
        <FocusManagerProvider><CommandProvider>
          <SeedDemandPage />
        </CommandProvider></FocusManagerProvider>
      </MemoryRouter>
    );

    await screen.findByRole('link', { name: 'Bohne (Canadian Wonder)' });
    fireEvent.click(screen.getByRole('button', { name: 'common:actions.actions' }));

    expect(screen.getByRole('menuitem', { name: 'seedDemand.contextMenu.openCrop' })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: 'seedDemand.contextMenu.editCrop' })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: 'actions.copyRow' })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: 'actions.copyTable' })).toBeInTheDocument();
  });

  it('copies the visible seed demand table including headers as TSV', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });
    listMock.mockResolvedValue({
      data: {
        count: 1,
        next: null,
        previous: null,
        results: [
          {
            crop_id: 2,
            crop_name: 'Salat',
            supplier: 'Reinsaat',
            supplier_options: [{ supplier_id: 10, supplier_name: 'Reinsaat' }],
            selected_supplier_id: 10,
            required_amount_value: 0.25,
            required_amount_unit: 'g',
            total_grams: 0.25,
            package_suggestion: null,
            warning: null,
          },
        ],
      },
    });

    render(
      <MemoryRouter>
        <FocusManagerProvider><CommandProvider>
          <SeedDemandPage />
        </CommandProvider></FocusManagerProvider>
      </MemoryRouter>
    );

    const cropLink = await screen.findByRole('link', { name: 'Salat' });
    const row = cropLink.closest('tr');
    expect(row).not.toBeNull();

    fireEvent.contextMenu(row as HTMLTableRowElement);
    fireEvent.click(screen.getByRole('menuitem', { name: 'actions.copyTable' }));

    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith(
        [
          'seedDemand.columns.crop\tseedDemand.columns.requiredAmount\tseedDemand.columns.supplier\tseedDemand.columns.packages',
          'Salat\t0,25 common:units.grams\tReinsaat\tseedDemand.noPackagesAvailable',
        ].join('\n'),
      );
    });
  });

  it('shows compact fallback text when no package suggestion is available', async () => {
    listMock.mockResolvedValue({
      data: {
        count: 1,
        next: null,
        previous: null,
        results: [
          {
            crop_id: 2,
            crop_name: 'Salat',
            supplier: 'Reinsaat',
            supplier_options: [{ supplier_id: 10, supplier_name: 'Reinsaat' }],
            selected_supplier_id: 10,
            required_amount_value: 0.25,
            required_amount_unit: 'g',
            total_grams: 0.25,
            package_suggestion: null,
            warning: null,
          },
        ],
      },
    });

    render(
      <MemoryRouter>
        <FocusManagerProvider><CommandProvider>
          <SeedDemandPage />
        </CommandProvider></FocusManagerProvider>
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByText('seedDemand.noPackagesAvailable')).toBeInTheDocument();
    });
  });

  it('shows missing TKG guidance instead of a seed total', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });
    listMock.mockResolvedValue({
      data: {
        count: 1,
        next: null,
        previous: null,
        results: [
          {
            crop_id: 2,
            crop_name: 'Kresse',
            supplier: 'Reinsaat',
            supplier_options: [{ supplier_id: 10, supplier_name: 'Reinsaat' }],
            selected_supplier_id: 10,
            required_amount_value: null,
            required_amount_unit: 'g',
            required_amount_warning: 'missing_tkg',
            total_grams: null,
            package_suggestion: {
              selection: [{ size_value: 1000, size_unit: 'seeds', count: 2 }],
              total_amount: 2000,
              overage: 0,
              pack_count: 2,
              unit: 'seeds',
            },
            warning: null,
          },
        ],
      },
    });

    render(
      <MemoryRouter>
        <FocusManagerProvider><CommandProvider>
          <SeedDemandPage />
        </CommandProvider></FocusManagerProvider>
      </MemoryRouter>
    );

    const cropLink = await screen.findByRole('link', { name: 'Kresse' });
    expect(screen.getByText('TKG fehlt')).toBeInTheDocument();
    expect(screen.queryByText(/2.000,00 seedDemand.unitSeeds/)).not.toBeInTheDocument();

    const row = cropLink.closest('tr');
    expect(row).not.toBeNull();
    fireEvent.contextMenu(row as HTMLTableRowElement);
    fireEvent.click(screen.getByRole('menuitem', { name: 'actions.copyRow' }));

    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith(
        'Kresse\tTKG fehlt\tReinsaat\t1.000 seedDemand.unitSeeds × 2',
      );
    });
  });

  it('does not trigger supplier auto-save on initial load', async () => {
    listMock.mockResolvedValueOnce({
      data: {
        count: 1,
        next: null,
        previous: null,
        results: [
          {
            crop_id: 5,
            crop_name: 'Spinat',
            supplier: 'Only Supplier',
            supplier_options: [{ supplier_id: 10, supplier_name: 'Only Supplier' }],
            selected_supplier_id: 10,
            required_amount_value: 12,
            required_amount_unit: 'g',
            total_grams: 12,
            package_suggestion: null,
            warning: null,
          },
        ],
      },
    });

    render(
      <MemoryRouter>
        <FocusManagerProvider><CommandProvider>
          <SeedDemandPage />
        </CommandProvider></FocusManagerProvider>
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByText('Spinat')).toBeInTheDocument();
    });
    expect(saveSelectionMock).not.toHaveBeenCalled();
    expect(listMock).toHaveBeenCalledTimes(1);
  });

  it('shows supplier dropdown when multiple suppliers are available', async () => {
    listMock
      .mockResolvedValueOnce({
        data: {
          count: 1,
          next: null,
          previous: null,
          results: [
            {
              crop_id: 3,
              crop_name: 'Karotte',
              supplier: 'Reinsaat',
              selected_supplier_id: 10,
              supplier_options: [
                { supplier_id: 10, supplier_name: 'Reinsaat' },
                { supplier_id: 11, supplier_name: 'Bingenheimer' },
              ],
              required_amount_value: 55,
              required_amount_unit: 'g',
              total_grams: 55,
              package_suggestion: {
                selection: [{ size_value: 5, size_unit: 'g', count: 1 }, { size_value: 50, size_unit: 'g', count: 1 }],
                total_amount: 55,
                overage: 0,
                pack_count: 2,
              },
              warning: null,
            },
          ],
        },
      })
      .mockResolvedValueOnce({
        data: {
          count: 1,
          next: null,
          previous: null,
          results: [
            {
              crop_id: 3,
              crop_name: 'Karotte',
              supplier: 'Bingenheimer',
              selected_supplier_id: 11,
              supplier_options: [
                { supplier_id: 10, supplier_name: 'Reinsaat' },
                { supplier_id: 11, supplier_name: 'Bingenheimer' },
              ],
              required_amount_value: 55,
              required_amount_unit: 'g',
              total_grams: 55,
              package_suggestion: {
                selection: [{ size_value: 25, size_unit: 'g', count: 1 }, { size_value: 100, size_unit: 'g', count: 1 }],
                total_amount: 125,
                overage: 70,
                pack_count: 2,
              },
              warning: null,
            },
          ],
        },
      });

    render(
      <MemoryRouter>
        <FocusManagerProvider><CommandProvider>
          <SeedDemandPage />
        </CommandProvider></FocusManagerProvider>
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByRole('combobox')).toBeInTheDocument();
    });

    fireEvent.mouseDown(screen.getByRole('combobox'));
    fireEvent.click(screen.getByRole('option', { name: 'Bingenheimer' }));

    await waitFor(() => {
      expect(saveSelectionMock).toHaveBeenCalledWith(3, 11);
      expect(listMock).toHaveBeenCalledTimes(2);
    });
  });

  it('opens the offer form even when the project has no suppliers', async () => {
    supplierListMock.mockResolvedValue({ data: { count: 0, results: [] } });
    listMock.mockResolvedValue({
      data: {
        count: 1,
        next: null,
        previous: null,
        results: [
          {
            crop_id: 4,
            crop_name: 'Kohlrabi',
            supplier: '',
            selected_supplier_id: null,
            supplier_options: [],
            required_amount_value: 4,
            required_amount_unit: 'g',
            total_grams: 4,
            package_suggestion: null,
            warning: 'Keine Lieferantendaten vorhanden.',
          },
        ],
      },
    });

    render(
      <MemoryRouter>
        <FocusManagerProvider><CommandProvider>
          <SeedDemandPage />
        </CommandProvider></FocusManagerProvider>
      </MemoryRouter>
    );

    expect(await screen.findByRole('link', { name: 'seedDemand.assignSupplierAction' }))
      .toHaveAttribute('href', '/app/crops?cropId=4&offer=new');
    expect(screen.queryByText('seedDemand.noSupplierInProject')).not.toBeInTheDocument();
  });

  it('shows read-only supplier state when no suppliers are available', async () => {
    listMock.mockResolvedValue({
      data: {
        count: 1,
        next: null,
        previous: null,
        results: [
          {
            crop_id: 4,
            crop_name: 'Mangold',
            supplier: '',
            selected_supplier_id: null,
            supplier_options: [],
            required_amount_value: 4,
            required_amount_unit: 'g',
            total_grams: 4,
            package_suggestion: null,
            warning: 'Keine Lieferantendaten vorhanden.',
          },
        ],
      },
    });

    render(
      <MemoryRouter>
        <FocusManagerProvider><CommandProvider>
          <SeedDemandPage />
        </CommandProvider></FocusManagerProvider>
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.queryByText('seedDemand.noSupplierAvailable')).not.toBeInTheDocument();
      expect(screen.getByRole('link', { name: 'seedDemand.assignSupplierAction' })).toBeInTheDocument();
    });

    expect(screen.getByRole('link', { name: 'seedDemand.assignSupplierAction' })).toHaveAttribute(
      'href',
      '/app/crops?cropId=4&offer=new',
    );
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
  });

  it('shows single supplier as read-only without auto-saving selection', async () => {
    listMock.mockResolvedValueOnce({
      data: {
        count: 1,
        next: null,
        previous: null,
        results: [
          {
            crop_id: 5,
            crop_name: 'Spinat',
            supplier: '',
            selected_supplier_id: null,
            supplier_options: [{ supplier_id: 22, supplier_name: 'Reinsaat' }],
            required_amount_value: 12,
            required_amount_unit: 'g',
            total_grams: 12,
            package_suggestion: null,
            warning: null,
          },
        ],
      },
    });

    render(
      <MemoryRouter>
        <FocusManagerProvider><CommandProvider>
          <SeedDemandPage />
        </CommandProvider></FocusManagerProvider>
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByText('Spinat')).toBeInTheDocument();
    });
    expect(saveSelectionMock).not.toHaveBeenCalled();
    expect(listMock).toHaveBeenCalledTimes(1);
    expect(screen.getByText('seedDemand.noPackagesAvailable')).toBeInTheDocument();
    expect(screen.getByText('Reinsaat')).toBeInTheDocument();
    expect(screen.queryByText('seedDemand.selectSupplier')).not.toBeInTheDocument();
    // Nothing to choose between: plain text, no disabled control.
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
    expect(screen.getByTestId('seed-demand-supplier-5')).toHaveTextContent('Reinsaat');
  });

  it('labels the empty entry as a prompt while no supplier is selected', async () => {
    listMock.mockResolvedValue({
      data: {
        count: 1,
        next: null,
        previous: null,
        results: [
          {
            crop_id: 6,
            crop_name: 'Rote Bete',
            supplier: '',
            selected_supplier_id: null,
            supplier_options: [
              { supplier_id: 30, supplier_name: 'Supplier A' },
              { supplier_id: 31, supplier_name: 'Supplier B' },
            ],
            required_amount_value: 18,
            required_amount_unit: 'g',
            total_grams: 18,
            package_suggestion: null,
            warning: null,
          },
        ],
      },
    });

    render(
      <MemoryRouter>
        <FocusManagerProvider><CommandProvider>
          <SeedDemandPage />
        </CommandProvider></FocusManagerProvider>
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByRole('combobox')).toBeInTheDocument();
    });

    fireEvent.mouseDown(screen.getByRole('combobox'));
    expect(screen.getByRole('option', { name: 'seedDemand.selectSupplier' })).toBeInTheDocument();
  });

  it('clears a chosen supplier through the empty entry at the top of the list', async () => {
    const row = {
      crop_id: 7,
      crop_name: 'Buschbohne',
      supplier_options: [
        { supplier_id: 30, supplier_name: 'Supplier A' },
        { supplier_id: 31, supplier_name: 'Supplier B' },
      ],
      required_amount_value: 18,
      required_amount_unit: 'g',
      total_grams: 18,
      warning: null,
    };
    const page = (result: object) => ({ data: { count: 1, next: null, previous: null, results: [result] } });
    listMock
      .mockResolvedValueOnce(page({
        ...row,
        selected_supplier_id: 31,
        package_suggestion: {
          selection: [{ size_value: 25, size_unit: 'g', count: 1 }], total_amount: 25, overage: 7, pack_count: 1,
        },
      }))
      .mockResolvedValue(page({ ...row, selected_supplier_id: null, package_suggestion: null }));

    render(
      <MemoryRouter>
        <FocusManagerProvider><CommandProvider>
          <SeedDemandPage />
        </CommandProvider></FocusManagerProvider>
      </MemoryRouter>
    );

    fireEvent.mouseDown(await screen.findByRole('combobox'));
    const options = screen.getAllByRole('option');
    expect(options[0]).toHaveTextContent('seedDemand.clearSupplier');
    fireEvent.click(options[0]);

    await waitFor(() => expect(saveSelectionMock).toHaveBeenCalledWith(7, null));
    await waitFor(() => expect(screen.getByRole('combobox')).toHaveTextContent('seedDemand.selectSupplier'));
    expect(screen.queryByText(/25/)).not.toBeInTheDocument();
  });

  it('renders exactly one row per crop in seed demand table', async () => {
    listMock.mockResolvedValue({
      data: {
        count: 2,
        next: null,
        previous: null,
        results: [
          {
            crop_id: 10,
            crop_name: 'Karotte',
            supplier_options: [{ supplier_id: 1, supplier_name: 'Supplier A' }],
            selected_supplier_id: 1,
            required_amount_value: 20,
            required_amount_unit: 'g',
            total_grams: 20,
            package_suggestion: null,
            warning: null,
          },
          {
            crop_id: 11,
            crop_name: 'Salat',
            supplier_options: [{ supplier_id: 2, supplier_name: 'Supplier B' }],
            selected_supplier_id: 2,
            required_amount_value: 10,
            required_amount_unit: 'g',
            total_grams: 10,
            package_suggestion: null,
            warning: null,
          },
        ],
      },
    });

    render(
      <MemoryRouter>
        <FocusManagerProvider><CommandProvider>
          <SeedDemandPage />
        </CommandProvider></FocusManagerProvider>
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByRole('row', { name: /Karotte/i })).toBeInTheDocument();
      expect(screen.getByRole('row', { name: /Salat/i })).toBeInTheDocument();
    });

    expect(screen.getAllByRole('row')).toHaveLength(3);
  });

  it('shows a plain dash without a link in the packages column when no supplier is configured', async () => {
    listMock.mockResolvedValue({
      data: {
        count: 1,
        next: null,
        previous: null,
        results: [
          {
            crop_id: 7,
            crop_name: 'Mangold',
            supplier: '',
            selected_supplier_id: null,
            supplier_options: [],
            required_amount_value: 4,
            required_amount_unit: 'g',
            total_grams: 4,
            package_suggestion: null,
            warning: 'Keine Lieferantendaten vorhanden.',
          },
        ],
      },
    });

    render(
      <MemoryRouter>
        <FocusManagerProvider><CommandProvider>
          <SeedDemandPage />
        </CommandProvider></FocusManagerProvider>
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByText('Mangold')).toBeInTheDocument();
    });
    const row = screen.getByText('Mangold').closest('tr');
    expect(row).not.toBeNull();
    const cells = (row as HTMLTableRowElement).querySelectorAll('td');
    const packagesCell = cells[cells.length - 1];
    expect(packagesCell.textContent).toBe('—');
    expect(packagesCell.querySelector('a')).toBeNull();
    const tooltipTrigger = packagesCell.querySelector('.ofp-full-cell-tooltip-trigger');
    expect(tooltipTrigger).not.toBeNull();
    expect(tooltipTrigger).toHaveStyle({ position: 'absolute', inset: '0' });
    fireEvent.mouseOver(tooltipTrigger as Element);
    expect(await screen.findByRole('tooltip')).toHaveTextContent('seedDemand.noSupplierConfiguredTooltip');
  });

  it('shows a not-configured link in the packages column when the supplier has no packaging sizes', async () => {
    listMock.mockResolvedValue({
      data: {
        count: 1,
        next: null,
        previous: null,
        results: [
          {
            crop_id: 8,
            crop_name: 'Radieschen',
            supplier: 'Reinsaat',
            supplier_options: [{ supplier_id: 10, offer_id: 27, supplier_name: 'Reinsaat' }],
            selected_supplier_id: 10,
            required_amount_value: 30,
            required_amount_unit: 'g',
            total_grams: 30,
            seed_packages: [],
            package_suggestion: null,
            warning: null,
          },
        ],
      },
    });

    render(
      <MemoryRouter>
        <FocusManagerProvider><CommandProvider>
          <SeedDemandPage />
        </CommandProvider></FocusManagerProvider>
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByRole('link', { name: /seedDemand.addPackageSize/ })).toBeInTheDocument();
    });
    expect(screen.getByRole('link', { name: /seedDemand.addPackageSize/ })).toHaveAttribute(
      'href',
      '/app/crops?cropId=8&offer=27',
    );
  });

  it('shows a distinctly styled calculation error when supplier and packaging data exist but no suggestion could be computed', async () => {
    listMock.mockResolvedValue({
      data: {
        count: 1,
        next: null,
        previous: null,
        results: [
          {
            crop_id: 9,
            crop_name: 'Pastinake',
            supplier: 'Reinsaat',
            supplier_options: [{ supplier_id: 10, supplier_name: 'Reinsaat' }],
            selected_supplier_id: 10,
            required_amount_value: 30,
            required_amount_unit: 'g',
            total_grams: 30,
            seed_packages: [{ size_value: 25, size_unit: 'g' }],
            package_suggestion: null,
            warning: 'Inconsistent data.',
          },
        ],
      },
    });

    render(
      <MemoryRouter>
        <FocusManagerProvider><CommandProvider>
          <SeedDemandPage />
        </CommandProvider></FocusManagerProvider>
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByText(/seedDemand.noPackageCalculationPossible/)).toBeInTheDocument();
    });
    expect(screen.queryByRole('link', { name: /seedDemand.noPackageCalculationPossible/ })).not.toBeInTheDocument();
  });

  it('shows calculation blockers and full-cell tooltips when total demand is unavailable', async () => {
    listMock.mockResolvedValue({
      data: {
        count: 1,
        next: null,
        previous: null,
        results: [
          {
            crop_id: 10,
            crop_name: 'Mais',
            variety: 'rot',
            supplier: 'Reinsaat',
            supplier_options: [{ supplier_id: 10, supplier_name: 'Reinsaat' }],
            selected_supplier_id: 10,
            required_amount_value: null,
            required_amount_unit: 'g',
            required_amount_warning: null,
            calculation_blockers: ['missing_row_spacing', 'missing_area'],
            total_grams: null,
            seed_packages: [{ size_value: 25, size_unit: 'g' }],
            package_suggestion: null,
            blocker_inputs: {
              missing_area: [
                { field: 'area_usage_sqm', plan_id: 83, season_id: 7, area_name: 'Beet 1', planting_date: '2026-04-01' },
                { field: 'area_usage_sqm', plan_id: 86, season_id: 7, area_name: 'Beet 2', planting_date: '2026-04-02' },
              ],
              missing_row_spacing: [{ field: 'row_spacing_m', crop_id: 8 }],
            },
            package_blocker: 'required_amount_unavailable',
            warning: null,
          },
        ],
      },
    });
    cropListMock.mockResolvedValue({
      data: { results: [{ id: 8, name: 'Mais', seed_rate_value: 1, seed_rate_direct_value: null, seed_rate_pre_cultivation_value: null }] },
    });

    render(
      <MemoryRouter>
        <FocusManagerProvider><CommandProvider>
          <SeedDemandPage />
        </CommandProvider></FocusManagerProvider>
      </MemoryRouter>
    );

    const cropLink = await screen.findByRole('link', { name: 'Mais (rot)' });
    const row = cropLink.closest('tr');
    expect(row).not.toBeNull();
    const cells = Array.from((row as HTMLTableRowElement).querySelectorAll('td'));
    expect(cells).toHaveLength(4);
    const totalDemandCell = cells[1];
    expect(totalDemandCell).toHaveTextContent('Beetfläche fehlt');
    expect(totalDemandCell).toHaveTextContent('Reihenabstand fehlt');
    expect(totalDemandCell).toHaveClass('MuiTableCell-alignLeft');
    const links = Array.from(totalDemandCell.querySelectorAll('a'));
    expect(links.map(link => [link.textContent, link.getAttribute('href')])).toEqual([
      [expect.stringMatching(/^Beetfläche ergänzen\u00a0· Beet 1\u00a0· /), '/app/planting-plans?planId=83&edit=true&demandField=area_m2&sourceSeason=7'],
      [expect.stringMatching(/^Beetfläche ergänzen\u00a0· Beet 2\u00a0· /), '/app/planting-plans?planId=86&edit=true&demandField=area_m2&sourceSeason=7'],
      ['Reihenabstand ergänzen\u00a0· Mais', '/app/crops?cropId=8&action=edit&focus=row_spacing_m'],
    ]);
    expect(totalDemandCell).not.toHaveTextContent('#');
    expect(cells[2]).toHaveTextContent('Reinsaat');
    expect(cells[3].textContent).toBe('—');

    const packageTrigger = cells.at(-1)?.querySelector('.ofp-full-cell-tooltip-trigger');
    expect(packageTrigger).not.toBeNull();
    fireEvent.mouseOver(packageTrigger as Element);
    expect(await screen.findByRole('tooltip', { name: /Kein Packungsvorschlag/ })).toHaveTextContent(
      'Kein Packungsvorschlag. Fehlende Angaben: Beetfläche fehlt, Reihenabstand fehlt.',
    );
  });

  it('orders the columns crop, total demand, supplier and packages with right-aligned amounts', async () => {
    listMock.mockResolvedValue({
      data: {
        count: 1, next: null, previous: null,
        results: [{
          crop_id: 1, crop_name: 'Bohne', supplier: 'Reinsaat',
          supplier_options: [{ supplier_id: 10, supplier_name: 'Reinsaat' }], selected_supplier_id: 10,
          required_amount_value: 4, required_amount_unit: 'g', total_grams: 4,
          package_suggestion: null, warning: null,
        }],
      },
    });

    render(
      <MemoryRouter>
        <FocusManagerProvider><CommandProvider>
          <SeedDemandPage />
        </CommandProvider></FocusManagerProvider>
      </MemoryRouter>
    );

    const cropLink = await screen.findByRole('link', { name: 'Bohne' });
    expect(screen.getAllByRole('columnheader').map(header => header.textContent)).toEqual([
      'seedDemand.columns.crop',
      'seedDemand.columns.requiredAmount',
      'seedDemand.columns.supplier',
      'seedDemand.columns.packages',
    ]);
    const cells = Array.from(cropLink.closest('tr')?.querySelectorAll('td') ?? []);
    expect(cells[1]).toHaveTextContent('4,00 common:units.grams');
    expect(cells[1]).toHaveClass('MuiTableCell-alignRight');
    expect(cells[2]).toHaveTextContent('Reinsaat');
  });

  describe('on a phone', () => {
    const originalMatchMedia = window.matchMedia;

    beforeEach(() => {
      window.matchMedia = vi.fn().mockImplementation((query: string) => ({
        matches: true,
        media: query,
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(),
      }));
    });

    afterEach(() => {
      window.matchMedia = originalMatchMedia;
    });

    it('shows compact cards with every correction and no disclosure', async () => {
      listMock.mockResolvedValue({
        data: {
          count: 2, next: null, previous: null,
          results: [
            {
              crop_id: 10, crop_name: 'Karotte', supplier: '', supplier_options: [], selected_supplier_id: null,
              required_amount_value: null, required_amount_unit: 'g', total_grams: null,
              calculation_blockers: ['missing_area', 'missing_row_spacing'],
              blocker_inputs: {
                missing_area: [{ field: 'area_usage_sqm', plan_id: 83, season_id: 7, area_name: 'Beet 1', planting_date: null }],
                missing_row_spacing: [{ field: 'row_spacing_m', crop_id: 10 }],
              },
              package_blocker: 'required_amount_unavailable', package_suggestion: null, warning: null,
            },
            {
              crop_id: 11, crop_name: 'Kresse', supplier: '',
              supplier_options: [{ supplier_id: 10, supplier_name: 'Nord' }, { supplier_id: 11, supplier_name: 'Süd' }],
              selected_supplier_id: 11, required_amount_value: 4, required_amount_unit: 'g', total_grams: 4,
              seed_packages: [{ size_value: 5, size_unit: 'g' }],
              package_suggestion: { selection: [{ size_value: 5, size_unit: 'g', count: 1 }], total_amount: 5, overage: 1, pack_count: 1 },
              warning: null,
            },
          ],
        },
      });

      render(
        <MemoryRouter>
          <FocusManagerProvider><CommandProvider>
            <SeedDemandPage />
          </CommandProvider></FocusManagerProvider>
        </MemoryRouter>
      );

      const carrot = (await screen.findByRole('link', { name: 'Karotte' })).closest('li') as HTMLElement;
      expect(screen.queryByRole('table')).not.toBeInTheDocument();
      expect(document.querySelector('li button[aria-expanded]')).toBeNull();
      expect(carrot).toHaveTextContent('Beetfläche fehlt');
      expect(within(carrot).getByRole('link', { name: 'Beetfläche ergänzen\u00a0· Beet 1' })).toHaveAttribute(
        'href', '/app/planting-plans?planId=83&edit=true&demandField=area_m2&sourceSeason=7',
      );
      expect(within(carrot).getByRole('link', { name: 'Reihenabstand ergänzen' })).toBeInTheDocument();
      expect(within(carrot).getByRole('link', { name: /seedDemand.assignSupplierAction/ })).toBeInTheDocument();
      expect(within(carrot).queryByText('seedDemand.columns.packages')).not.toBeInTheDocument();
      expect(within(carrot).queryByText('seedDemand.columns.crop')).not.toBeInTheDocument();

      const cress = screen.getByRole('link', { name: 'Kresse' }).closest('li') as HTMLElement;
      expect(within(cress).getByText('4,00 common:units.grams')).toBeInTheDocument();
      expect(within(cress).getByRole('combobox', { name: 'seedDemand.columns.supplier' })).toHaveTextContent('Süd');
      expect(within(cress).getByText('seedDemand.columns.packages')).toBeInTheDocument();
      expect(within(cress).getByText('5 common:units.grams')).toBeInTheDocument();

      fireEvent.contextMenu(cress);
      expect(screen.getByRole('menuitem', { name: 'seedDemand.contextMenu.openCrop' })).toBeInTheDocument();
    });
  });
});

function LocationProbe() {
  const location = useLocation();
  return <output data-testid="location">{`${location.pathname}${location.search}`}</output>;
}

const seedDemandRow = (overrides: Record<string, unknown>) => ({
  crop_id: 4,
  crop_name: 'Kohlrabi',
  supplier: '',
  selected_supplier_id: null,
  supplier_options: [],
  required_amount_value: 4,
  required_amount_unit: 'g',
  total_grams: 4,
  seed_packages: [],
  package_suggestion: null,
  warning: null,
  ...overrides,
});

const listResponse = (rows: Record<string, unknown>[]) => ({ data: { count: rows.length, next: null, previous: null, results: rows } });

function renderSeedDemandPage() {
  return render(
    <MemoryRouter initialEntries={['/app/seed-demand']}>
      <FocusManagerProvider><CommandProvider>
        <SeedDemandPage />
        <LocationProbe />
      </CommandProvider></FocusManagerProvider>
    </MemoryRouter>,
  );
}

describe('SeedDemandPage offer editor', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.localStorage.clear();
    projectRequirementState.shouldShowProjectRequiredState = false;
    projectRequirementState.missingProjectReason = null;
    cropListMock.mockResolvedValue({ data: { results: [{ id: 4, name: 'Kohlrabi' }] } });
    planListMock.mockResolvedValue({ data: { results: [{ id: 1 }] } });
    locationListMock.mockResolvedValue({ data: { results: [{ id: 1, name: 'Hof' }] } });
    fieldListMock.mockResolvedValue({ data: { results: [{ id: 1, name: 'Feld 1', location: 1 }] } });
    bedListMock.mockResolvedValue({ data: { results: [{ id: 1, name: 'Beet 1' }] } });
    supplierListMock.mockResolvedValue({ data: { count: 1, results: [{ id: 10 }] } });
  });

  it('opens Assign supplier as a dialog over Seed demand and refreshes the rows in place after saving', async () => {
    listMock
      .mockResolvedValueOnce(listResponse([seedDemandRow({})]))
      .mockResolvedValueOnce(listResponse([seedDemandRow({
        supplier: 'Reinsaat', selected_supplier_id: 10,
        supplier_options: [{ supplier_id: 10, offer_id: 27, supplier_name: 'Reinsaat' }],
      })]));
    cropGetMock.mockResolvedValue({ data: { id: 4, name: 'Kohlrabi', supplier_data: [] } });
    renderSeedDemandPage();

    const assign = await screen.findByRole('link', { name: 'seedDemand.assignSupplierAction' });
    // The Cultures deep link stays available for a new tab.
    expect(assign).toHaveAttribute('href', '/app/crops?cropId=4&offer=new');
    expect(assign).toHaveAttribute('aria-haspopup', 'dialog');
    fireEvent.click(assign);

    const editor = await screen.findByRole('dialog', { name: 'offer-editor' });
    expect(editor).toHaveTextContent('Kohlrabi:new');
    expect(cropGetMock).toHaveBeenCalledWith(4);
    expect(screen.getByTestId('location')).toHaveTextContent(/^\/app\/seed-demand$/);

    fireEvent.click(within(editor).getByRole('button', { name: 'editor-save' }));
    expect(screen.queryByRole('dialog', { name: 'offer-editor' })).not.toBeInTheDocument();
    expect(await screen.findByTestId('seed-demand-supplier-4')).toHaveTextContent('Reinsaat');
    expect(listMock).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId('location')).toHaveTextContent(/^\/app\/seed-demand$/);
  });

  it('opens the exact offer from Add package size and closes on cancel without reloading', async () => {
    listMock.mockResolvedValue(listResponse([seedDemandRow({
      supplier: 'Reinsaat', selected_supplier_id: 10,
      supplier_options: [{ supplier_id: 10, offer_id: 27, supplier_name: 'Reinsaat' }],
    })]));
    cropGetMock.mockResolvedValue({ data: { id: 4, name: 'Kohlrabi', supplier_data: [{ id: 27, supplier_id: 10, packaging_sizes: [] }] } });
    renderSeedDemandPage();

    const addPackage = await screen.findByRole('link', { name: /seedDemand.addPackageSize/ });
    expect(addPackage).toHaveAttribute('href', '/app/crops?cropId=4&offer=27');
    fireEvent.click(addPackage);
    const editor = await screen.findByRole('dialog', { name: 'offer-editor' });
    expect(editor).toHaveTextContent('Kohlrabi:27');

    fireEvent.click(within(editor).getByRole('button', { name: 'editor-cancel' }));
    expect(screen.queryByRole('dialog', { name: 'offer-editor' })).not.toBeInTheDocument();
    expect(listMock).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('link', { name: /seedDemand.addPackageSize/ })).toBeInTheDocument();
  });

  it('leaves modified clicks to the browser instead of opening the dialog', async () => {
    listMock.mockResolvedValue(listResponse([seedDemandRow({})]));
    renderSeedDemandPage();

    fireEvent.click(await screen.findByRole('link', { name: 'seedDemand.assignSupplierAction' }), { ctrlKey: true });
    expect(cropGetMock).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog', { name: 'offer-editor' })).not.toBeInTheDocument();
  });

  it('reports an offer removed in the meantime and reloads the rows', async () => {
    listMock.mockResolvedValue(listResponse([seedDemandRow({
      supplier: 'Reinsaat', selected_supplier_id: 10,
      supplier_options: [{ supplier_id: 10, offer_id: 27, supplier_name: 'Reinsaat' }],
    })]));
    cropGetMock.mockResolvedValue({ data: { id: 4, name: 'Kohlrabi', supplier_data: [] } });
    renderSeedDemandPage();

    fireEvent.click(await screen.findByRole('link', { name: /seedDemand.addPackageSize/ }));
    expect(await screen.findByText('seedDemand.offerUnavailable')).toBeInTheDocument();
    expect(screen.queryByRole('dialog', { name: 'offer-editor' })).not.toBeInTheDocument();
    await waitFor(() => expect(listMock).toHaveBeenCalledTimes(2));
  });
});

describe('SeedDemandPage search, filters and sorting', () => {
  const NORTH = { supplier_id: 10, offer_id: 20, supplier_name: 'Nord' };
  const SOUTH = { supplier_id: 11, offer_id: 21, supplier_name: 'Süd' };
  const suggestion = {
    selection: [{ size_value: 5, size_unit: 'g', count: 1 }], total_amount: 5, overage: 1, pack_count: 1,
  };
  const bean = (selected: number) => seedDemandRow({
    crop_id: 1, crop_name: 'Bohne', supplier_options: [NORTH, SOUTH], selected_supplier_id: selected,
    required_amount_value: selected === 10 ? 4 : 9, package_suggestion: suggestion,
  });
  const dill = (selected: number) => seedDemandRow({
    crop_id: 2, crop_name: 'Dill', supplier_options: [NORTH, SOUTH], selected_supplier_id: selected,
    required_amount_value: selected === 10 ? 6 : 8, package_suggestion: suggestion,
  });
  const tomato = seedDemandRow({ crop_id: 3, crop_name: 'Tomate' });
  const rowNames = () => screen.getAllByRole('row').slice(1).map((item) => within(item).getByRole('link', {
    name: /^(Bohne|Dill|Tomate)$/,
  }).textContent);
  const table = () => screen.getByRole('table');
  const tableRow = (name: string) => screen.getByRole('link', { name }).closest('tr') as HTMLElement;
  const supplierSelect = (name: string) => within(tableRow(name)).getByRole('combobox', { name: 'seedDemand.columns.supplier' });

  const chooseSupplier = (crop: string, supplier: string) => {
    fireEvent.mouseDown(supplierSelect(crop));
    fireEvent.click(screen.getByRole('option', { name: supplier }));
  };
  const search = (value: string) => fireEvent.change(
    screen.getByRole('searchbox', { name: 'seedDemand.search.ariaLabel' }), { target: { value } },
  );
  const filterSupplier = async (name: string) => {
    fireEvent.click(screen.getByRole('button', { name: /^plantingPlans:search.filterButton/ }));
    fireEvent.click(within(screen.getByRole('dialog', { name: 'plantingPlans:search.panelTitle' }))
      .getByRole('button', { name }));
    fireEvent.keyDown(screen.getByRole('dialog', { name: 'plantingPlans:search.panelTitle' }), { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  };

  beforeEach(() => {
    vi.clearAllMocks();
    window.localStorage.clear();
    window.sessionStorage.clear();
    projectRequirementState.shouldShowProjectRequiredState = false;
    projectRequirementState.missingProjectReason = null;
    cropListMock.mockResolvedValue({ data: { results: [
      { id: 1, name: 'Bohne' }, { id: 2, name: 'Dill' },
      { id: 3, name: 'Tomate', crop_species_search_names: ['Paradeiser'] },
    ] } });
    planListMock.mockResolvedValue({ data: { results: [{ id: 1 }] } });
    locationListMock.mockResolvedValue({ data: { results: [{ id: 1, name: 'Hof' }] } });
    fieldListMock.mockResolvedValue({ data: { results: [{ id: 1, name: 'Feld 1', location: 1 }] } });
    bedListMock.mockResolvedValue({ data: { results: [{ id: 1, name: 'Beet 1' }] } });
    saveSelectionMock.mockResolvedValue({ data: {} });
    listMock.mockResolvedValue(listResponse([bean(10), dill(11), tomato]));
  });

  const renderLoaded = async () => {
    renderSeedDemandPage();
    await screen.findByRole('link', { name: 'Bohne' });
  };

  it('searches by species name and offers to reset when nothing matches', async () => {
    await renderLoaded();
    search('paradeis');
    await waitFor(() => expect(screen.queryByRole('link', { name: 'Bohne' })).not.toBeInTheDocument());
    expect(within(tableRow('Tomate')).getByText('plantingPlans:search.synonymHint')).toBeInTheDocument();

    search('zzz');
    const empty = await screen.findByTestId('seed-demand-search-empty');
    expect(screen.queryByText('seedDemand.emptyStates.noResultsTitle')).not.toBeInTheDocument();
    fireEvent.click(within(empty).getByRole('button', { name: 'plantingPlans:search.empty.clearSearch' }));
    expect(rowNames()).toEqual(['Bohne', 'Dill', 'Tomate']);
  });

  it('filters by supplier and completeness, with removable chips', async () => {
    await renderLoaded();
    await filterSupplier('seedDemand.search.withoutSupplier');
    expect(rowNames()).toEqual(['Tomate']);
    await filterSupplier('Nord');
    expect(rowNames()).toEqual(['Bohne', 'Tomate']);
    fireEvent.click(screen.getByRole('button', { name: 'plantingPlans:search.removeChip' }));
    expect(rowNames()).toEqual(['Bohne', 'Dill', 'Tomate']);

    fireEvent.click(screen.getByRole('button', { name: /^plantingPlans:search.filterButton/ }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'seedDemand.search.incompleteOnly' }));
    expect(screen.getByRole('table', { hidden: true })).not.toHaveTextContent('Bohne');
    expect(screen.getByRole('table', { hidden: true })).toHaveTextContent('Tomate');
  });

  it('sorts by the crop and supplier headers and marks the sorted column', async () => {
    await renderLoaded();
    const header = (name: string) => within(table()).getByRole('columnheader', { name });
    expect(header('seedDemand.columns.crop')).toHaveAttribute('aria-sort', 'ascending');

    fireEvent.click(within(header('seedDemand.columns.crop')).getByRole('button'));
    expect(header('seedDemand.columns.crop')).toHaveAttribute('aria-sort', 'descending');
    expect(rowNames()).toEqual(['Tomate', 'Dill', 'Bohne']);

    fireEvent.click(within(header('seedDemand.columns.supplier')).getByRole('button'));
    expect(header('seedDemand.columns.supplier')).toHaveAttribute('aria-sort', 'ascending');
    expect(header('seedDemand.columns.crop')).not.toHaveAttribute('aria-sort');
    expect(rowNames()).toEqual(['Bohne', 'Dill', 'Tomate']);
    fireEvent.click(within(header('seedDemand.columns.supplier')).getByRole('button'));
    expect(rowNames()).toEqual(['Dill', 'Bohne', 'Tomate']);
  });

  it('keeps a changed row in place, saving only that row, until the sorting changes', async () => {
    await renderLoaded();
    await filterSupplier('Nord');
    let save!: () => void;
    saveSelectionMock.mockReturnValueOnce(new Promise<void>((resolve) => { save = resolve; }));
    listMock.mockResolvedValue(listResponse([bean(11), dill(11), tomato]));

    chooseSupplier('Bohne', 'Süd');
    expect(supplierSelect('Bohne')).toHaveTextContent('Süd');
    expect(within(tableRow('Bohne')).getByRole('progressbar')).toBeInTheDocument();
    fireEvent.mouseDown(supplierSelect('Bohne'));
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
    expect(table()).toBeInTheDocument();

    await act(async () => save());
    expect(await within(tableRow('Bohne')).findByText('9,00 common:units.grams')).toBeInTheDocument();
    expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
    expect(saveSelectionMock).toHaveBeenCalledTimes(1);

    fireEvent.click(within(within(table()).getByRole('columnheader', { name: 'seedDemand.columns.crop' })).getByRole('button'));
    expect(screen.queryByRole('link', { name: 'Bohne' })).not.toBeInTheDocument();
    expect(screen.getByTestId('seed-demand-search-empty')).toBeInTheDocument();
  });

  it('does not let an older response overwrite a newer one', async () => {
    await renderLoaded();
    const responses: Array<(value: unknown) => void> = [];
    listMock.mockImplementation(() => new Promise((resolve) => { responses.push(resolve); }));

    chooseSupplier('Bohne', 'Süd');
    await waitFor(() => expect(responses).toHaveLength(1));
    chooseSupplier('Dill', 'Nord');
    await waitFor(() => expect(responses).toHaveLength(2));
    await act(async () => responses[1](listResponse([bean(11), dill(10), tomato])));
    // The first request was answered before Dill was saved on the server.
    await act(async () => responses[0](listResponse([bean(11), dill(11), tomato])));

    expect(supplierSelect('Bohne')).toHaveTextContent('Süd');
    expect(supplierSelect('Dill')).toHaveTextContent('Nord');
    expect(within(tableRow('Dill')).getByText('6,00 common:units.grams')).toBeInTheDocument();
  });

  it('shows the previous supplier and keeps the table when saving fails', async () => {
    await renderLoaded();
    saveSelectionMock.mockRejectedValueOnce(new Error('offline'));
    chooseSupplier('Bohne', 'Süd');

    expect(await screen.findByText('seedDemand.saveError')).toBeInTheDocument();
    expect(supplierSelect('Bohne')).toHaveTextContent('Nord');
    expect(table()).toBeInTheDocument();
    expect(listMock).toHaveBeenCalledTimes(1);
  });

  it('keeps the row in place after saving in the supplier editor', async () => {
    await renderLoaded();
    await filterSupplier('seedDemand.search.withoutSupplier');
    cropGetMock.mockResolvedValue({ data: { id: 3, name: 'Tomate', supplier_data: [] } });
    listMock.mockResolvedValue(listResponse([
      bean(10), dill(11), { ...tomato, supplier_options: [NORTH], package_suggestion: suggestion },
    ]));
    fireEvent.click(screen.getByRole('link', { name: 'seedDemand.assignSupplierAction' }));
    fireEvent.click(within(await screen.findByRole('dialog', { name: 'offer-editor' }))
      .getByRole('button', { name: 'editor-save' }));

    expect(await screen.findByTestId('seed-demand-supplier-3')).toHaveTextContent('Nord');
    expect(screen.getByRole('link', { name: 'Tomate' })).toBeInTheDocument();
  });

  it('copies the shown rows and exports the current view or all records', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    projectRequirementState.activeProjectId = 1;
    window.localStorage.setItem('activeProjectId', '1');
    fetchAllMock.mockResolvedValue({ results: [tomato, bean(10), dill(11)] });
    await renderLoaded();
    fireEvent.click(within(within(table()).getByRole('columnheader', { name: 'seedDemand.columns.crop' })).getByRole('button'));
    await filterSupplier('Nord');
    await filterSupplier('Süd');

    fireEvent.contextMenu(tableRow('Bohne'));
    fireEvent.click(screen.getByRole('menuitem', { name: 'actions.copyTable' }));
    const firstColumn = (text: string) => text.split('\n').slice(1).map((line) => line.split('\t')[0]);
    await waitFor(() => expect(writeText).toHaveBeenCalled());
    expect(firstColumn(writeText.mock.calls[0][0])).toEqual(['Dill', 'Bohne']);

    const exported = async (scope: 'view' | 'all') => {
      downloadMock.mockClear();
      fireEvent.click(screen.getByRole('button', { name: 'tableExport.action' }));
      fireEvent.click(screen.getByRole('radio', { name: `tableExport.${scope}` }));
      fireEvent.click(screen.getByRole('button', { name: 'export.submit' }));
      await waitFor(() => expect(downloadMock).toHaveBeenCalledTimes(1));
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
      return (downloadMock.mock.calls[0][0][0].rows as string[][]).slice(1).map((line) => line[0]);
    };
    expect(await exported('view')).toEqual(['Dill', 'Bohne']);
    expect(await exported('all')).toEqual(['Bohne', 'Dill', 'Tomate']);
  });
});
