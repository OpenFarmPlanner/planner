import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, useLocation, useNavigate, type NavigateOptions, type To } from 'react-router';
import { PublicCropLibraryDialog } from '../crop-library/components/PublicCropLibraryDialog';
import { installOverlayHistoryPopstateGuard } from '../hooks/overlayHistoryPopstate';
import { usePublicCropLibrary } from '../pages/usePublicCropLibrary';
import type { Crop } from '../api/types';

const {
  publishPublicMock,
  linkPublicCropMock,
  publicSyncMock,
  unlinkPublicCropMock,
  refreshUserMock,
  importPreviewMock,
  importToProjectMock,
  listAllMock,
  navigateControl,
} = vi.hoisted(() => ({
  publishPublicMock: vi.fn(),
  linkPublicCropMock: vi.fn(),
  publicSyncMock: vi.fn(),
  unlinkPublicCropMock: vi.fn(),
  refreshUserMock: vi.fn(),
  importPreviewMock: vi.fn().mockResolvedValue({ data: { candidates: [] } }),
  importToProjectMock: vi.fn(),
  listAllMock: vi.fn().mockResolvedValue({ results: [] }),
  navigateControl: {
    deferReplace: false,
    pending: [] as Array<() => void>,
  },
}));

vi.mock('react-router', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-router')>();
  const React = await import('react');
  return {
    ...actual,
    useNavigate: () => {
      const navigate = actual.useNavigate();
      return React.useCallback((to: To | number, options?: NavigateOptions) => {
        if (typeof to === 'number') {
          return navigate(to);
        }
        if (navigateControl.deferReplace && options?.replace) {
          navigateControl.pending.push(() => {
            void navigate(to, options);
          });
          return undefined;
        }
        return navigate(to, options);
      }, [navigate]);
    },
  };
});

vi.mock('../api/api', async () => {
  const actual = await vi.importActual<typeof import('../api/api')>('../api/api');
  return {
    ...actual,
    cropAPI: {
      ...actual.cropAPI,
      publishPublic: publishPublicMock,
      linkPublicCrop: linkPublicCropMock,
      publicSync: publicSyncMock,
      unlinkPublicCrop: unlinkPublicCropMock,
    },
    publicCropAPI: {
      ...actual.publicCropAPI,
      importToProject: importToProjectMock,
      importPreview: importPreviewMock,
      listAll: listAllMock,
    },
  };
});

vi.mock('../auth/useAuth', () => ({
  useAuth: () => ({ refreshUser: refreshUserMock }),
}));

const SELECTED_CROP: Crop = { id: 1, name: 'Tomate', variety: '' };

const wrapper = ({ children }: { children: ReactNode }) => (
  <MemoryRouter>{children}</MemoryRouter>
);

const renderLibraryHook = (showSnackbar: ReturnType<typeof vi.fn>) => renderHook(
  () => usePublicCropLibrary({
    shouldShowProjectRequiredState: false,
    selectedCrop: SELECTED_CROP,
    onImportSuccess: vi.fn(),
    onClearForm: vi.fn(),
    showSnackbar,
  }),
  { wrapper },
);

beforeEach(() => {
  listAllMock.mockReset().mockResolvedValue({ results: [] });
  importPreviewMock.mockReset().mockResolvedValue({ data: { candidates: [] } });
  importToProjectMock.mockReset();
  navigateControl.deferReplace = false;
  navigateControl.pending.length = 0;
  window.localStorage.setItem('activeProjectId', '42');
});

afterEach(() => {
  navigateControl.deferReplace = false;
  navigateControl.pending.length = 0;
});

