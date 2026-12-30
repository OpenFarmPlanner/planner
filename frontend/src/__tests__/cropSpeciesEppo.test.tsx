import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router';
import { I18nextProvider } from 'react-i18next';
import i18n from '../i18n/config';
import { mockPopupLayout } from '../test-utils/mockPopupLayout';
import { CommandProvider } from '../commands/CommandProvider';
import { FocusManagerProvider } from '../focus/FocusManager';

import type { Crop, CropSpecies, PublicCrop } from '../api/types';
import { EppoCodeLink } from '../crop-library/components/EppoCodeLink';
import { CropSpeciesPicker } from '../crops/CropSpeciesPicker';
import { getCropSpeciesSearchMatch } from '../crops/cropSpeciesMatching';
import { publicCropMatchesSearchQuery, normalizePublicCropSearchQuery } from '../crops/publicCropSearchMatch';
import { buildAllCropsExport, buildSingleCropExport } from '../crops/exportUtils';
import { parseCropImportJson } from '../crops/importUtils';
import { buildCropExchangeSheets, buildEditableCropWorkbook, buildSheetData } from '../crops/spreadsheetExport';
import { parseSpreadsheetFile } from '../crops/spreadsheetImport';
import { writeTabularFile } from '../export/tabularFile';
import { deriveEppoSourceUrl, isInvalidEppoCodeInput } from '../crops/eppoCode';

const moderationMocks = vi.hoisted(() => ({
  cropSpeciesList: vi.fn(),
  cropSpeciesApprove: vi.fn(),
  cropSpeciesReject: vi.fn(),
  cropSpeciesGet: vi.fn(),
  cropSpeciesUpdate: vi.fn(),
  publicCropList: vi.fn(),
  publicCropListAll: vi.fn(),
  publicCropGet: vi.fn(),
  publicCropVersions: vi.fn(),
  publicCropDiscussionTopics: vi.fn(),
  publicCropPendingChangeProposals: vi.fn(),
  moderatorRequestList: vi.fn(),
}));

vi.mock('../api/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/api')>();
  return {
    ...actual,
    cropSpeciesAPI: {
      ...actual.cropSpeciesAPI,
      list: moderationMocks.cropSpeciesList,
      listAll: async (params?: unknown) => (await moderationMocks.cropSpeciesList(params)).data,
      approve: moderationMocks.cropSpeciesApprove,
      reject: moderationMocks.cropSpeciesReject,
      get: moderationMocks.cropSpeciesGet,
      update: moderationMocks.cropSpeciesUpdate,
    },
    publicCropAPI: {
      ...actual.publicCropAPI,
      list: moderationMocks.publicCropList,
      listAll: moderationMocks.publicCropListAll,
      get: moderationMocks.publicCropGet,
      versions: moderationMocks.publicCropVersions,
      discussionTopics: moderationMocks.publicCropDiscussionTopics,
      pendingChangeProposals: moderationMocks.publicCropPendingChangeProposals,
      allPendingChangeProposals: async (params?: unknown) => (await moderationMocks.publicCropPendingChangeProposals(params)).data,
    },
    publicLibraryModeratorRequestAPI: {
      ...actual.publicLibraryModeratorRequestAPI,
      list: moderationMocks.moderatorRequestList,
    },
    publicLibraryModeratorAPI: {
      ...actual.publicLibraryModeratorAPI,
      overview: async () => ({ data: { moderators: [], invitations: [] } }),
    },
  };
});

vi.mock('../crop-library/plant-health/api', () => ({
  plantHealthAPI: { list: vi.fn().mockResolvedValue({ data: { results: [] } }) },
}));

vi.mock('../auth/useAuth', () => ({
  useAuth: () => ({
    user: { id: 1, username: 'mod', is_public_library_moderator: true, is_staff: false, is_superuser: false },
    loading: false,
  }),
}));

vi.mock('../crop-library/plant-health/PlantHealthCataloguePanel', () => ({
  PlantHealthCataloguePanel: () => null,
}));

vi.mock('../crop-library/components/ChangeProposalQueue', () => ({
  default: () => null,
}));

import PublicLibraryModerationPage from '../crop-library/pages/PublicLibraryModerationPage';
import PublicCropLibraryPage from '../crop-library/pages/PublicCropLibraryPage';

const withProviders = (node: React.ReactElement, entry = '/') => (
  <MemoryRouter initialEntries={[entry]}>
    <I18nextProvider i18n={i18n}>{node}</I18nextProvider>
  </MemoryRouter>
);

