import { act, render, screen } from '@testing-library/react';
import { ThemeProvider } from '@mui/material/styles';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';
import App from '../App';
import { CommandProvider } from '../commands/CommandProvider';
import { FocusManagerProvider } from '../focus/FocusManager';
import i18n from '../i18n/config';
import { createAuthStateMock, createTestUser } from '../test-utils/appHarness';
import theme from '../theme';

const auth = createAuthStateMock();
vi.mock('../auth/useAuth', () => ({ useAuth: () => auth }));

let finishLoadingCrops!: () => void;
vi.mock('../pages/Crops', async (importOriginal) => {
  await new Promise<void>((resolve) => { finishLoadingCrops = resolve; });
  return importOriginal<typeof import('../pages/Crops')>();
});

it('offers the crop import menu once the page can handle its actions', async () => {
  auth.user = createTestUser();
  auth.activeProjectId = 1;
  window.history.pushState({}, '', '/app/crops');
  await i18n.changeLanguage('de');
  const user = userEvent.setup();
  render(
    <ThemeProvider theme={theme}>
      <FocusManagerProvider><CommandProvider><App /></CommandProvider></FocusManagerProvider>
    </ThemeProvider>,
  );

  await screen.findByRole('banner');
  await vi.waitFor(() => expect(finishLoadingCrops).toBeTypeOf('function'));
  const menuName = { name: 'Import/Export öffnen' };
  expect(screen.queryByRole('button', menuName)).not.toBeInTheDocument();

  await act(async () => { finishLoadingCrops(); });
  const button = await screen.findByRole('button', menuName, { timeout: 10000 });
  button.focus();
  await user.keyboard('{Enter}');
  const importItem = await screen.findByRole('menuitem', { name: 'Aus Datei importieren' });
  importItem.focus();
  await user.keyboard('{Enter}');
  expect(await screen.findByRole('dialog', { name: 'Kulturen importieren' })).toBeVisible();
});