describe('usePublicCropLibrary co-publishing Sorten', () => {
  beforeEach(() => {
    publishPublicMock.mockReset();
    publishPublicMock.mockResolvedValue({ data: { operation: 'created' } });
    linkPublicCropMock.mockReset();
    linkPublicCropMock.mockResolvedValue({ data: {} });
    refreshUserMock.mockReset();
  });

  it('reports the Kultur and its Sorten in a single snackbar message', async () => {
    // The snackbar holds one message at a time, so a second call would replace
    // the Kultur's confirmation before the user has read it.
    const showSnackbar = vi.fn();
    const { result } = renderLibraryHook(showSnackbar);
    publishPublicMock.mockResolvedValueOnce({
      data: { operation: 'created', varieties: { published: 1, linked: 1, pending_moderation: 0 } },
    });
    const updatedAt = '2026-11-19T18:00:00Z';

    await result.current.handlePublishCurrentCrop(false, {
      cropSpeciesId: 1,
      originalLanguageCode: 'de',
      publishAsGeneral: true,
      varieties: [
        { cropId: 2, publicCropId: null, cropUpdatedAt: updatedAt },
        { cropId: 3, publicCropId: 40, baseVersion: 7, cropUpdatedAt: updatedAt },
      ],
    });

    await waitFor(() => expect(showSnackbar).toHaveBeenCalledTimes(1));
    const [message, severity] = showSnackbar.mock.calls[0];
    expect(message).toContain('„Tomate“ wurde in die Kulturbibliothek veröffentlicht.');
    expect(message).toContain('1 Sorte wurde mitveröffentlicht.');
    expect(message).toContain('1 Sorte wurde mit einem Bibliothekseintrag verknüpft.');
    expect(severity).toBe('success');
    expect(linkPublicCropMock).not.toHaveBeenCalled();
    expect(publishPublicMock).toHaveBeenCalledExactlyOnceWith(1, expect.objectContaining({
      varieties: [
        { crop_id: 2, public_crop_id: null, expected_updated_at: updatedAt },
        { crop_id: 3, public_crop_id: 40, base_version: 7, expected_updated_at: updatedAt },
      ],
    }));
  });

  it('keeps a rejected batch in the dialog with the failed variety', async () => {
    publishPublicMock.mockRejectedValueOnce({
      isAxiosError: true,
      response: { status: 409, data: { code: 'duplicate_public_crop', variety: 'Roma' } },
    });
    const showSnackbar = vi.fn();
    const onError = vi.fn();
    const { result } = renderLibraryHook(showSnackbar);

    const published = await result.current.handlePublishCurrentCrop(false, {
      cropSpeciesId: 1,
      originalLanguageCode: 'de',
      publishAsGeneral: true,
      varieties: [{ cropId: 2, publicCropId: null }],
      onError,
    });

    expect(published).toBe(false);
    expect(onError).toHaveBeenCalledWith(expect.stringContaining('Roma'), 'duplicate_public_crop');
    expect(showSnackbar).not.toHaveBeenCalled();
  });

  it('shows the plain Kultur message when no Sorte was selected', async () => {
    const showSnackbar = vi.fn();
    const { result } = renderLibraryHook(showSnackbar);

    await result.current.handlePublishCurrentCrop(false, {
      cropSpeciesId: 1,
      originalLanguageCode: 'de',
      publishAsGeneral: true,
    });

    await waitFor(() => expect(showSnackbar).toHaveBeenCalledTimes(1));
    expect(showSnackbar.mock.calls[0][0]).toBe('„Tomate“ wurde in die Kulturbibliothek veröffentlicht.');
  });
});

