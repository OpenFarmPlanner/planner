import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Outlet, Route, Routes } from 'react-router';
import type { ReactElement } from 'react';
import type { AxiosError } from 'axios';
import Crops from '../pages/Crops';
import { CommandProvider } from '../commands/CommandProvider';
import { FocusManagerProvider } from '../focus/FocusManager';
import { AuthContext, type AuthContextValue } from '../auth/authContextShared';
import { GLOBAL_SNACKBAR_EVENT, type GlobalSnackbarDetail } from '../utils/globalSnackbar';
import { mockPopupLayout } from '../test-utils/mockPopupLayout';

const {
  detailLoadingHistory,
  listMock,
  locationListMock,
  fieldListMock,
  bedListMock,
  cropSpeciesListMock,
  publishPreviewMock,
  publicCropListMock,
  publicCropGetMock,
  publicCropImportPreviewMock,
  publicCropImportToProjectMock,
  publishPublicMock,
  publicSyncPreviewMock,
  publicSyncMock,
  deletePreviewMock,
  deleteMock,
  undeleteMock,
  refreshUserMock,
  authUser,
} = vi.hoisted(() => ({
  detailLoadingHistory: [] as boolean[],
  listMock: vi.fn(),
  locationListMock: vi.fn(),
  fieldListMock: vi.fn(),
  bedListMock: vi.fn(),
  cropSpeciesListMock: vi.fn(),
  publishPreviewMock: vi.fn(),
  publicCropListMock: vi.fn(),
  publicCropGetMock: vi.fn(),
  publicCropImportPreviewMock: vi.fn(),
  publicCropImportToProjectMock: vi.fn(),
  publishPublicMock: vi.fn(),
  publicSyncPreviewMock: vi.fn(),
  publicSyncMock: vi.fn(),
  deletePreviewMock: vi.fn(),
  deleteMock: vi.fn(),
  undeleteMock: vi.fn(),
  refreshUserMock: vi.fn(),
  authUser: {
    id: 1,
    email: 'tester@example.com',
    display_name: 'Tester',
    is_staff: false,
    is_superuser: false,
    public_library_terms_accepted: false,
  },
}));

vi.mock('../api/api', async () => {
  const actual = await vi.importActual<typeof import('../api/api')>('../api/api');
  return {
    ...actual,
    cropAPI: {
      ...actual.cropAPI,
      list: listMock,
      listAll: async () => (await listMock()).data,
      publishPreview: publishPreviewMock,
      publishPublic: publishPublicMock,
      publicSyncPreview: publicSyncPreviewMock,
      publicSync: publicSyncMock,
      deletePreview: deletePreviewMock,
      delete: deleteMock,
      undelete: undeleteMock,
    },
    locationAPI: {
      ...actual.locationAPI,
      list: locationListMock,
      listAll: async () => (await locationListMock()).data,
    },
    fieldAPI: {
      ...actual.fieldAPI,
      list: fieldListMock,
      listAll: async () => (await fieldListMock()).data,
    },
    bedAPI: {
      ...actual.bedAPI,
      list: bedListMock,
      listAll: async () => (await bedListMock()).data,
    },
    cropSpeciesAPI: {
      ...actual.cropSpeciesAPI,
      list: cropSpeciesListMock,
      propose: vi.fn(),
    },
    publicCropAPI: {
      ...actual.publicCropAPI,
      list: publicCropListMock,
      listAll: async (params?: unknown) => (await publicCropListMock(params)).data,
      get: publicCropGetMock,
      importPreview: publicCropImportPreviewMock,
      importToProject: publicCropImportToProjectMock,
    },
  };
});

interface CropDetailMockCrop {
  id?: number;
  name: string;
  variety?: string;
  cultivation_type?: string;
  owned_public_crop_id?: number | null;
  owned_public_crop_role?: 'contributor' | 'moderator' | null;
}

vi.mock('../crops/CropDetail', () => ({
  CropDetail: ({
    crops,
    onCropSelect,
    onCreateCrop,
    onCreatePlan,
    onPublishCrop,
    onEditCrop,
    onDeleteCrop,
    canCreatePlan,
    createPlanDisabledTooltip,
    selectedCropId,
    isLoading,
  }: {
    crops: Array<CropDetailMockCrop>;
    onCropSelect: (crop: { id?: number; name: string } | null) => void;
    onCreateCrop?: () => void;
    onCreatePlan?: () => void;
    onPublishCrop?: () => void;
    onEditCrop?: (crop: { id?: number; name: string }) => void;
    onDeleteCrop?: (crop: { id?: number; name: string; variety?: string; cultivation_type?: string }) => void;
    canCreatePlan?: boolean;
    createPlanDisabledTooltip?: string;
    selectedCropId?: number;
    isLoading?: boolean;
  }): ReactElement => {
    detailLoadingHistory.push(Boolean(isLoading));

    return (
      <div data-testid="crop-detail-mock">
        <span data-testid="selected-crop-id">{selectedCropId ?? 'none'}</span>
        {crops.map((crop) => (
          <span key={crop.id} data-testid={`crop-row-${crop.id}`}>{crop.name}</span>
        ))}
        <button type="button" onClick={() => onCreateCrop?.()}>Kultur hinzufügen</button>
        <button type="button" onClick={() => onPublishCrop?.()}>Veröffentlichen</button>
        <button type="button" onClick={() => onCreatePlan?.()} disabled={!canCreatePlan}>Anbauplan erstellen</button>
        {createPlanDisabledTooltip ? <span data-testid="create-plan-disabled-tooltip">{createPlanDisabledTooltip}</span> : null}
        <button type="button" onClick={() => onEditCrop?.(crops[0])}>Kultur bearbeiten</button>
        <button type="button" onClick={() => onDeleteCrop?.(crops[0])}>Kultur löschen</button>
        <button type="button" onClick={() => onCropSelect(crops[0] ?? null)}>select-crop</button>
      </div>
    );
  },
}));

