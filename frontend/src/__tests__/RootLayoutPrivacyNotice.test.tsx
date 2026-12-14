import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ThemeProvider } from '@mui/material/styles';
import App from '../App';
import { CommandProvider } from '../commands/CommandProvider';
import { FocusManagerProvider } from '../focus/FocusManager';
import { createAuthStateMock, createTestUser } from '../test-utils/appHarness';
import theme from '../theme';

// The privacy information notice (#2528) informs only: an existing account
// sees it once, closing it never records a consent, and the app stays usable.

const { dismissMock } = vi.hoisted(() => ({ dismissMock: vi.fn(async () => ({})) }));
const authState = createAuthStateMock();

vi.mock('../auth/useAuth', () => ({ useAuth: () => authState }));
vi.mock('../auth/authApi', async () => ({
  ...(await vi.importActual<typeof import('../auth/authApi')>('../auth/authApi')),
  dismissPrivacyNotice: dismissMock,
}));

const NOTICE = { id: 'trust-moderation-2026-12', effective_date: '2027-01-15' };
const NOTICE_TITLE = 'Datenschutzhinweise zur Kulturbibliothek';

const renderApp = () =>
  render(
    <ThemeProvider theme={theme}>
      <FocusManagerProvider><CommandProvider><App /></CommandProvider></FocusManagerProvider>
    </ThemeProvider>,
  );

describe('RootLayout privacy information notice', () => {
  beforeEach(() => {
    dismissMock.mockClear();
    authState.user = createTestUser({ privacy_notice: NOTICE });
    authState.activeProjectId = 1;
    window.localStorage.clear();
    window.sessionStorage.clear();
    window.history.pushState({}, '', '/app/project-settings');
  });

  it('shows the notice without a consent gate and keeps the app usable after closing it', async () => {
    const user = userEvent.setup();
    renderApp();

    const dialog = await screen.findByRole('dialog', { name: NOTICE_TITLE }, { timeout: 10000 });
    expect(dialog).toHaveTextContent('gelten ab 15. Januar 2027');
    expect(screen.queryByRole('button', { name: /Zustimmen|Akzeptieren/ })).not.toBeInTheDocument();

    await user.click(screen.getAllByRole('button', { name: 'Schließen' })[0]);

    await waitFor(() => expect(screen.queryByRole('dialog', { name: NOTICE_TITLE })).not.toBeInTheDocument());
    expect(dismissMock).toHaveBeenCalledWith(NOTICE.id);
    expect(await screen.findByRole('heading', { level: 1, name: 'Projekteinstellungen' }, { timeout: 10000 })).toBeInTheDocument();
  });

  it('shows no notice to an account without one', async () => {
    authState.user = createTestUser({ privacy_notice: null });
    renderApp();

    expect(await screen.findByRole('heading', { level: 1, name: 'Projekteinstellungen' }, { timeout: 10000 })).toBeInTheDocument();
    expect(screen.queryByRole('dialog', { name: NOTICE_TITLE })).not.toBeInTheDocument();
  });
});