describe('usePublicCropLibrary field-by-field sync', () => {
  const LINK_DATA = {
    acceptedPublicLibraryTerms: false,
    cropSpeciesId: 1,
    originalLanguageCode: 'de',
    publicCropId: 77,
    baseVersion: 4,
    pullFields: ['growth_duration_pre_cultivation_days'],
    pushFields: ['notes'],
  };

  beforeEach(() => {
    linkPublicCropMock.mockReset();
    linkPublicCropMock.mockResolvedValue({ data: {} });
    publicSyncMock.mockReset();
    publicSyncMock.mockResolvedValue({ data: { operation: 'synced', crop: {}, change_proposal: null } });
    refreshUserMock.mockReset();
  });

  it('links and pulls atomically without pushing even when legacy callers send push fields', async () => {
    const showSnackbar = vi.fn();
    const { result } = renderLibraryHook(showSnackbar);
    await expect(result.current.handleLinkPublicCrop(LINK_DATA)).resolves.toBe(true);
    expect(linkPublicCropMock).toHaveBeenCalledWith(1, 77, ['growth_duration_pre_cultivation_days'], 4, undefined, undefined);
    expect(publicSyncMock).not.toHaveBeenCalled();
    expect(showSnackbar).toHaveBeenCalledWith('„Tomate“ wurde mit der Kulturbibliothek verknüpft.', 'success');
  });

  it('does not publish selected varieties as a side effect of linking', async () => {
    publishPublicMock.mockClear();
    const { result } = renderLibraryHook(vi.fn());
    await result.current.handleLinkPublicCrop({ ...LINK_DATA, varieties: [{ cropId: 2, publicCropId: null }] });
    expect(publicSyncMock).not.toHaveBeenCalled();
    expect(publishPublicMock).not.toHaveBeenCalled();
    expect(refreshUserMock).not.toHaveBeenCalled();
  });

  it('does not call the push when every field comes from the library', async () => {
    const { result } = renderLibraryHook(vi.fn());

    await result.current.handleLinkPublicCrop({ ...LINK_DATA, pullFields: ['growth_duration_pre_cultivation_days', 'notes'], pushFields: [] });

    expect(publicSyncMock).not.toHaveBeenCalled();
  });

  it('returns the localized name conflict without reporting a successful sync', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    publicSyncMock.mockRejectedValue({ isAxiosError: true, response: {
      status: 409, data: { code: 'crop_name_conflict', detail: 'General crop name conflict.' },
    } });
    const showSnackbar = vi.fn();
    const { result } = renderLibraryHook(showSnackbar);
    let outcome;
    await act(async () => { outcome = await result.current.handleSyncPublicCrop({
      acceptedPublicLibraryTerms: false, publicCropId: 77, baseVersion: 4,
      pullFields: ['name'], pushFields: [], pinFields: [],
    }); });
    expect(outcome).toEqual({
      success: false, code: 'crop_name_conflict',
      error: 'Diese Kultur existiert bereits in diesem Projekt. Füge stattdessen eine neue Sorte hinzu oder wähle einen anderen Namen.',
    });
    expect(showSnackbar).not.toHaveBeenCalled();
  });

  it('names the taken name and variety when the server refuses the sync', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    publicSyncMock.mockRejectedValue({ isAxiosError: true, response: {
      status: 409, data: { code: 'crop_variety_conflict', detail: 'Duplicate.' },
    } });
    const { result } = renderLibraryHook(vi.fn());
    let outcome;
    await act(async () => { outcome = await result.current.handleSyncPublicCrop({
      acceptedPublicLibraryTerms: false, publicCropId: 77, baseVersion: 4,
      pullFields: ['name'], pushFields: [], pinFields: [],
    }); });
    expect(outcome).toEqual({
      success: false, code: 'crop_variety_conflict',
      error: 'Eine Kultur mit diesem Namen und dieser Sorte existiert in diesem Projekt bereits.',
    });
  });

  it('reports a sync that became a proposal under review', async () => {
    publicSyncMock.mockResolvedValue({
      data: { operation: 'pending_moderation', crop: {}, change_proposal: { id: 1 } },
    });
    const showSnackbar = vi.fn();
    const { result } = renderLibraryHook(showSnackbar);

    await expect(result.current.handleSyncPublicCrop({
      acceptedPublicLibraryTerms: false,
      publicCropId: 77,
      baseVersion: 4,
      pullFields: [],
      pushFields: ['notes'],
    })).resolves.toEqual({ success: true });

    expect(showSnackbar).toHaveBeenCalledWith(
      '„Tomate“ wurde abgeglichen. Deine Änderungen an der Kulturbibliothek warten auf Freigabe.',
      'success',
    );
  });

  it('says which part of a mixed sync was published and which waits for review (#2419)', async () => {
    const group = (name: string, route: 'live' | 'review') => ({ group: name, fields: [name], route, reason: route === 'live' ? 'missing_value' : 'protected' });
    publicSyncMock.mockResolvedValue({
      data: {
        operation: 'pending_moderation', crop: {}, change_proposal: { id: 1 },
        contribution: {
          live_groups: [group('notes', 'live')], pending_groups: [group('germination_temperature_optimal', 'review')],
          whole_review_reason: null, whole_live_reason: null, live_contribution: 5,
        },
      },
    });
    const showSnackbar = vi.fn();
    const { result } = renderLibraryHook(showSnackbar);

    await expect(result.current.handleSyncPublicCrop({
      acceptedPublicLibraryTerms: false,
      publicCropId: 77,
      baseVersion: 4,
      pullFields: [],
      pushFields: ['notes', 'germination_temperature_optimal'],
    })).resolves.toEqual({ success: true });

    expect(showSnackbar).toHaveBeenCalledWith(
      '„Tomate“ wurde abgeglichen. Ein Teil deiner Werte ist direkt veröffentlicht, der Rest wartet auf Prüfung durch die Moderation.',
      'success',
    );
  });

  it('explains a refused contribution of an account whose contributions are blocked', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    publicSyncMock.mockRejectedValue({ isAxiosError: true, response: { status: 403, data: { code: 'library_contributions_disabled' } } });
    const { result } = renderLibraryHook(vi.fn());

    await expect(result.current.handleSyncPublicCrop({
      acceptedPublicLibraryTerms: false,
      publicCropId: 77,
      baseVersion: 4,
      pullFields: [],
      pushFields: ['notes'],
    })).resolves.toEqual(expect.objectContaining({
      success: false,
      error: expect.stringContaining('Beiträge zur Kulturbibliothek sind derzeit gesperrt'),
    }));
  });
});