vi.mock('../auth/useAuth', () => ({
  useAuth: () => ({
    user: authUser,
    refreshUser: refreshUserMock,
  }),
}));

vi.mock('../hooks/useProjectRequirement', () => ({
  useProjectRequirement: () => ({
    shouldShowProjectRequiredState: false,
    missingProjectReason: null,
  }),
}));

function renderCrops(initialPath = '/crops'): ReturnType<typeof render> {
  return render(
    <MemoryRouter initialEntries={[initialPath]}>
      <Routes>
        <Route
          path="/crops"
          element={(
            <FocusManagerProvider><CommandProvider><Crops /></CommandProvider></FocusManagerProvider>
          )}
        />
      </Routes>
    </MemoryRouter>
  );
}

function renderCropsWithoutSeason(
  requestSeasonCreationThenOpen: (destination: string) => void = vi.fn(),
): ReturnType<typeof render> {
  const outletContext = {
    activeSeason: null, activeSeasonLoaded: true,
    requestSeasonCreation: vi.fn(), requestSeasonCreationThenOpen,
  };
  return render(
    <MemoryRouter initialEntries={['/crops?cropId=1']}>
      <Routes>
        <Route element={<Outlet context={outletContext} />}>
          <Route
            path="/crops"
            element={(
              <FocusManagerProvider><CommandProvider><Crops /></CommandProvider></FocusManagerProvider>
            )}
          />
        </Route>
      </Routes>
    </MemoryRouter>
  );
}

const selectSpeciesOption = async (_dialog: HTMLElement, name: string): Promise<void> => {
  const input = await within(_dialog).findByRole('combobox', { name: /Offizielle Kulturart/ });
  if (input.getAttribute('aria-expanded') !== 'true') fireEvent.mouseDown(input);
  fireEvent.click(await screen.findByRole('option', { name }));
  await waitFor(() => expect(within(_dialog).getByRole('button', { name: 'Jetzt veröffentlichen' })).toBeEnabled());
};

const waitForDeleteDialogToClose = async (): Promise<void> => {
  await waitFor(() => {
    expect(screen.queryByRole('dialog', { name: 'Projektkultur löschen?' })).not.toBeInTheDocument();
  });
};

