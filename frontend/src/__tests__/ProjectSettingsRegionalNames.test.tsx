import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import ProjectSettingsPage from '../pages/ProjectSettingsPage';
import { switchLanguage } from '../i18n/config';
import {
  REGIONAL_CROP_NAME_LANGUAGES,
  SUPPORTED_LANGUAGES,
  type SupportedLanguage,
} from '../i18n/languages';
import type { ProjectRegion } from '../auth/types';

const listMock = vi.fn(async () => ({ data: [] }));
const listMembersMock = vi.fn(async () => ({ data: [] }));
const updateProjectMock = vi.fn(async () => ({ data: { id: 1, name: 'Beta' } }));
const getProjectMock = vi.fn(async () => ({
  data: { id: 1, name: 'Alpha', allow_succession_during_harvest: true, succession_min_days_after_harvest_start: 14 },
}));
const refreshUserMock = vi.fn(async () => null);
const seasonPatternGetMock = vi.fn(async () => ({ data: { start_day: 1, start_month: 1 } }));
const seasonPatternPreviewMock = vi.fn(async () => ({
  data: { periods: [], reference_season: null, transition: null },
}));

const authState: {
  user: {
    id: number;
    memberships: Array<{
      project_id: number;
      project_name: string;
      project_region?: ProjectRegion;
      project_default_currency?: string;
      role: 'admin' | 'member';
    }>;
  };
  refreshUser: typeof refreshUserMock;
} = {
  user: {
    id: 1,
    memberships: [{ project_id: 1, project_name: 'Alpha', project_region: 'austria', role: 'admin' }],
  },
  refreshUser: refreshUserMock,
};

vi.mock('../auth/useAuth', () => ({
  useAuth: () => authState,
}));

vi.mock('../api/api', async () => {
  const actual = await vi.importActual<typeof import('../api/api')>('../api/api');
  return {
    ...actual,
    projectAPI: {
      ...actual.projectAPI,
      listInvitations: (...args: unknown[]) => listMock(...args),
      listMembers: (...args: unknown[]) => listMembersMock(...args),
      update: (...args: unknown[]) => updateProjectMock(...args),
      get: (...args: unknown[]) => getProjectMock(...args),
    },
    seasonAPI: {
      ...actual.seasonAPI,
      list: async () => ({ data: { count: 0, next: null, previous: null, results: [] } }),
    },
    seasonPatternAPI: {
      ...actual.seasonPatternAPI,
      get: (...args: unknown[]) => seasonPatternGetMock(...args),
      preview: (...args: unknown[]) => seasonPatternPreviewMock(...args),
    },
  };
});

const NON_REGIONAL_LANGUAGES: SupportedLanguage[] = SUPPORTED_LANGUAGES
  .map(({ code }) => code)
  .filter((code) => !REGIONAL_CROP_NAME_LANGUAGES.has(code));

const stubViewport = (width: number, height = 900) => {
  vi.stubGlobal('matchMedia', (query: string) => {
    const minMatch = query.match(/min-width:\s*(\d+(?:\.\d+)?)px/);
    const maxMatch = query.match(/max-width:\s*(\d+(?:\.\d+)?)px/);
    const maxHeightMatch = query.match(/max-height:\s*(\d+(?:\.\d+)?)px/);
    const matches = (!minMatch || width >= Number(minMatch[1]))
      && (!maxMatch || width <= Number(maxMatch[1]))
      && (!maxHeightMatch || height <= Number(maxHeightMatch[1]));
    return {
      matches,
      media: query,
      onchange: null,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
    };
  });
};

const renderPage = () => render(<MemoryRouter><ProjectSettingsPage /></MemoryRouter>);

const getGeneralForm = (): HTMLFormElement => {
  const form = document.getElementById('project-general-form');
  expect(form).not.toBeNull();
  return form as HTMLFormElement;
};