describe('usePublicCropLibrary unlink', () => {
  it('removes the link and confirms with "Verknüpfung aufgehoben."', async () => {
    unlinkPublicCropMock.mockReset();
    unlinkPublicCropMock.mockResolvedValue({ data: { id: 1, source_public_crop: null } });
    const showSnackbar = vi.fn();
    const { result } = renderLibraryHook(showSnackbar);

    await expect(result.current.handleUnlinkPublicCrop(SELECTED_CROP)).resolves.toBe(true);

    expect(unlinkPublicCropMock).toHaveBeenCalledWith(1);
    expect(showSnackbar).toHaveBeenCalledWith('Verknüpfung aufgehoben.', 'success');
  });
});

describe('usePublicCropLibrary import', () => {
  it('keeps the dialog open after a successful import, so several crops can be imported in one sitting', async () => {
    // Regression test: a prior refactor accidentally reintroduced a
    // setPublicLibraryOpen(false) call here, silently closing the dialog on
    // every import despite the deliberate "stay open" behavior this hook
    // documents - see e2e/public-crop-library.spec.ts for the user-facing
    // symptom that surfaced it (a dialog button becoming unclickable mid
    // close-transition).
    importToProjectMock.mockReset();
    importToProjectMock.mockResolvedValue({
      data: { crop: { id: 1, name: 'Tomate', variety: '' }, operation: 'unchanged' },
    });
    const showSnackbar = vi.fn();
    const { result } = renderLibraryHook(showSnackbar);

    act(() => {
      result.current.setPublicLibraryOpen(true);
    });
    expect(result.current.publicLibraryOpen).toBe(true);

    await act(async () => {
      await result.current.handleImportPublicCrop({ id: 42, name: 'Tomate', variety: '', project_import_status: { crop_id: 1 } } as never);
    });

    expect(importToProjectMock).toHaveBeenCalledWith(42, undefined);
    expect(result.current.publicLibraryOpen).toBe(true);
  });

  it('remembers an import until the dialog is opened again (#3332)', async () => {
    importToProjectMock.mockReset();
    importToProjectMock.mockResolvedValueOnce({ data: { crop: SELECTED_CROP, operation: 'updated' } });
    importToProjectMock.mockRejectedValueOnce(new Error('network'));
    const { result } = renderLibraryHook(vi.fn());
    const entry = { id: 42, name: 'Tomate', variety: '', project_import_status: { crop_id: 1 } } as never;

    await act(async () => { await result.current.handleOpenPublicLibrary(); });
    expect(result.current.publicLibraryHasImported).toBe(false);
    await act(async () => { await result.current.handleImportPublicCrop(entry); });
    await act(async () => { await result.current.handleImportPublicCrop(entry); });
    expect(result.current.publicLibraryHasImported).toBe(true);
    await act(async () => { await result.current.handleOpenPublicLibrary(); });
    expect(result.current.publicLibraryHasImported).toBe(false);
  });

  it('counts a batch import only if it changed something (#3332)', () => {
    const { result } = renderLibraryHook(vi.fn());
    act(() => result.current.noteBatchImport({ groups: [{ parent_id: 1, error_code: 'crop_species_retired' }] } as never));
    expect(result.current.publicLibraryHasImported).toBe(false);
    act(() => result.current.noteBatchImport(
      { groups: [{ parent_id: 1, entries: [{ public_crop_id: 1, operation: 'created' }] }] } as never,
    ));
    expect(result.current.publicLibraryHasImported).toBe(true);
  });

  it('shows the multiple-linked message instead of the local-edit message on multiple_linked_crops', async () => {
    importToProjectMock.mockReset();
    importToProjectMock.mockRejectedValue({
      isAxiosError: true,
      response: { status: 409, data: { code: 'multiple_linked_crops', linked_crop_ids: [1, 2] } },
    });
    const { result } = renderLibraryHook(vi.fn());

    await act(async () => {
      await result.current.handleImportPublicCrop({
        id: 42, name: 'Tomate', variety: '', project_import_status: { crop_id: 1 },
      } as never);
    });

    expect(result.current.publicLibraryError).toContain('Mehrere Kulturen in diesem Projekt sind mit „Tomate“ verknüpft.');
  });
});