describe('Crop species EPPO codes (#2467)', () => {
  beforeEach(async () => {
    mockPopupLayout();
    await i18n.changeLanguage('de');
    vi.clearAllMocks();
    moderationMocks.publicCropList.mockResolvedValue({ results: [] });
    moderationMocks.publicCropListAll.mockResolvedValue({ results: [] });
    moderationMocks.publicCropVersions.mockResolvedValue({ data: [] });
    moderationMocks.publicCropDiscussionTopics.mockResolvedValue({ data: [] });
    moderationMocks.publicCropPendingChangeProposals.mockResolvedValue({ data: { results: [] } });
    moderationMocks.moderatorRequestList.mockResolvedValue({ data: { results: [] } });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('renders EppoCodeLink with canonical EPPO taxon URL and hides invalid or blank codes', () => {
    const { rerender } = render(withProviders(<EppoCodeLink code=" cumsa " />));
    const link = screen.getByRole('link', { name: /CUMSA/i });
    expect(link).toHaveTextContent('CUMSA');
    expect(link).toHaveAttribute('href', 'https://gd.eppo.int/taxon/CUMSA');
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');

    rerender(withProviders(<EppoCodeLink code="" />));
    expect(screen.queryByRole('link')).not.toBeInTheDocument();

    rerender(withProviders(<EppoCodeLink code="BAD!" />));
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
  });

  it('derives the EPPO source URL from the code and flags only malformed codes', () => {
    expect(deriveEppoSourceUrl('')).toBe('');
    expect(deriveEppoSourceUrl(' cumsa ')).toBe('https://gd.eppo.int/taxon/CUMSA');
    expect(deriveEppoSourceUrl('AB')).toBe('');
    expect(isInvalidEppoCodeInput('')).toBe(false);
    expect(isInvalidEppoCodeInput('cumsa')).toBe(false);
    expect(isInvalidEppoCodeInput('PHYTIN')).toBe(false);
    expect(isInvalidEppoCodeInput('AB')).toBe(true);
    expect(isInvalidEppoCodeInput('BAD!!!')).toBe(true);
  });

  it('displays and searches EPPO codes in CropSpeciesPicker and public crop search with folding', async () => {
    const user = userEvent.setup();
    const slicing: CropSpecies = {
      id: 1,
      name: 'Slicing cucumber',
      display_name: 'Schlangengurke',
      scientific_name: 'Cucumis sativus',
      eppo_code: 'CUMSA',
      eppo_source_url: 'https://gd.eppo.int/taxon/CUMSA',
      search_names: ['Schlangengurke', 'Slicing cucumber', 'Cucumis sativus'],
      status: 'published',
    };
    const carrot: CropSpecies = {
      id: 2,
      name: 'Carrot',
      display_name: 'Karotte',
      scientific_name: 'Daucus carota',
      eppo_code: 'DAUCA',
      eppo_source_url: 'https://gd.eppo.int/taxon/DAUCA',
      search_names: ['Karotte', 'Carrot', 'Daucus carota'],
      status: 'published',
    };

    expect(getCropSpeciesSearchMatch(slicing, 'cumsa', 'Schlangengurke')).toEqual({ source: 'eppo', synonym: '' });
    expect(getCropSpeciesSearchMatch(slicing, 'cümşa', 'Schlangengurke')).toEqual({ source: 'eppo', synonym: '' });

    const pubCrop = {
      id: 10,
      name: 'Schlangengurke',
      variety: 'Tanja',
      eppo_code: 'CUMSA',
      crop_species_search_names: ['Schlangengurke', 'Slicing cucumber'],
    } as PublicCrop;
    expect(publicCropMatchesSearchQuery(pubCrop, normalizePublicCropSearchQuery('CUMSA'))).toBe(true);
    expect(publicCropMatchesSearchQuery(pubCrop, normalizePublicCropSearchQuery('cümşa'))).toBe(true);
    expect(publicCropMatchesSearchQuery(pubCrop, normalizePublicCropSearchQuery('DAUCA'))).toBe(false);

    function StatefulPicker() {
      const [inputValue, setInputValue] = useState('');
      return (
        <CropSpeciesPicker
          species={[slicing, carrot]}
          loading={false}
          value={null}
          onChange={vi.fn()}
          inputValue={inputValue}
          onInputValueChange={(next) => setInputValue(next)}
          proposalName={null}
          onProposalNameChange={vi.fn()}
        />
      );
    }

    render(withProviders(<StatefulPicker />));

    const combobox = screen.getByRole('combobox');
    await user.click(combobox);
    await user.type(combobox, 'cumsa');

    const options = await screen.findAllByRole('option');
    expect(options).toHaveLength(1);
    expect(options[0]).toHaveTextContent('Slicing cucumber');
    expect(options[0]).toHaveTextContent('Cucumis sativus');
    expect(options[0]).toHaveTextContent('CUMSA');
  });

  it('displays read-only EPPO code link in PublicCropLibraryPage detail when present and hides it when blank', async () => {
    const withEppo: PublicCrop = {
      id: 41,
      status: 'published',
      name: 'Schlangengurke',
      variety: 'Tanja',
      crop_species_name: 'Schlangengurke',
      botanical_name: 'Cucumis sativus',
      eppo_code: 'CUMSA',
      description: 'Robuste Freilandgurke.',
      description_language_code: 'de',
      available_description_languages: ['de'],
      author_display_name: 'Test',
      author_id: 2,
      created_at: '2026-01-01T00:00:00Z',
      updated_at: '2026-01-01T00:00:00Z',
    };
    const withoutEppo: PublicCrop = {
      ...withEppo,
      id: 42,
      name: 'Eigene Sorte',
      variety: 'Test',
      botanical_name: 'Solanum lycopersicum',
      eppo_code: '',
    };
    moderationMocks.publicCropList.mockResolvedValue({ results: [withEppo, withoutEppo] });
    moderationMocks.publicCropListAll.mockResolvedValue({ results: [withEppo, withoutEppo] });
    moderationMocks.publicCropGet.mockImplementation((id: number) =>
      Promise.resolve({ data: id === 41 ? withEppo : withoutEppo }),
    );

    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      value: vi.fn().mockImplementation((query: string) => ({
        matches: query.includes('min-width:900px'),
        media: query,
        onchange: null,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        addListener: vi.fn(),
        removeListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })),
    });

    const { unmount } = render(
      <MemoryRouter initialEntries={['/crop-library?cropId=41']}>
        <I18nextProvider i18n={i18n}>
          <FocusManagerProvider>
            <CommandProvider>
              <Routes>
                <Route path="/crop-library" element={<PublicCropLibraryPage />} />
              </Routes>
            </CommandProvider>
          </FocusManagerProvider>
        </I18nextProvider>
      </MemoryRouter>,
    );

    const link = await screen.findByRole('link', { name: /CUMSA/i });
    expect(link).toHaveAttribute('href', 'https://gd.eppo.int/taxon/CUMSA');
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    expect(screen.getByText('EPPO-Code')).toBeInTheDocument();
    unmount();

    render(
      <MemoryRouter initialEntries={['/crop-library?cropId=42']}>
        <I18nextProvider i18n={i18n}>
          <FocusManagerProvider>
            <CommandProvider>
              <Routes>
                <Route path="/crop-library" element={<PublicCropLibraryPage />} />
              </Routes>
            </CommandProvider>
          </FocusManagerProvider>
        </I18nextProvider>
      </MemoryRouter>,
    );

    await screen.findByText('Solanum lycopersicum');
    expect(screen.queryByText('EPPO-Code')).not.toBeInTheDocument();
  });

  it('edits the EPPO code on the moderation page without typing a source URL', async () => {
    const user = userEvent.setup();
    const publishedSpecies: CropSpecies = {
      id: 12,
      name: 'Slicing cucumber',
      display_name: 'Schlangengurke',
      scientific_name: 'Cucumis sativus',
      eppo_code: 'CUMSA',
      eppo_source_url: 'https://gd.eppo.int/taxon/CUMSA',
      status: 'published',
      translations: [{
        language_code: 'de',
        common_name: 'Schlangengurke',
        synonyms: ['Salatgurke'],
        regional_names: {},
      }],
    };
    moderationMocks.cropSpeciesList.mockImplementation((params?: { status?: string }) => (
      params?.status === 'proposed'
        ? Promise.resolve({ data: { results: [] } })
        : Promise.resolve({ data: { results: [publishedSpecies] } })
    ));
    moderationMocks.cropSpeciesGet.mockResolvedValue({ data: publishedSpecies });
    moderationMocks.cropSpeciesUpdate.mockResolvedValue({
      data: {
        ...publishedSpecies,
        eppo_code: 'SOLLC',
        eppo_source_url: 'https://gd.eppo.int/taxon/SOLLC',
      },
    });

    render(withProviders(<PublicLibraryModerationPage />, '/app/public-library-moderation?tab=species'));

    const speciesTable = await screen.findByRole('table', { name: 'Kulturarten' });
    const eppoLink = within(speciesTable).getByRole('link', { name: /CUMSA/i });
    expect(eppoLink).toHaveAttribute('href', 'https://gd.eppo.int/taxon/CUMSA');

    await user.click(within(speciesTable).getByRole('button', { name: 'Kulturart bearbeiten' }));
    const dialog = await screen.findByRole('dialog', { name: 'Kulturart bearbeiten' });
    const codeInput = await within(dialog).findByLabelText(/EPPO-Code/i);
    expect(within(dialog).queryByLabelText(/Quellen-URL/i)).not.toBeInTheDocument();
    expect(codeInput).toHaveValue('CUMSA');
    expect(within(dialog).getByRole('link', { name: 'In der EPPO-Datenbank prüfen' }))
      .toHaveAttribute('href', 'https://gd.eppo.int/taxon/CUMSA');

    // A malformed code is blocked at the field without calling the API.
    await user.clear(codeInput);
    await user.type(codeInput, 'ab');
    await user.click(within(dialog).getByRole('button', { name: 'Speichern' }));
    expect(moderationMocks.cropSpeciesUpdate).not.toHaveBeenCalled();
    expect(within(dialog).getByText('Ein EPPO-Code besteht aus 5 oder 6 Buchstaben oder Ziffern.')).toBeInTheDocument();
    expect(within(dialog).queryByRole('link', { name: 'In der EPPO-Datenbank prüfen' })).not.toBeInTheDocument();

    await user.clear(codeInput);
    await user.type(codeInput, 'sollc');
    expect(within(dialog).getByRole('link', { name: 'In der EPPO-Datenbank prüfen' }))
      .toHaveAttribute('href', 'https://gd.eppo.int/taxon/SOLLC');
    await user.click(within(dialog).getByRole('button', { name: 'Speichern' }));

    await waitFor(() => {
      expect(moderationMocks.cropSpeciesUpdate).toHaveBeenCalledWith(12, {
        eppo_code: 'SOLLC',
        eppo_source_url: 'https://gd.eppo.int/taxon/SOLLC',
      });
    });
  });

  it('exports EPPO code in JSON and spreadsheets while crop import cleanly ignores it', async () => {
    const t = i18n.getFixedT('de', 'crops');
    const linked: Crop = {
      id: 1,
      name: 'Schlangengurke',
      variety: 'Tanja',
      botanical_name: 'Cucumis sativus',
      eppo_code: 'CUMSA',
    };
    const unlinked: Crop = {
      id: 2,
      name: 'Eigene Kultur',
      variety: '',
    };

    // JSON export includes eppo_code when set, omits when unset; JSON import strips it.
    const singleJson = buildSingleCropExport(linked);
    expect(singleJson.crop.eppo_code).toBe('CUMSA');
    const allJson = buildAllCropsExport([linked, unlinked]);
    expect(allJson.crops[0].eppo_code).toBe('CUMSA');
    expect(allJson.crops[1].eppo_code).toBeUndefined();

    const parsedJson = parseCropImportJson(JSON.stringify(allJson));
    expect(parsedJson.entries).toHaveLength(2);
    expect(parsedJson.entries[0]).not.toHaveProperty('eppo_code');

    // Spreadsheet export includes EPPO-Code column right after Lateinischer Name; blank template omits it.
    const sheetData = buildSheetData([linked, unlinked], t);
    const headerRow = sheetData[0];
    const eppoIndex = headerRow.indexOf('EPPO-Code');
    expect(eppoIndex).toBeGreaterThan(-1);
    expect(sheetData[1][eppoIndex]).toBe('CUMSA');
    expect(sheetData[2][eppoIndex]).toBeNull();

    const templateSheets = buildEditableCropWorkbook([linked], t, [{}]);
    const templateHeader = Array.from(templateSheets[0].rows)[0];
    expect(templateHeader).not.toContain('EPPO-Code');

    // Re-importing an exported XLSX workbook cleanly ignores EPPO-Code with zero warnings or errors.
    const exportSheets = buildCropExchangeSheets([linked, unlinked], t, undefined, 'de', new Date(), true);
    const bytes = writeTabularFile(exportSheets, 'xlsx');
    const file = new File([bytes], 'crops.xlsx', {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    });
    const parsedSheet = await parseSpreadsheetFile(file);
    expect(parsedSheet.blockingErrors ?? []).toEqual([]);
    expect(parsedSheet.warnings).toEqual([]);
    expect(parsedSheet.entries).toHaveLength(2);
    expect(parsedSheet.entries[0]).not.toHaveProperty('eppo_code');
    expect(parsedSheet.entries[0].name).toBe('Schlangengurke');
  });
});