describe('Crops action area', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockPopupLayout();
    window.localStorage.setItem('activeProjectId', '42');
    detailLoadingHistory.length = 0;
    authUser.public_library_terms_accepted = false;
    authUser.is_staff = false;
    authUser.is_superuser = false;
    refreshUserMock.mockResolvedValue(authUser);

    listMock.mockResolvedValue({
      data: {
        count: 1,
        next: null,
        previous: null,
        results: [
          { id: 1, name: 'Tomate', variety: 'Roma', crop_species: 1, cultivation_type: 'pre_cultivation', growth_duration_days: 1, harvest_duration_days: 1 },
        ],
      },
    });
    deleteMock.mockResolvedValue(undefined);
    undeleteMock.mockResolvedValue({ data: { id: 1, name: 'Tomate', variety: 'Roma' } });

    publicCropListMock.mockResolvedValue({
      data: {
        count: 0,
        next: null,
        previous: null,
        results: [],
      },
    });
    publicCropGetMock.mockResolvedValue({
      data: {
        id: 77,
        name: 'Tomate',
        variety: 'Roma',
        status: 'published',
        version: 1,
        crop_species: 1,
        crop_species_name: 'Tomate',
        original_language_code: 'de',
        growth_duration_days: 1,
        harvest_duration_days: 1,
      },
    });
    publicCropImportPreviewMock.mockResolvedValue({ data: { candidates: [] } });
    publicCropImportToProjectMock.mockResolvedValue({
      data: {
        operation: 'created',
        crop: { id: 42, name: 'Salat', variety: 'Maikönig', growth_duration_days: 45, harvest_duration_days: 10 },
      },
    });
    locationListMock.mockResolvedValue({ data: { results: [{ id: 1, name: 'Hof' }] } });
    fieldListMock.mockResolvedValue({ data: { results: [{ id: 1, name: 'Parzelle A', location: 1 }] } });
    bedListMock.mockResolvedValue({ data: { results: [{ id: 1, name: 'Beet A', field: 1 }] } });
    cropSpeciesListMock.mockResolvedValue({
      data: {
        count: 1,
        next: null,
        previous: null,
        results: [{ id: 1, name: 'Tomate', status: 'published' }],
      },
    });
    publishPreviewMock.mockResolvedValue({
      data: {
        crop_species: { id: 1, name: 'Tomate' },
        original_language_code: 'de',
        available_language_codes: ['de'],
        missing_required_fields: [],
        duplicates: [],
        can_publish: true,
      },
    });
    publishPublicMock.mockResolvedValue({
      data: {
        operation: 'created',
        public_crop: { id: 99, name: 'Tomate', version: 1, status: 'published' },
        duplicates: [],
      },
    });
    deletePreviewMock.mockResolvedValue({
      data: {
        crop_ids: [1],
        varieties: [{ id: 1, name: 'Roma' }],
        variety_count: 1,
        planning_data_count: 0,
        deletes_general_crop: false,
        group_without_general: true,
      },
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('offers a retry instead of the empty crop list when the first load fails', async () => {
    const snackbarListener = vi.fn();
    window.addEventListener(GLOBAL_SNACKBAR_EVENT, snackbarListener);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    listMock.mockRejectedValueOnce(new Error('Gateway time-out'));

    renderCrops();

    const retry = await screen.findByRole('button', { name: /retryAction|Erneut versuchen|Try again/ });
    expect(snackbarListener).not.toHaveBeenCalled();

    fireEvent.click(retry);

    await waitFor(() => expect(screen.queryByRole('button', { name: /retryAction|Erneut versuchen|Try again/ })).not.toBeInTheDocument());
    window.removeEventListener(GLOBAL_SNACKBAR_EVENT, snackbarListener);
  });

  it('does not render a public library shortcut in the crops action area', async () => {
    renderCrops('/crops?cropId=1');

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Kultur hinzufügen' })).toBeInTheDocument();
    });

    expect(screen.queryByRole('button', { name: 'Kulturbibliothek' })).not.toBeInTheDocument();
  });

  it('keeps public crop API idle when no public-library button is rendered', async () => {
    renderCrops();

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Kultur hinzufügen' })).toBeInTheDocument();
    });

    expect(screen.queryByRole('button', { name: 'Kulturbibliothek' })).not.toBeInTheDocument();
    expect(publicCropListMock).not.toHaveBeenCalled();
  });

  it('shows duplicate publish warning when backend returns conflict', async () => {
    const duplicateError = {
      isAxiosError: true,
      response: {
        status: 409,
        data: {
          code: 'duplicate_public_crop',
          detail: 'A similar public crop already exists.',
          duplicates: [{ id: 4, name: 'Tomate', variety: 'Roma', version: 1 }],
        },
      },
    } as AxiosError;
    publishPublicMock.mockRejectedValue(duplicateError);

    renderCrops();

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Veröffentlichen' })).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Veröffentlichen' }));

    const dialog = await screen.findByRole('dialog');
    await within(dialog).findByText('Sorte „Roma“ veröffentlichen');
    await selectSpeciesOption(dialog, 'Tomate');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Jetzt veröffentlichen' }));
    fireEvent.click(await within(dialog).findByRole('checkbox', { name: /CC BY-SA 4\.0/ }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Jetzt veröffentlichen' }));

    await waitFor(() => {
      expect(publishPublicMock).toHaveBeenCalledWith(1, { accepted_public_library_terms: true, crop_species_id: 1, original_language_code: 'de' });
      expect(screen.getByText('Diese Kultur ist bereits öffentlich vorhanden: Tomate (Roma)')).toBeInTheDocument();
    });
    expect(refreshUserMock).not.toHaveBeenCalled();
  });

  it('shows a lightweight publishing dialog and delays license details until publishing', async () => {
    renderCrops();

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Veröffentlichen' })).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Veröffentlichen' }));

    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Sorte „Roma“ veröffentlichen')).toBeInTheDocument();
    expect(await within(dialog).findByRole('combobox', { name: /Offizielle Kulturart/ })).toBeInTheDocument();
    expect(within(dialog).queryByLabelText('Originalsprache')).not.toBeInTheDocument();
    expect(within(dialog).queryByText(/Originalsprache: /)).not.toBeInTheDocument();
    expect(within(dialog).queryByRole('button', { name: 'Ändern' })).not.toBeInTheDocument();
    expect(within(dialog).queryByText('Zusammenfassung')).not.toBeInTheDocument();
    expect(within(dialog).queryByText('Pflichtfelder')).not.toBeInTheDocument();
    expect(within(dialog).queryByText('Dublettenprüfung')).not.toBeInTheDocument();
    expect(within(dialog).queryByRole('checkbox', { name: /CC BY-SA 4\.0/ })).not.toBeInTheDocument();
    await waitFor(() => expect(within(dialog).getByRole('button', { name: 'Jetzt veröffentlichen' })).toBeEnabled());
    expect(within(dialog).getByRole('combobox')).toHaveAttribute('aria-expanded', 'false');

    fireEvent.click(within(dialog).getByRole('button', { name: 'Jetzt veröffentlichen' }));
    const consentCheckbox = await within(dialog).findByRole('checkbox', { name: /CC BY-SA 4\.0/ });
    expect(consentCheckbox).toBeInTheDocument();
    const publishButton = within(dialog).getByRole('button', { name: 'Jetzt veröffentlichen' });
    expect(publishButton).toBeEnabled();

    fireEvent.click(publishButton);
    expect(publishPublicMock).not.toHaveBeenCalled();
    expect(within(dialog).getByText('Stimme den Beitragsbedingungen zu.')).toBeVisible();
    expect(consentCheckbox).toHaveAttribute('aria-invalid', 'true');
    await waitFor(() => expect(consentCheckbox).toHaveFocus());

    fireEvent.click(consentCheckbox);
    expect(within(dialog).queryByText('Stimme den Beitragsbedingungen zu.')).not.toBeInTheDocument();
    await waitFor(() => expect(publishButton).toBeEnabled());
    expect(publishPublicMock).not.toHaveBeenCalled();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Abbrechen' }));

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
    expect(publishPublicMock).not.toHaveBeenCalled();
  });

  it('explains in the guest demo that publishing is unavailable instead of opening the wizard', async () => {
    const snackbars: GlobalSnackbarDetail[] = [];
    const listener = (event: Event) => snackbars.push((event as CustomEvent<GlobalSnackbarDetail>).detail);
    window.addEventListener(GLOBAL_SNACKBAR_EVENT, listener);
    const guestAuth = { user: { ...authUser, is_guest_demo: true } } as unknown as AuthContextValue;
    render(
      <AuthContext.Provider value={guestAuth}>
        <MemoryRouter initialEntries={['/crops']}>
          <Routes>
            <Route
              path="/crops"
              element={<FocusManagerProvider><CommandProvider><Crops /></CommandProvider></FocusManagerProvider>}
            />
          </Routes>
        </MemoryRouter>
      </AuthContext.Provider>,
    );

    fireEvent.click(await screen.findByRole('button', { name: 'Veröffentlichen' }));
    window.removeEventListener(GLOBAL_SNACKBAR_EVENT, listener);

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(snackbars).toEqual([{
      message: expect.stringContaining('In der Demo kannst du keine Kulturen in der öffentlichen Kulturbibliothek veröffentlichen'),
      severity: 'info',
    }]);
  });

  it('still runs the publishing wizard after the current public-library terms were already accepted', async () => {
    authUser.public_library_terms_accepted = true;
    renderCrops();

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Veröffentlichen' })).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Veröffentlichen' }));

    const dialog = await screen.findByRole('dialog');
    await selectSpeciesOption(dialog, 'Tomate');
    await waitFor(() => expect(within(dialog).getByRole('button', { name: 'Jetzt veröffentlichen' })).toBeEnabled());
    expect(within(dialog).queryByRole('checkbox', { name: /CC BY-SA 4\.0/ })).not.toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Jetzt veröffentlichen' }));

    await waitFor(() => {
      expect(publishPublicMock).toHaveBeenCalledWith(1, { accepted_public_library_terms: false, crop_species_id: 1, original_language_code: 'de' });
      expect(listMock).toHaveBeenCalledTimes(2);
    });
  });

  it('keeps the crop list rendered across the refetch that follows publishing', async () => {
    authUser.public_library_terms_accepted = true;
    // The refetch triggered by publishing is held open, so the render pass
    // while it is in flight is observable: putting the page back into its
    // loading state there unmounts the crop list and resets its scroll
    // position.
    let resolveRefetch = (): void => {};

    renderCrops();

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Veröffentlichen' })).toBeInTheDocument();
    });

    // Captured after the initial load, so the held-open refetch resolves with
    // the same rows the list is already showing instead of an empty payload.
    const refetchResponse = await listMock.mock.results[0]?.value;
    expect(refetchResponse).toBeDefined();

    listMock.mockImplementationOnce(() => new Promise((resolve) => {
      resolveRefetch = () => resolve(refetchResponse);
    }));
    detailLoadingHistory.length = 0;

    fireEvent.click(screen.getByRole('button', { name: 'Veröffentlichen' }));

    const dialog = await screen.findByRole('dialog');
    await selectSpeciesOption(dialog, 'Tomate');
    await waitFor(() => expect(within(dialog).getByRole('button', { name: 'Jetzt veröffentlichen' })).toBeEnabled());
    fireEvent.click(within(dialog).getByRole('button', { name: 'Jetzt veröffentlichen' }));

    await waitFor(() => {
      expect(listMock).toHaveBeenCalledTimes(2);
    });

    expect(detailLoadingHistory).not.toContain(true);
    expect(screen.getByTestId('crop-detail-mock')).toBeInTheDocument();
    expect(screen.getByTestId('crop-row-1')).toBeInTheDocument();

    await act(async () => {
      resolveRefetch();
    });

    expect(detailLoadingHistory).not.toContain(true);
    expect(screen.getByTestId('crop-row-1')).toBeInTheDocument();
  });

  it('preselects an exact species so a new entry can be published without picking it again', async () => {
    authUser.public_library_terms_accepted = true;
    listMock.mockResolvedValue({
      data: {
        count: 1,
        next: null,
        previous: null,
        results: [
          { id: 32, name: 'Gurke', variety: 'Arola', cultivation_type: 'pre_cultivation', growth_duration_days: 60, harvest_duration_days: 30 },
        ],
      },
    });
    cropSpeciesListMock.mockResolvedValue({
      data: {
        count: 2,
        next: null,
        previous: null,
        results: [
          { id: 1, name: 'Tomate', status: 'published' },
          { id: 12, name: 'Gurke', status: 'published' },
        ],
      },
    });

    renderCrops('/crops?cropId=32');

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Veröffentlichen' })).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Veröffentlichen' }));

    const dialog = await screen.findByRole('dialog');
    await waitFor(() => {
      expect(within(dialog).getByRole('combobox', { name: /Offizielle Kulturart/ })).toHaveValue('Gurke');
    });
    await waitFor(() => expect(within(dialog).getByRole('button', { name: 'Jetzt veröffentlichen' })).toBeEnabled());
    expect(within(dialog).getByRole('combobox')).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Jetzt veröffentlichen' }));

    await waitFor(() => {
      expect(publishPublicMock).toHaveBeenCalledWith(32, {
        accepted_public_library_terms: false,
        crop_species_id: 12,
        original_language_code: 'de',
      });
    });
  });

  it('does not attempt to render public-library entries without a trigger', async () => {
    publicCropListMock.mockResolvedValue({
      data: {
        count: 2,
        next: null,
        previous: null,
        results: [
          { id: 11, name: 'Salat', variety: 'Bijella', status: 'published', version: 1, published_at: '2026-03-10T12:00:00Z' },
          { id: 12, name: ' salat ', variety: ' BIJELLA ', status: 'published', version: 1, published_at: '2026-03-11T12:00:00Z' },
        ],
      },
    });

    renderCrops();

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Kultur hinzufügen' })).toBeInTheDocument();
    });

    expect(screen.queryByText('Salat (Bijella)')).not.toBeInTheDocument();
    expect(publicCropListMock).not.toHaveBeenCalled();
  });

  it('keeps the import dialog open and selects the imported crop after a successful library import', async () => {
    const initialCrop = { id: 1, name: 'Tomate', variety: 'Roma', crop_species: 1, cultivation_type: 'pre_cultivation', growth_duration_days: 1, harvest_duration_days: 1 };
    const importedCrop = { id: 42, name: 'Salat', variety: 'Maikönig', growth_duration_days: 45, harvest_duration_days: 10 };
    listMock
      .mockResolvedValueOnce({
        data: {
          count: 1,
          next: null,
          previous: null,
          results: [initialCrop],
        },
      })
      .mockResolvedValueOnce({
        data: {
          count: 2,
          next: null,
          previous: null,
          results: [initialCrop, importedCrop],
        },
      });
    publicCropListMock.mockResolvedValue({
      data: {
        count: 1,
        next: null,
        previous: null,
        results: [
          { id: 77, name: 'Salat', variety: 'Maikönig', status: 'published', version: 1, growth_duration_days: 45, harvest_duration_days: 10 },
        ],
      },
    });
    publicCropImportToProjectMock.mockResolvedValue({
      data: {
        operation: 'created',
        crop: importedCrop,
      },
    });

    renderCrops('/crops?library=true');

    const dialog = await screen.findByRole('dialog', { name: 'Aus Kulturbibliothek importieren' });
    expect(within(dialog).getByRole('button', { name: 'Abbrechen' })).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('option', { name: 'Salat' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Importieren und verknüpfen' }));

    await waitFor(() => expect(publicCropImportToProjectMock).toHaveBeenCalledWith(77, undefined, { linkToLibrary: true, baseVersion: 1, expectedProjectId: 42 }));
    expect(await within(dialog).findByRole('button', { name: 'Schließen' })).toBeInTheDocument();
    expect(within(dialog).queryByRole('button', { name: 'Abbrechen' })).not.toBeInTheDocument();
    expect(screen.queryByRole('dialog', { name: 'Werte aus der Kulturbibliothek übernehmen' })).not.toBeInTheDocument();
    // Deliberately stays open so several crops can be imported from the
    // library in one sitting instead of reopening it each time - see
    // usePublicCropLibrary.ts's handleImportPublicCrop.
    await waitFor(() => {
      expect(screen.getByRole('dialog', { name: 'Aus Kulturbibliothek importieren' })).toBeInTheDocument();
    });
    expect(screen.getByTestId('selected-crop-id')).toHaveTextContent('42');
    expect(screen.getByTestId('crop-row-42')).toHaveTextContent('Salat');
    expect(await screen.findByText('„Salat (Maikönig)“ wurde in dieses Projekt importiert.')).toBeInTheDocument();
  });

  it('keeps the import dialog open and shows the existing error when a library import fails', async () => {
    publicCropListMock.mockResolvedValue({
      data: {
        count: 1,
        next: null,
        previous: null,
        results: [
          { id: 77, name: 'Salat', variety: 'Maikönig', status: 'published', version: 1, growth_duration_days: 45, harvest_duration_days: 10 },
        ],
      },
    });
    publicCropImportToProjectMock.mockRejectedValue(new Error('network'));

    renderCrops('/crops?library=true');

    const dialog = await screen.findByRole('dialog', { name: 'Aus Kulturbibliothek importieren' });
    fireEvent.click(within(dialog).getByRole('option', { name: 'Salat' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Importieren und verknüpfen' }));

    await waitFor(() => expect(publicCropImportToProjectMock).toHaveBeenCalledWith(77, undefined, { linkToLibrary: true, baseVersion: 1, expectedProjectId: 42 }));
    expect(screen.queryByRole('dialog', { name: 'Werte aus der Kulturbibliothek übernehmen' })).not.toBeInTheDocument();
    expect(await within(dialog).findByText('Die öffentliche Kultur konnte nicht importiert werden.')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Abbrechen' })).toBeInTheDocument();
    expect(await screen.findByRole('dialog', { name: 'Aus Kulturbibliothek importieren' })).toBeInTheDocument();
  });

  // The dynamic label per library-link state is covered by cropLibraryAction.test.ts;
  // this suite drives the flow through a mocked CropDetail with a plain button.

  it('syncs an owned entry field by field instead of re-running the publishing mapping', async () => {
    authUser.public_library_terms_accepted = true;
    listMock.mockResolvedValue({
      data: {
        count: 1,
        next: null,
        previous: null,
        results: [
          {
            id: 1,
            name: 'Tomate',
            variety: 'Roma',
            crop_species: 1,
            growth_duration_days: 2,
            harvest_duration_days: 1,
            owned_public_crop_id: 77,
          },
        ],
      },
    });
    publicCropGetMock.mockResolvedValue({
      data: {
        id: 77,
        name: 'Tomate',
        variety: 'Roma',
        status: 'published',
        version: 1,
        crop_species: 12,
        crop_species_name: 'Tomate',
        original_language_code: 'en',
        growth_duration_days: 1,
        harvest_duration_days: 1,
      },
    });

    publicSyncPreviewMock.mockResolvedValue({
      data: {
        public_crop_id: 77,
        public_version: 1,
        requires_moderation: false,
        changes: [{ field: 'growth_duration_days', local_value: 2, public_value: 1, pushable: true }],
      },
    });
    publicSyncMock.mockResolvedValue({ data: { operation: 'synced', crop: {}, change_proposal: null } });

    renderCrops('/crops?cropId=1');

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Veröffentlichen' })).toBeInTheDocument();
    });
    fireEvent.click(screen.getByRole('button', { name: 'Veröffentlichen' }));

    const dialog = await screen.findByRole('dialog');
    expect(await within(dialog).findByRole('heading', { name: 'Zur Bibliothek beitragen' })).toBeInTheDocument();
    expect(within(dialog).queryByRole('combobox', { name: /Offizielle Kulturart/ })).not.toBeInTheDocument();
    expect(within(dialog).queryByLabelText('Originalsprache')).not.toBeInTheDocument();
    expect(publicCropListMock).not.toHaveBeenCalled();

    fireEvent.click(await within(dialog).findByRole('button', { name: 'Alle teilen' }));
    const submit = within(dialog).getByRole('button', { name: 'Beitragen' });
    await waitFor(() => expect(submit).toBeEnabled());
    fireEvent.click(submit);

    await waitFor(() => {
      expect(publicSyncMock).toHaveBeenCalledWith(1, {
        public_crop_id: 77,
        base_version: 1,
        pull_fields: [],
        push_fields: ['growth_duration_days'],
      });
    });
    expect(publishPublicMock).not.toHaveBeenCalled();
  });

  it('does not expose the remove from library action for owned public crops', async () => {
    listMock.mockResolvedValue({
      data: {
        count: 1,
        next: null,
        previous: null,
        results: [
          {
            id: 1,
            name: 'Tomate',
            growth_duration_days: 1,
            harvest_duration_days: 1,
            owned_public_crop_id: 77,
            owned_public_crop_role: 'contributor',
          },
        ],
      },
    });

    renderCrops('/crops?cropId=1');

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Veröffentlichen' })).toBeInTheDocument();
    });
    expect(screen.queryByRole('button', { name: 'Aus Bibliothek entfernen' })).not.toBeInTheDocument();
  });

  it('does not expose hard delete from the standard crop action area', async () => {
    authUser.is_superuser = true;
    listMock.mockResolvedValue({
      data: {
        count: 1,
        next: null,
        previous: null,
        results: [
          { id: 1, name: 'Tomate', growth_duration_days: 1, harvest_duration_days: 1, owned_public_crop_id: 77 },
        ],
      },
    });

    renderCrops('/crops?cropId=1');

    await waitFor(() => expect(screen.getByRole('button', { name: 'Veröffentlichen' })).toBeInTheDocument());
    expect(screen.queryByRole('button', { name: 'Aus Bibliothek entfernen' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Endgültig löschen' })).not.toBeInTheDocument();
  });

  it('renders a compact crop delete confirmation dialog', async () => {
    listMock.mockResolvedValue({
      data: {
        count: 1,
        next: null,
        previous: null,
        results: [
          { id: 1, name: 'Tomate', variety: '', crop_species: 1, cultivation_type: 'pre_cultivation', growth_duration_days: 1, harvest_duration_days: 1 },
        ],
      },
    });
    deletePreviewMock.mockResolvedValue({
      data: {
        crop_ids: [1],
        varieties: [],
        variety_count: 0,
        planning_data_count: 0,
        deletes_general_crop: true,
        group_without_general: false,
      },
    });
    renderCrops('/crops?cropId=1');

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Kultur löschen' })).toBeInTheDocument();
    });
    fireEvent.click(screen.getByRole('button', { name: 'Kultur löschen' }));

    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent('Projektkultur löschen?');
    expect(dialog).toHaveTextContent('Möchtest du die Projektkultur „Tomate“ wirklich löschen?');
    expect(dialog).not.toHaveTextContent('Roma');
    expect(dialog).not.toHaveTextContent('Pflanzung');
    expect(dialog).not.toHaveTextContent('8 Sekunden');
    expect(deleteMock).not.toHaveBeenCalled();
  });

  it('removes a confirmed variety deletion after server delete and shows undo feedback', async () => {
    renderCrops('/crops?cropId=1');

    await waitFor(() => expect(screen.getByTestId('crop-row-1')).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: 'Kultur löschen' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Löschen' }));

    await waitFor(() => expect(deleteMock).toHaveBeenCalledWith(1, { expectedCropIds: [1] }));
    expect(screen.queryByTestId('crop-row-1')).not.toBeInTheDocument();
    expect(screen.getByText('Sorte gelöscht')).toBeInTheDocument();
    await waitForDeleteDialogToClose();
    expect(screen.getByRole('button', { name: 'Rückgängig: Sorte gelöscht' })).toBeInTheDocument();
  });

  it('shows crop-specific undo feedback for deleting a general crop', async () => {
    listMock.mockResolvedValue({
      data: {
        count: 1,
        next: null,
        previous: null,
        results: [
          { id: 1, name: 'Tomate', variety: '', crop_species: 1, cultivation_type: 'pre_cultivation', growth_duration_days: 1, harvest_duration_days: 1 },
        ],
      },
    });
    renderCrops('/crops?cropId=1');

    await waitFor(() => expect(screen.getByTestId('crop-row-1')).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: 'Kultur löschen' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Löschen' }));

    await waitFor(() => expect(deleteMock).toHaveBeenCalledWith(1, { expectedCropIds: [1] }));
    expect(screen.getByText('Kultur gelöscht')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Rückgängig: Kultur gelöscht' })).toBeInTheDocument();
  });

  it.each([
    [1, '1 Anbauplan ist betroffen.'],
    [2, '2 Anbaupläne sind betroffen.'],
  ])('warns about %i affected planting plan(s) and removes sibling varieties when deleting a general crop', async (planCount, warning) => {
    listMock.mockResolvedValue({
      data: {
        count: 3,
        next: null,
        previous: null,
        results: [
          { id: 1, name: 'Karotte', variety: '', crop_species: 7, cultivation_type: 'pre_cultivation', growth_duration_days: 1, harvest_duration_days: 1 },
          { id: 2, name: 'Karotte', variety: 'Nantaise 2', crop_species: 7, cultivation_type: 'pre_cultivation', growth_duration_days: 1, harvest_duration_days: 1 },
          { id: 3, name: 'Karotte', variety: 'Milan', crop_species: 7, cultivation_type: 'pre_cultivation', growth_duration_days: 1, harvest_duration_days: 1 },
        ],
      },
    });
    deletePreviewMock.mockResolvedValue({
      data: {
        crop_ids: [1, 2, 3],
        varieties: [{ id: 2, name: 'Nantaise 2' }, { id: 3, name: 'Milan' }],
        variety_count: 2,
        planning_data_count: planCount,
        deletes_general_crop: true,
        group_without_general: false,
      },
    });
    renderCrops('/crops?cropId=1');

    await waitFor(() => expect(screen.getByTestId('crop-row-1')).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: 'Kultur löschen' }));

    const dialog = await screen.findByRole('dialog');
    await waitFor(() => {
      expect(dialog).toHaveTextContent('„Karotte“ wird mit 2 Sorten gelöscht: Nantaise 2, Milan.');
      expect(dialog).toHaveTextContent(warning);
    });

    fireEvent.click(screen.getByRole('button', { name: 'Löschen' }));

    await waitFor(() => expect(deleteMock).toHaveBeenCalledWith(1, { expectedCropIds: [1, 2, 3] }));
    expect(screen.queryByTestId('crop-row-1')).not.toBeInTheDocument();
    expect(screen.queryByTestId('crop-row-2')).not.toBeInTheDocument();
    expect(screen.queryByTestId('crop-row-3')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Rückgängig: Kultur gelöscht' }));

    await waitFor(() => expect(undeleteMock).toHaveBeenCalledWith(1));
    expect(screen.getByTestId('crop-row-1')).toBeInTheDocument();
    expect(screen.getByTestId('crop-row-2')).toBeInTheDocument();
    expect(screen.getByTestId('crop-row-3')).toBeInTheDocument();
  });

  it('labels a variety-only group delete as deleting varieties', async () => {
    listMock.mockResolvedValue({
      data: {
        count: 2,
        next: null,
        previous: null,
        results: [
          { id: 1, name: 'Karotte', variety: 'Nantaise 2', cultivation_type: 'pre_cultivation', growth_duration_days: 1, harvest_duration_days: 1 },
          { id: 2, name: 'Karotte', variety: 'Milan', cultivation_type: 'pre_cultivation', growth_duration_days: 1, harvest_duration_days: 1 },
        ],
      },
    });
    deletePreviewMock.mockResolvedValue({
      data: {
        crop_ids: [1, 2],
        varieties: [{ id: 1, name: 'Nantaise 2' }, { id: 2, name: 'Milan' }],
        variety_count: 2,
        planning_data_count: 0,
        deletes_general_crop: false,
        group_without_general: true,
      },
    });
    renderCrops('/crops?cropId=1');

    await waitFor(() => expect(screen.getByTestId('crop-row-1')).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: 'Kultur löschen' }));

    const dialog = await screen.findByRole('dialog');
    await waitFor(() => expect(dialog).toHaveTextContent('2 Sorten werden gelöscht: Nantaise 2, Milan.'));
    fireEvent.click(screen.getByRole('button', { name: 'Löschen' }));

    await waitFor(() => expect(deleteMock).toHaveBeenCalledWith(1, { expectedCropIds: [1, 2] }));
    expect(screen.queryByTestId('crop-row-1')).not.toBeInTheDocument();
    expect(screen.queryByTestId('crop-row-2')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Rückgängig: Sorten gelöscht' })).toBeInTheDocument();
  });

  describe('legacy group with two general crops of one species (#3013)', () => {
    const legacyGroup = [
      { id: 2, name: 'Porree', variety: '', crop_species: 7, crop_display_name: 'Lauch', cultivation_type: 'pre_cultivation', growth_duration_days: 1, harvest_duration_days: 1 },
      { id: 1, name: 'Lauch', variety: '', crop_species: 7, crop_display_name: 'Lauch', cultivation_type: 'pre_cultivation', growth_duration_days: 1, harvest_duration_days: 1 },
      { id: 3, name: 'Lauch', variety: 'Avano', crop_species: 7, crop_display_name: 'Lauch', cultivation_type: 'pre_cultivation', growth_duration_days: 1, harvest_duration_days: 1 },
    ];

    beforeEach(() => {
      listMock.mockResolvedValue({
        data: { count: 3, next: null, previous: null, results: legacyGroup },
      });
    });

    it('deletes only the surplus general crop, names it by its stored name and undoes it', async () => {
      deletePreviewMock.mockResolvedValue({
        data: {
          crop_ids: [2],
          varieties: [],
          variety_count: 0,
          kept_variety_count: 1,
          inheritance_source: null,
          inherited_values_change: false,
          planning_data_count: 0,
          deletes_general_crop: true,
          group_without_general: false,
          ambiguous_general_group: true,
        },
      });
      renderCrops('/crops?cropId=2');

      await waitFor(() => expect(screen.getByTestId('crop-row-2')).toBeInTheDocument());
      fireEvent.click(screen.getByRole('button', { name: 'Kultur löschen' }));

      const dialog = await screen.findByRole('dialog');
      await waitFor(() => expect(deletePreviewMock).toHaveBeenCalledWith(2));
      expect(dialog).toHaveTextContent('Nur „Porree“ wird gelöscht. 1 Sorte dieser Kultur bleibt erhalten.');
      expect(dialog).not.toHaveTextContent('erbt danach');
      const confirm = within(dialog).getByRole('button', { name: 'Löschen' });
      expect(confirm).toBeEnabled();
      fireEvent.click(confirm);

      await waitFor(() => expect(deleteMock).toHaveBeenCalledWith(2, { expectedCropIds: [2] }));
      expect(screen.queryByTestId('crop-row-2')).not.toBeInTheDocument();
      expect(screen.getByTestId('crop-row-1')).toBeInTheDocument();
      expect(screen.getByTestId('crop-row-3')).toBeInTheDocument();
      await waitForDeleteDialogToClose();
      fireEvent.click(screen.getByRole('button', { name: 'Rückgängig: Kultur gelöscht' }));

      await waitFor(() => expect(undeleteMock).toHaveBeenCalledWith(2));
      expect(screen.getByTestId('crop-row-2')).toBeInTheDocument();
    });

    it('announces changed inherited values when the inheritance source is deleted', async () => {
      const [porree, lauch, avano] = legacyGroup;
      listMock.mockResolvedValue({
        data: { count: 3, next: null, previous: null, results: [lauch, porree, avano] },
      });
      deletePreviewMock.mockResolvedValue({
        data: {
          crop_ids: [1],
          varieties: [],
          variety_count: 0,
          kept_variety_count: 1,
          inheritance_source: { id: 2, name: 'Porree' },
          inherited_values_change: true,
          planning_data_count: 0,
          deletes_general_crop: true,
          group_without_general: false,
          ambiguous_general_group: true,
        },
      });
      renderCrops('/crops?cropId=1');

      await waitFor(() => expect(screen.getByTestId('crop-row-1')).toBeInTheDocument());
      fireEvent.click(screen.getByRole('button', { name: 'Kultur löschen' }));

      const dialog = await screen.findByRole('dialog');
      await waitFor(() => expect(dialog).toHaveTextContent(
        'Die Sorte erbt danach von „Porree“. Dabei ändern sich ihre geerbten Werte.',
      ));
      expect(dialog).toHaveTextContent('Nur „Lauch“ wird gelöscht. 1 Sorte dieser Kultur bleibt erhalten.');
      expect(within(dialog).getByRole('button', { name: 'Löschen' })).toBeEnabled();
    });
  });

  it('restores a server-deleted crop when undo is clicked', async () => {
    renderCrops('/crops?cropId=1');

    await waitFor(() => expect(screen.getByTestId('crop-row-1')).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: 'Kultur löschen' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Löschen' }));
    await waitFor(() => expect(deleteMock).toHaveBeenCalledWith(1, { expectedCropIds: [1] }));
    await waitForDeleteDialogToClose();
    fireEvent.click(screen.getByRole('button', { name: 'Rückgängig: Sorte gelöscht' }));

    await waitFor(() => expect(undeleteMock).toHaveBeenCalledWith(1));
    expect(screen.getByTestId('crop-row-1')).toBeInTheDocument();
    expect(screen.getByTestId('selected-crop-id')).toHaveTextContent('1');
  });

  it('keeps a confirmed crop deletion on the server while the undo snackbar is visible', async () => {
    renderCrops('/crops?cropId=1');

    await waitFor(() => expect(screen.getByTestId('crop-row-1')).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: 'Kultur löschen' }));
    fireEvent.click(screen.getByRole('button', { name: 'Löschen' }));

    await waitFor(() => expect(deleteMock).toHaveBeenCalledWith(1, { expectedCropIds: [1] }));
    expect(deleteMock).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: 'Rückgängig: Sorte gelöscht' })).toBeInTheDocument();
  });

  it('keeps selection stable after confirmed delete and restores previous selection on undo', async () => {
    listMock.mockResolvedValue({
      data: {
        count: 2,
        next: null,
        previous: null,
        results: [
          { id: 1, name: 'Tomate', variety: 'Roma', cultivation_type: 'pre_cultivation', growth_duration_days: 1, harvest_duration_days: 1 },
          { id: 2, name: 'Salat', variety: 'Bijella', cultivation_type: 'direct_sowing', growth_duration_days: 1, harvest_duration_days: 1 },
        ],
      },
    });
    renderCrops('/crops?cropId=1');

    await waitFor(() => expect(screen.getByTestId('selected-crop-id')).toHaveTextContent('1'));
    fireEvent.click(screen.getByRole('button', { name: 'Kultur löschen' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Löschen' }));
    await waitFor(() => expect(deleteMock).toHaveBeenCalledWith(1, { expectedCropIds: [1] }));

    expect(screen.getByTestId('selected-crop-id')).toHaveTextContent('2');

    await waitForDeleteDialogToClose();
    fireEvent.click(screen.getByRole('button', { name: 'Rückgängig: Sorte gelöscht' }));

    await waitFor(() => expect(undeleteMock).toHaveBeenCalledWith(1));
    expect(screen.getByTestId('crop-row-1')).toBeInTheDocument();
    expect(screen.getByTestId('selected-crop-id')).toHaveTextContent('1');
  });

  it('cleans pending crop deletion timers on unmount', async () => {
    const { unmount } = renderCrops('/crops?cropId=1');

    await waitFor(() => expect(screen.getByTestId('crop-row-1')).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: 'Kultur löschen' }));
    vi.useFakeTimers();
    fireEvent.click(screen.getByRole('button', { name: 'Löschen' }));
    await vi.waitFor(() => expect(deleteMock).toHaveBeenCalledWith(1, { expectedCropIds: [1] }));
    unmount();
    vi.advanceTimersByTime(8000);

    expect(deleteMock).toHaveBeenCalledTimes(1);
  });

  it.each([false, true])('keeps the plan action disabled without a prerequisite callout (plots: %s)', async (hasPlots) => {
    if (!hasPlots) fieldListMock.mockResolvedValue({ data: { results: [] } });
    bedListMock.mockResolvedValue({ data: { results: [] } });
    renderCrops('/crops?cropId=1');

    const createPlanButton = await screen.findByRole('button', { name: 'Anbauplan erstellen' });
    await screen.findByTestId('crop-row-1');
    expect(createPlanButton).toBeDisabled();
    expect(screen.queryByText('Um einen Anbauplan zu erstellen, brauchst du mindestens eine Parzelle.')).not.toBeInTheDocument();
    expect(screen.queryByText('Um einen Anbauplan zu erstellen, brauchst du mindestens ein Beet.')).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Anbauflächen öffnen' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Parzelle hinzufügen' })).not.toBeInTheDocument();
  });

  it('enables create planting plan button when all prerequisites are present', async () => {
    renderCrops('/crops?cropId=1');
    const createPlanButton = await screen.findByRole('button', { name: 'Anbauplan erstellen' });
    await waitFor(() => expect(createPlanButton).toBeEnabled());
    expect(screen.queryByRole('link', { name: 'Parzelle hinzufügen' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Anbauflächen öffnen' })).not.toBeInTheDocument();
  });

  it('disables create planting plan without a season and shows no season empty state', async () => {
    renderCropsWithoutSeason();

    const createPlanButton = await screen.findByRole('button', { name: 'Anbauplan erstellen' });
    expect(createPlanButton).toBeDisabled();
    expect(screen.getByTestId('create-plan-disabled-tooltip')).toHaveTextContent('Lege zuerst eine Saison an.');
    expect(screen.queryByText('Noch keine Saison angelegt')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Saison anlegen' })).not.toBeInTheDocument();
  });

  it.each([
    [true, '/app/planting-plans?cropId=1'],
    [false, '/app/planting-plans'],
  ])('leads to the missing season from the plan action on touch devices (beds: %s)', async (hasBeds, destination) => {
    if (!hasBeds) bedListMock.mockResolvedValue({ data: { results: [] } });
    const originalMatchMedia = window.matchMedia;
    window.matchMedia = (query: string) => ({
      matches: query === '(pointer: coarse)', media: query, onchange: null,
      addEventListener: vi.fn(), removeEventListener: vi.fn(), dispatchEvent: () => false,
      addListener: vi.fn(), removeListener: vi.fn(),
    });
    try {
      const requestSeasonCreationThenOpen = vi.fn();
      renderCropsWithoutSeason(requestSeasonCreationThenOpen);
      await screen.findByTestId('crop-row-1');

      const createPlanButton = screen.getByRole('button', { name: 'Anbauplan erstellen' });
      await waitFor(() => expect(createPlanButton).toBeEnabled());
      fireEvent.click(createPlanButton);

      expect(requestSeasonCreationThenOpen).toHaveBeenCalledExactlyOnceWith(destination);
    } finally {
      window.matchMedia = originalMatchMedia;
    }
  });
});