it('requests the library again for a search only when a lookup had narrowed it (#3456)', async () => {
  const { result } = renderLibraryHook(vi.fn());
  await act(async () => { await result.current.handleOpenPublicLibrary(); });
  act(() => { result.current.searchPublicLibrary(); });
  expect(listAllMock).toHaveBeenCalledExactlyOnceWith(undefined);

  await act(async () => { await result.current.handleViewPublicLibraryMatch({ id: 1, name: 'Karotte', variety: 'Nantaise' }); });
  expect(listAllMock).toHaveBeenLastCalledWith({ name: 'Karotte', variety: 'Nantaise' });
  await act(async () => { result.current.searchPublicLibrary(); });
  expect(listAllMock).toHaveBeenCalledTimes(3);
  expect(listAllMock).toHaveBeenLastCalledWith(undefined);
});

it('offers existing import targets without mutating the project before confirmation', async () => {
  importPreviewMock.mockResolvedValueOnce({ data: { candidates: [{ id: 9, name: 'Tomate', variety: '', species_match: true }] } });
  importToProjectMock.mockClear();
  const { result } = renderLibraryHook(vi.fn());
  await act(async () => {
    await result.current.handleImportPublicCrop({ id: 77, name: 'Tomate', variety: '' } as never);
  });
  expect(result.current.importLink?.candidates[0].id).toBe(9);
  expect(importToProjectMock).not.toHaveBeenCalled();
});


it('imports a new crop directly with a link and keeps the browser open', async () => {
  const entry = { id: 88, name: 'Carrot', variety: '', version: 4 };
  const crop = { id: 99, name: 'Carrot', source_public_crop: 88, source_public_version: 4,
    is_modified_from_source: false, public_update_available: false };
  importPreviewMock.mockResolvedValueOnce({ data: { candidates: [] } });
  importToProjectMock.mockClear();
  importToProjectMock.mockResolvedValueOnce({ data: { crop, operation: 'created' } });
  publishPublicMock.mockClear();
  publicSyncMock.mockClear();
  linkPublicCropMock.mockClear();
  listAllMock.mockResolvedValueOnce({ results: [entry] });
  const { result } = renderLibraryHook(vi.fn());
  await act(async () => { await result.current.refreshPublicCrops(); });
  listAllMock.mockResolvedValue({ results: [{ ...entry, project_import_status: {
    crop_id: 99, is_up_to_date: true, is_modified_from_source: false,
  } }] });
  act(() => { result.current.setPublicLibraryOpen(true); });
  await act(async () => { await result.current.handleImportPublicCrop(entry as never); });
  expect(importToProjectMock).toHaveBeenCalledExactlyOnceWith(88, undefined, {
    linkToLibrary: true, baseVersion: 4, expectedProjectId: 42,
  });
  expect(result.current.importLink).toBeNull();
  expect(result.current.publicLibraryOpen).toBe(true);
  expect(result.current.publicCrops[0].project_import_status?.is_up_to_date).toBe(true);
  expect(listAllMock).toHaveBeenCalledTimes(2);
  expect(listAllMock).toHaveBeenLastCalledWith(undefined);
  expect(publishPublicMock).not.toHaveBeenCalled();
  expect(publicSyncMock).not.toHaveBeenCalled();
  expect(linkPublicCropMock).not.toHaveBeenCalled();
});

it('ignores repeated import calls while the match preview is pending', async () => {
  let resolvePreview!: (value: { data: { candidates: [] } }) => void;
  importPreviewMock.mockImplementationOnce(() => new Promise(resolve => { resolvePreview = resolve; }));
  importToProjectMock.mockResolvedValue({ data: { operation: 'created', crop: {
    id: 99, name: 'Carrot', source_public_crop: 88, source_public_version: 4,
  } } });
  const { result } = renderLibraryHook(vi.fn());
  const entry = { id: 88, name: 'Carrot', version: 4 };
  let first!: Promise<void>;
  let repeated!: Promise<void>;
  act(() => {
    first = result.current.handleImportPublicCrop(entry as never);
    repeated = result.current.handleImportPublicCrop(entry as never);
  });
  expect(importPreviewMock).toHaveBeenCalledTimes(1);
  await act(async () => {
    resolvePreview({ data: { candidates: [] } });
    await Promise.all([first, repeated]);
  });
  expect(importToProjectMock).toHaveBeenCalledTimes(1);
  expect(result.current.publicLibraryImportingId).toBeNull();
});

