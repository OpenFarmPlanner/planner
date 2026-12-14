import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import { ThemeProvider } from '@mui/material/styles';
import userEvent from '@testing-library/user-event';
import App from '../App';
import { CommandProvider } from '../commands/CommandProvider';
import { FocusManagerProvider } from '../focus/FocusManager';
import { createAuthStateMock, createTestUser, stubCompactTopbarViewport } from '../test-utils/appHarness';
import i18n from '../i18n/config';
import theme from '../theme';

// Regression tests for the fields-beds topbar "add" button:
// 1) it used to render twice in multi-location mode (registered through
//    both the generic topbar context actions and the create-actions
//    "primary action" system);
// 2) it used to be a split button (main action + dropdown offering the
//    other hierarchy level), which silently stopped working once the
//    create-actions system started shadowing the dropdown-carrying action.
// Kept to one <App/> mount per location-mode to keep this file's runtime
// down — each mount pulls in the full router/command/auth stack.

const { locationListMock, fieldListMock, bedListMock } = vi.hoisted(() => ({
  locationListMock: vi.fn(),
  fieldListMock: vi.fn(),
  bedListMock: vi.fn(),
}));

const authState = createAuthStateMock();

vi.mock('../auth/useAuth', () => ({
  useAuth: () => authState,
}));

vi.mock('../api/api', async () => {
  const actual = await vi.importActual<typeof import('../api/api')>('../api/api');
  return {
    ...actual,
    seasonAPI: {
      ...actual.seasonAPI,
      list: async () => ({ data: { results: [] } }),
      dueSuggestion: async () => ({ data: null }),
      creationOptions: async () => ({ data: { preferred_active_season_id: null } }),
    },
    seasonSetupAPI: { ...actual.seasonSetupAPI, status: async () => ({ data: null }) },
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
  };
});

describe('RootLayout fields-beds topbar "add location" action', () => {
  // The route lazy-loads the full graphical editor. Load the module before
  // measuring how long the rendered topbar takes to receive its actions.
  beforeAll(async () => { await import('../pages/FieldsBedsPage'); });

  beforeEach(async () => {
    authState.user = createTestUser();
    authState.activeProjectId = 1;
    locationListMock.mockReset();
    fieldListMock.mockReset();
    bedListMock.mockReset();
    locationListMock.mockResolvedValue({
      data: { results: [{ id: 1, name: 'Acker am Bach' }, { id: 2, name: 'Hofgarten' }] },
    });
    fieldListMock.mockResolvedValue({ data: { results: [] } });
    bedListMock.mockResolvedValue({ data: { results: [] } });
    await i18n.changeLanguage('de');
    window.localStorage.clear();
    window.history.pushState({}, '', '/app/fields-beds');
  });

  it('renders a single plain "Standort hinzufügen" button when multiple locations exist', async () => {
    render(<ThemeProvider theme={theme}><FocusManagerProvider><CommandProvider><App /></CommandProvider></FocusManagerProvider></ThemeProvider>);

    await waitFor(() => expect(locationListMock).toHaveBeenCalled(), { timeout: 10000 });

    const topbar = within(screen.getByRole('banner'));
    expect(await topbar.findAllByRole('button', { name: /Standort hinzufügen/ })).toHaveLength(1);
    // Plots are added from the location rows, not from a topbar dropdown.
    expect(topbar.queryByRole('button', { name: 'Weitere Optionen' })).not.toBeInTheDocument();
    expect(topbar.queryByRole('button', { name: /Parzelle hinzufügen/ })).not.toBeInTheDocument();
  });

  it('offers only "Standort hinzufügen" in single-location mode and opens the add-location dialog', async () => {
    const user = userEvent.setup();
    locationListMock.mockResolvedValue({
      data: { results: [{ id: 1, name: 'Hofstelle' }] },
    });
    render(<ThemeProvider theme={theme}><FocusManagerProvider><CommandProvider><App /></CommandProvider></FocusManagerProvider></ThemeProvider>);

    const topbar = within(screen.getByRole('banner'));
    const addLocation = await topbar.findByRole('button', { name: /Standort hinzufügen/ }, { timeout: 10000 });
    expect(topbar.queryByRole('button', { name: /Parzelle hinzufügen/ })).not.toBeInTheDocument();
    expect(topbar.queryByRole('button', { name: 'Weitere Optionen' })).not.toBeInTheDocument();

    await user.click(addLocation);

    expect(await screen.findByText('Weiteren Standort hinzufügen')).toBeInTheDocument();
  });

  it('renders a single "Standort hinzufügen" add button on the compact mobile topbar too', async () => {
    // setupTests' shared afterEach unstubs matchMedia again.
    stubCompactTopbarViewport();
    render(<ThemeProvider theme={theme}><FocusManagerProvider><CommandProvider><App /></CommandProvider></FocusManagerProvider></ThemeProvider>);

    await waitFor(() => expect(locationListMock).toHaveBeenCalled(), { timeout: 10000 });

    // Regression: HIERARCHY_CREATE_LOCATION_ACTION_ID used to flow into
    // both fieldsGlobalAddAction/mobileFieldsAddLocationAction *and* the
    // generic topbarModeControls/topbarOverflowActions pipeline on the
    // compact mobile topbar, rendering the same "add" button twice.
    expect(screen.getAllByLabelText(/Standort hinzufügen/)).toHaveLength(1);
  });
});