describe('ProjectSettingsPage — regional crop-name visibility (#2461)', () => {
  beforeEach(async () => {
    window.localStorage.setItem('activeProjectId', '1');
    authState.user = {
      id: 1,
      memberships: [{ project_id: 1, project_name: 'Alpha', project_region: 'austria', role: 'admin' }],
    };
    updateProjectMock.mockClear();
    refreshUserMock.mockClear();
    stubViewport(1440, 900);
    await act(async () => {
      await switchLanguage('de');
    });
  });

  afterEach(async () => {
    await act(async () => {
      await switchLanguage('de');
    });
    vi.unstubAllGlobals();
  });

  it('shows the regional crop-name selector and explanation in German and saves selections', async () => {
    renderPage();

    const regionControl = await screen.findByLabelText('Regionale Begriffe');
    expect(regionControl).toHaveTextContent('Österreich');
    expect(
      screen.getByText('Legt fest, welche regionalen Kulturart-Namen dieses Projekt in Bibliothek und Planung sieht. Diese Einstellung ist unabhängig von der UI-Sprache.'),
    ).toBeInTheDocument();

    fireEvent.mouseDown(regionControl);
    expect(await screen.findByRole('option', { name: 'Deutschland' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Österreich' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('option', { name: 'Schweiz' }));

    const generalSection = screen.getByRole('region', { name: 'Allgemein' });
    fireEvent.click(within(generalSection).getByRole('button', { name: 'Speichern' }));

    await waitFor(() => expect(updateProjectMock).toHaveBeenCalledWith(1, { region: 'switzerland' }));
    expect(refreshUserMock).toHaveBeenCalled();
  });

  it.each(NON_REGIONAL_LANGUAGES)(
    'omits the regional crop-name selector, explanation and any empty placeholder in %s regardless of saved project region',
    async (language) => {
      authState.user = {
        id: 1,
        memberships: [{ project_id: 1, project_name: 'Alpha', project_region: 'switzerland', role: 'admin' }],
      };
      await act(async () => {
        await switchLanguage(language);
      });

      renderPage();

      await waitFor(() => expect(document.getElementById('project-general-form')).not.toBeNull());
      const form = getGeneralForm();
      expect(document.getElementById('project-region-label')).toBeNull();
      // Form contains only Project Name, Currency, Units, and Bed Defaults — no empty wrapper left behind.
      expect(form.children).toHaveLength(4);
      expect(within(form).getAllByRole('combobox')).toHaveLength(2);
    },
  );

  it('updates visibility live when switching UI language without reloading and restores the saved German selection', async () => {
    authState.user = {
      id: 1,
      memberships: [{ project_id: 1, project_name: 'Alpha', project_region: 'austria', role: 'admin' }],
    };
    renderPage();

    expect(await screen.findByLabelText('Regionale Begriffe')).toHaveTextContent('Österreich');
    expect(getGeneralForm().children).toHaveLength(5);

    await act(async () => {
      await switchLanguage('nl');
    });

    await waitFor(() => expect(document.getElementById('project-region-label')).toBeNull());
    expect(screen.queryByText('Regionale benamingen')).not.toBeInTheDocument();
    expect(screen.queryByText(/Bepaalt welke regionale gewassoortnamen/)).not.toBeInTheDocument();
    expect(getGeneralForm().children).toHaveLength(4);
    expect(updateProjectMock).not.toHaveBeenCalled();

    await act(async () => {
      await switchLanguage('de');
    });

    const restoredControl = await screen.findByLabelText('Regionale Begriffe');
    expect(restoredControl).toHaveTextContent('Österreich');
    expect(getGeneralForm().children).toHaveLength(5);
    expect(updateProjectMock).not.toHaveBeenCalled();
  });

  it('preserves the saved project region when saving unrelated settings in a non-German UI language', async () => {
    authState.user = {
      id: 1,
      memberships: [{ project_id: 1, project_name: 'Alpha', project_region: 'austria', role: 'admin' }],
    };
    await act(async () => {
      await switchLanguage('nl');
    });

    renderPage();

    const generalSection = await screen.findByRole('region', { name: 'Algemeen' });
    const nameInput = within(generalSection).getByLabelText('Projectnaam');
    fireEvent.change(nameInput, { target: { value: 'Beta' } });
    fireEvent.click(within(generalSection).getByRole('button', { name: 'Opslaan' }));

    await waitFor(() => expect(updateProjectMock).toHaveBeenCalledWith(1, { name: 'Beta' }));
    const [, sentPayload] = updateProjectMock.mock.calls[0] as [number, Record<string, unknown>];
    expect(sentPayload).not.toHaveProperty('region');
  });

  it('does not submit an unsaved German region edit after switching to a non-German UI language', async () => {
    authState.user = {
      id: 1,
      memberships: [{ project_id: 1, project_name: 'Alpha', project_region: 'austria', role: 'admin' }],
    };
    renderPage();

    fireEvent.mouseDown(await screen.findByLabelText('Regionale Begriffe'));
    fireEvent.click(await screen.findByRole('option', { name: 'Schweiz' }));

    await act(async () => {
      await switchLanguage('en');
    });

    const generalSection = await screen.findByRole('region', { name: 'General' });
    const saveButton = within(generalSection).getByRole('button', { name: 'Save' });
    expect(saveButton).toBeDisabled();

    fireEvent.change(within(generalSection).getByLabelText('Project name'), { target: { value: 'Gamma' } });
    fireEvent.click(saveButton);

    await waitFor(() => expect(updateProjectMock).toHaveBeenCalledWith(1, { name: 'Gamma' }));
    const [, sentPayload] = updateProjectMock.mock.calls[0] as [number, Record<string, unknown>];
    expect(sentPayload).not.toHaveProperty('region');
  });

  it.each([
    { label: 'desktop 1440px', width: 1440, height: 900 },
    { label: 'tablet 768px', width: 768, height: 900 },
    { label: 'mobile portrait 375px', width: 375, height: 800 },
    { label: 'phone landscape 667x375', width: 667, height: 375 },
  ])('keeps the General section clean at $label in German and Dutch', async ({ width, height }) => {
    stubViewport(width, height);
    renderPage();

    expect(await screen.findByLabelText('Regionale Begriffe')).toHaveTextContent('Österreich');
    expect(getGeneralForm().children).toHaveLength(5);

    await act(async () => {
      await switchLanguage('nl');
    });

    await waitFor(() => expect(document.getElementById('project-region-label')).toBeNull());
    const form = getGeneralForm();
    expect(form.children).toHaveLength(4);
    expect(within(form).getByLabelText('Projectnaam')).toBeInTheDocument();
    expect(within(form).getByRole('combobox', { name: 'Standaardvaluta voor aanbiedingen' })).toBeInTheDocument();
  });
});