it('does not import into a project selected while its match preview was pending', async () => {
  let resolvePreview!: (value: { data: { candidates: [] } }) => void;
  importPreviewMock.mockImplementationOnce(() => new Promise(resolve => { resolvePreview = resolve; }));
  const { result } = renderLibraryHook(vi.fn());
  let importing!: Promise<void>;
  act(() => { importing = result.current.handleImportPublicCrop({ id: 88, name: 'Carrot', version: 4 } as never); });
  window.localStorage.setItem('activeProjectId', '43');
  await act(async () => {
    resolvePreview({ data: { candidates: [] } });
    await importing;
  });
  expect(importToProjectMock).not.toHaveBeenCalled();
  expect(result.current.publicLibraryError).toContain('Projekt hat sich geändert');
  expect(result.current.importLink).toBeNull();
});

it('releases a failed direct import for retry and compares a newly matching crop', async () => {
  importToProjectMock.mockRejectedValueOnce({
    isAxiosError: true, response: { status: 409, data: { code: 'existing_crop_requires_link' } },
  });
  const { result } = renderLibraryHook(vi.fn());
  const entry = { id: 88, name: 'Carrot', version: 4 };
  await act(async () => { await result.current.handleImportPublicCrop(entry as never); });
  expect(result.current.publicLibraryError).toContain('passenden Kulturen');
  expect(result.current.publicLibraryImportingId).toBeNull();
  importPreviewMock.mockResolvedValueOnce({ data: { candidates: [
    { id: 99, name: 'Carrot', variety: '', species_match: true, source_public_crop: null },
  ] } });
  await act(async () => { await result.current.handleImportPublicCrop(entry as never); });
  expect(importToProjectMock).toHaveBeenCalledTimes(1);
  expect(result.current.importLink?.candidates[0].id).toBe(99);
  expect(result.current.publicLibraryError).toBeNull();
});

it('does not mark a failed direct request as linked', async () => {
  const entry = { id: 88, name: 'Carrot', version: 4 };
  listAllMock.mockResolvedValue({ results: [entry] });
  importToProjectMock.mockRejectedValueOnce(new Error('Network request failed'));
  const { result } = renderLibraryHook(vi.fn());
  await act(async () => { await result.current.refreshPublicCrops(); });
  await act(async () => { await result.current.handleImportPublicCrop(entry as never); });
  expect(result.current.publicCrops[0].project_import_status).toBeUndefined();
  expect(result.current.publicLibraryError).toBeTruthy();
  expect(result.current.publicLibraryImportingId).toBeNull();
});

it('keeps the browser open while a stale pre-link response cannot replace the linked row', async () => {
  const entry = { id: 77, name: 'Tomate', version: 4 };
  listAllMock.mockResolvedValue({ results: [entry] });
  const { result } = renderLibraryHook(vi.fn());
  await act(async () => { await result.current.refreshPublicCrops(); });
  act(() => {
    result.current.setPublicLibraryOpen(true);
    result.current.setImportLink({ publicCrop: entry as never, candidates: [] });
  });
  let resolveOld!: (response: { results: typeof entry[] }) => void;
  listAllMock.mockImplementationOnce(() => new Promise(resolve => { resolveOld = resolve; }));
  let oldRequest!: Promise<void>;
  act(() => { oldRequest = result.current.refreshPublicCrops(); });
  const linked = { ...entry, project_import_status: { crop_id: 9, is_up_to_date: true, is_modified_from_source: false } };
  listAllMock.mockResolvedValueOnce({ results: [linked] });
  await act(async () => { await result.current.handleImportLinkSuccess({
    id: 9, name: 'Tomate', source_public_crop: 77, source_public_version: 4,
    is_modified_from_source: false, public_update_available: false,
  }); });
  await act(async () => { resolveOld({ results: [entry] }); await oldRequest; });
  expect(result.current.publicLibraryOpen).toBe(true);
  expect(result.current.importLink).toBeNull();
  expect(result.current.publicCrops[0].project_import_status?.is_up_to_date).toBe(true);
  expect(listAllMock).toHaveBeenLastCalledWith(undefined);
});

it('preserves cropId written to window.location earlier in the same commit when stripping library=true (#2944)', async () => {
  const originalHref = window.location.href;
  window.history.replaceState({}, '', '/app/crops?library=true&cropId=42');
  try {
    const { result } = renderHook(
      () => ({
        library: usePublicCropLibrary({
          shouldShowProjectRequiredState: false,
          selectedCrop: SELECTED_CROP,
          onImportSuccess: vi.fn(),
          onClearForm: vi.fn(),
          showSnackbar: vi.fn(),
        }),
        location: useLocation(),
      }),
      {
        wrapper: ({ children }: { children: ReactNode }) => (
          <MemoryRouter initialEntries={['/app/crops?library=true']}>{children}</MemoryRouter>
        ),
      },
    );

    await waitFor(() => expect(result.current.library.publicLibraryOpen).toBe(true));
    await waitFor(() => expect(result.current.location.search).toBe('?cropId=42'));
  } finally {
    window.history.replaceState({}, '', originalHref);
  }
});

describe('usePublicCropLibrary ?library=true URL lifecycle (#3315)', () => {
  const originalMatchMedia = window.matchMedia;

  function createMatchMedia(width: number) {
    return vi.fn().mockImplementation((query: string) => {
      const minWidth = query.match(/min-width:\s*(\d+(?:\.\d+)?)px/);
      const maxWidth = query.match(/max-width:\s*(\d+(?:\.\d+)?)px/);
      const matchesMinWidth = !minWidth || width >= Number(minWidth[1]);
      const matchesMaxWidth = !maxWidth || width <= Number(maxWidth[1]);
      return {
        matches: matchesMinWidth && matchesMaxWidth,
        media: query,
        onchange: null,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        addListener: vi.fn(),
        removeListener: vi.fn(),
        dispatchEvent: vi.fn(),
      };
    });
  }

  function flushPendingReplaces(): void {
    const callbacks = navigateControl.pending.splice(0);
    callbacks.forEach((callback) => callback());
  }

  function settleHistory(): Promise<void> {
    return new Promise((resolve) => {
      setTimeout(resolve, 25);
    });
  }

  function renderDialogHost(initialEntry: string) {
    let latestLocation = { pathname: '', search: '' };
    let navigateFn!: ReturnType<typeof useNavigate>;

    function LibraryDialogHost() {
      const location = useLocation();
      const navigate = useNavigate();
      latestLocation = { pathname: location.pathname, search: location.search };
      navigateFn = navigate;
      const library = usePublicCropLibrary({
        shouldShowProjectRequiredState: false,
        selectedCrop: SELECTED_CROP,
        onImportSuccess: vi.fn(),
        onClearForm: vi.fn(),
        showSnackbar: vi.fn(),
      });

      return (
        <PublicCropLibraryDialog
          open={library.publicLibraryOpen}
          loading={library.publicLibraryLoading}
          error={library.publicLibraryError}
          crops={library.publicCrops}
          importingId={library.publicLibraryImportingId}
          initialSelectedId={library.publicLibraryInitialSelectedId}
          initialQuery={library.publicLibraryInitialQuery}
          onClose={() => library.setPublicLibraryOpen(false)}
          onSearch={library.searchPublicLibrary}
          onImport={(crop) => { void library.handleImportPublicCrop(crop); }}
        />
      );
    }

    const view = render(
      <MemoryRouter initialEntries={[initialEntry]}>
        <LibraryDialogHost />
      </MemoryRouter>,
    );

    return {
      ...view,
      getLocation: () => latestLocation,
      navigateTo: (to: string) => navigateFn(to),
    };
  }

  beforeEach(async () => {
    installOverlayHistoryPopstateGuard();
    await settleHistory();
  });

  afterEach(async () => {
    Object.defineProperty(window, 'matchMedia', { writable: true, value: originalMatchMedia });
    await settleHistory();
  });

  it('stays closed on Back when pressed before the ?library=true replacement commits', async () => {
    Object.defineProperty(window, 'matchMedia', { writable: true, value: createMatchMedia(390) });
    const originalHref = window.location.href;
    window.history.replaceState({ page: 'crops' }, '', '/app/crops');
    navigateControl.deferReplace = true;

    try {
      const host = renderDialogHost('/app/crops?library=true');
      await screen.findByRole('dialog', { name: 'Aus Kulturbibliothek importieren' });
      await waitFor(() => expect(window.history.state).toHaveProperty('openFarmPlannerPublicCropLibrary'));
      expect(host.getLocation().search).toBe('?library=true');
      expect(navigateControl.pending).toHaveLength(1);
      expect(listAllMock).toHaveBeenCalledTimes(1);

      act(() => {
        window.history.back();
      });

      await waitFor(() => {
        expect(screen.queryByRole('dialog', { name: 'Aus Kulturbibliothek importieren' })).not.toBeInTheDocument();
      });
      await settleHistory();
      expect(screen.queryByRole('dialog', { name: 'Aus Kulturbibliothek importieren' })).not.toBeInTheDocument();
      expect(listAllMock).toHaveBeenCalledTimes(1);
      expect(navigateControl.pending).toHaveLength(1);

      act(() => {
        flushPendingReplaces();
      });
      await waitFor(() => expect(host.getLocation().search).toBe(''));
      expect(screen.queryByRole('dialog', { name: 'Aus Kulturbibliothek importieren' })).not.toBeInTheDocument();
    } finally {
      window.history.replaceState({}, '', originalHref);
    }
  });

  it('stays closed on Abbrechen when clicked before the ?library=true replacement commits', async () => {
    Object.defineProperty(window, 'matchMedia', { writable: true, value: createMatchMedia(1024) });
    navigateControl.deferReplace = true;

    const host = renderDialogHost('/app/crops?library=true');
    await screen.findByRole('dialog', { name: 'Aus Kulturbibliothek importieren' });
    expect(host.getLocation().search).toBe('?library=true');

    fireEvent.click(screen.getByRole('button', { name: 'Abbrechen' }));

    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'Aus Kulturbibliothek importieren' })).not.toBeInTheDocument();
    });
    expect(listAllMock).toHaveBeenCalledTimes(1);

    act(() => {
      flushPendingReplaces();
    });
    await waitFor(() => expect(host.getLocation().search).toBe(''));
    expect(screen.queryByRole('dialog', { name: 'Aus Kulturbibliothek importieren' })).not.toBeInTheDocument();
  });

  it('stays closed on Escape when pressed before the ?library=true replacement commits', async () => {
    Object.defineProperty(window, 'matchMedia', { writable: true, value: createMatchMedia(1024) });
    navigateControl.deferReplace = true;

    const host = renderDialogHost('/app/crops?library=true');
    const dialog = await screen.findByRole('dialog', { name: 'Aus Kulturbibliothek importieren' });
    expect(host.getLocation().search).toBe('?library=true');

    fireEvent.keyDown(dialog, { key: 'Escape' });

    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'Aus Kulturbibliothek importieren' })).not.toBeInTheDocument();
    });
    expect(listAllMock).toHaveBeenCalledTimes(1);

    act(() => {
      flushPendingReplaces();
    });
    await waitFor(() => expect(host.getLocation().search).toBe(''));
    expect(screen.queryByRole('dialog', { name: 'Aus Kulturbibliothek importieren' })).not.toBeInTheDocument();
  });

  it('opens again when navigating to ?library=true a second time after closing', async () => {
    Object.defineProperty(window, 'matchMedia', { writable: true, value: createMatchMedia(1024) });
    navigateControl.deferReplace = true;

    const host = renderDialogHost('/app/crops?library=true');
    await screen.findByRole('dialog', { name: 'Aus Kulturbibliothek importieren' });
    fireEvent.click(screen.getByRole('button', { name: 'Abbrechen' }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'Aus Kulturbibliothek importieren' })).not.toBeInTheDocument();
    });

    act(() => {
      flushPendingReplaces();
    });
    await waitFor(() => expect(host.getLocation().search).toBe(''));

    act(() => {
      host.navigateTo('/app/crops?library=true');
    });

    await screen.findByRole('dialog', { name: 'Aus Kulturbibliothek importieren' });
    expect(listAllMock).toHaveBeenCalledTimes(2);
  });

  it('preserves other query parameters such as cropId when closing before replacement commits (#2944)', async () => {
    Object.defineProperty(window, 'matchMedia', { writable: true, value: createMatchMedia(1024) });
    navigateControl.deferReplace = true;

    const host = renderDialogHost('/app/crops?library=true&cropId=42');
    await screen.findByRole('dialog', { name: 'Aus Kulturbibliothek importieren' });

    fireEvent.click(screen.getByRole('button', { name: 'Abbrechen' }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'Aus Kulturbibliothek importieren' })).not.toBeInTheDocument();
    });

    act(() => {
      flushPendingReplaces();
    });
    await waitFor(() => expect(host.getLocation().search).toBe('?cropId=42'));
    expect(screen.queryByRole('dialog', { name: 'Aus Kulturbibliothek importieren' })).not.toBeInTheDocument();
  });
});

