import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState, type ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import i18n from '../i18n';
import LanguageSynchronizer from '../i18n/LanguageSynchronizer';
import { LANGUAGE_STORAGE_KEY } from '../i18n/languages';
import { AuthContext, type AuthContextValue } from '../auth/authContextShared';

const updateUiLanguage = vi.hoisted(() => vi.fn());
vi.mock('../auth/authApi', () => ({ updateUiLanguage }));
import { GlobalMenu } from '../navigation/GlobalMenu';

const labels: Record<string, string> = {
  'project.settings': 'Projekteinstellungen',
  'commandPalette.commands.openVersionHistory': 'Versionsverlauf öffnen',
  accountSettings: 'Kontoeinstellungen',
  'globalMenu.shortcuts': 'Tastenkürzel',
  'globalMenu.pageHelp': 'Hilfe zu dieser Seite',
  'globalMenu.pageHelpUnavailable': 'Für diese Seite ist keine spezifische Hilfe verfügbar.',
  'globalMenu.appHelp': 'App-Hilfe',
  'globalMenu.manual': 'Handbuch',
  'globalMenu.feedback': 'Feedback geben',
  'globalMenu.whatsNew': 'Was ist neu?',
  'globalMenu.whatsNewUnread': 'Neu',
  'commandPalette.commands.logout': 'Abmelden',
  'language.label': 'Sprache',
  'projectSwitcher.ariaLabel': 'Aktives Projekt wechseln',
  'project.create': 'Neues Projekt',
  'common:disabledReasons.busy': 'Aktion wird gerade verarbeitet.',
};

const t = (key: string) => labels[key] ?? key;

const baseProps = {
  open: true,
  historyLoading: false,
  userLabel: 'test@example.com',
  isMobile: false,
  onClose: vi.fn(),
  onOpenProjectSwitcher: vi.fn(),
  onOpenCreateProject: vi.fn(),
  onOpenProjectSettings: vi.fn(),
  onOpenProjectHistory: vi.fn(async () => undefined),
  onOpenAccountSettings: vi.fn(),
  onOpenShortcuts: vi.fn(),
  onOpenHelp: vi.fn(),
  onOpenFeedback: vi.fn(),
  canLeaveDemoProject: false,
  isGuestDemoSession: false,
  onLeaveDemoProject: vi.fn(async () => undefined),
  onLogout: vi.fn(async () => undefined),
  t,
};

describe('GlobalMenu (desktop)', () => {
  it('offers What\'s New after the app help, marked while entries are unread', async () => {
    const anchor = document.createElement('button');
    document.body.appendChild(anchor);
    const onOpenWhatsNew = vi.fn();
    const onClose = vi.fn();
    const { rerender } = render(
      <GlobalMenu {...baseProps} onClose={onClose} anchorEl={anchor} onOpenWhatsNew={onOpenWhatsNew} whatsNewUnread />,
    );
    const items = screen.getAllByRole('menuitem').map((item) => item.textContent);
    expect(items.slice(3, 6)).toEqual(['App-Hilfe', 'Handbuch', 'Was ist neu?Neu']);
    rerender(<GlobalMenu {...baseProps} onClose={onClose} anchorEl={anchor} onOpenWhatsNew={onOpenWhatsNew} />);
    const entry = screen.getByRole('menuitem', { name: 'Was ist neu?' });
    await userEvent.click(entry);
    expect(onClose).toHaveBeenCalled();
    expect(onOpenWhatsNew).toHaveBeenCalled();
  });

  it('keeps the global menu scoped to project, account, and application settings', () => {
    const anchor = document.createElement('button');
    document.body.appendChild(anchor);

    render(<GlobalMenu {...baseProps} anchorEl={anchor} />);

    const menuItems = screen.getAllByRole('menuitem').map((item) => item.textContent);
    expect(menuItems).toEqual([
      'Projekteinstellungen',
      'Versionsverlauf öffnen',
      'Tastenkürzel?',
      'App-Hilfe',
      'Handbuch',
      'Feedback geben',
      'Kontoeinstellungen',
      'SpracheDeutsch',
      'Abmeldentest@example.com',
    ]);

    const menu = screen.getByRole('menu');
    const separators = menu.querySelectorAll('hr');
    expect(separators).toHaveLength(3);
    // The language list itself lives in a submenu now, not inline.
    expect(screen.queryByRole('menuitemradio')).not.toBeInTheDocument();
  });

  it('shows the email address as secondary text under "Abmelden"', () => {
    const anchor = document.createElement('button');
    document.body.appendChild(anchor);

    render(<GlobalMenu {...baseProps} anchorEl={anchor} />);

    const logout = screen.getByRole('menuitem', { name: /Abmelden/ });
    expect(logout.querySelector('.MuiListItemText-primary')).toHaveTextContent('Abmelden');
    expect(logout.querySelector('.MuiListItemText-secondary')).toHaveTextContent('test@example.com');
  });

  it('uses different icons for project and account settings', () => {
    const anchor = document.createElement('button');
    document.body.appendChild(anchor);

    render(<GlobalMenu {...baseProps} anchorEl={anchor} />);

    const iconOf = (name: string) => screen.getByRole('menuitem', { name })
      .querySelector('svg')?.getAttribute('data-testid');
    expect(iconOf('Projekteinstellungen')).toBe('SettingsOutlinedIcon');
    expect(iconOf('Kontoeinstellungen')).toBe('ManageAccountsOutlinedIcon');
  });

  it('does not show crop library moderation in the global menu', () => {
    const anchor = document.createElement('button');
    document.body.appendChild(anchor);

    render(<GlobalMenu {...baseProps} anchorEl={anchor} />);

    expect(screen.queryByRole('menuitem', { name: 'Kulturbibliothek moderieren' })).not.toBeInTheDocument();
  });

  it('explains why project history is temporarily disabled', async () => {
    const anchor = document.createElement('button');
    document.body.appendChild(anchor);

    render(<GlobalMenu {...baseProps} anchorEl={anchor} historyLoading />);

    const historyItem = screen.getByRole('menuitem', { name: 'Versionsverlauf öffnen' });
    expect(historyItem).toHaveAttribute('aria-disabled', 'true');
    await userEvent.hover(historyItem.parentElement as HTMLElement);
    expect(await screen.findByRole('tooltip')).toHaveTextContent('Aktion wird gerade verarbeitet.');
  });
});

describe('GlobalMenu (mobile) "Hilfe zu dieser Seite" entry', () => {
  it('is not shown at all when the caller does not wire up page help', () => {
    const anchor = document.createElement('button');
    document.body.appendChild(anchor);

    render(<GlobalMenu {...baseProps} isMobile anchorEl={anchor} />);

    expect(screen.queryByRole('menuitem', { name: 'Hilfe zu dieser Seite' })).not.toBeInTheDocument();
  });

  it('sits directly above "App-Hilfe" and is clickable when page help is available', () => {
    const anchor = document.createElement('button');
    document.body.appendChild(anchor);
    const onOpenPageHelp = vi.fn();

    render(
      <GlobalMenu {...baseProps} isMobile anchorEl={anchor} onOpenPageHelp={onOpenPageHelp} pageHelpAvailable />,
    );

    const labelsInOrder = screen.getAllByRole('menuitem').map((item) => item.textContent);
    const pageHelpIndex = labelsInOrder.indexOf('Hilfe zu dieser Seite');
    expect(pageHelpIndex).toBeGreaterThan(-1);
    expect(labelsInOrder[pageHelpIndex + 1]).toBe('App-Hilfe');

    const item = screen.getByRole('menuitem', { name: 'Hilfe zu dieser Seite' });
    expect(item).not.toHaveAttribute('aria-disabled', 'true');
  });

  it('is disabled with an explanatory tooltip when the current page has no page-specific help', async () => {
    const anchor = document.createElement('button');
    document.body.appendChild(anchor);
    const onOpenPageHelp = vi.fn();

    render(
      <GlobalMenu {...baseProps} isMobile anchorEl={anchor} onOpenPageHelp={onOpenPageHelp} pageHelpAvailable={false} />,
    );

    const item = screen.getByRole('menuitem', { name: 'Hilfe zu dieser Seite' });
    expect(item).toHaveAttribute('aria-disabled', 'true');
    await userEvent.hover(item.parentElement as HTMLElement);
    expect(await screen.findByRole('tooltip')).toHaveTextContent('Für diese Seite ist keine spezifische Hilfe verfügbar.');
  });
});

describe('GlobalMenu "Feedback geben" entry', () => {
  it('closes the help entries and opens the feedback dialog', async () => {
    const anchor = document.createElement('button');
    document.body.appendChild(anchor);
    const onOpenFeedback = vi.fn();
    const onClose = vi.fn();

    render(<GlobalMenu {...baseProps} anchorEl={anchor} onOpenFeedback={onOpenFeedback} onClose={onClose} />);

    const labelsInOrder = screen.getAllByRole('menuitem').map((item) => item.textContent);
    expect(labelsInOrder[labelsInOrder.indexOf('Handbuch') + 1]).toBe('Feedback geben');

    await userEvent.click(screen.getByRole('menuitem', { name: 'Feedback geben' }));
    expect(onOpenFeedback).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalled();
  });

  it('is also available in the mobile menu', () => {
    const anchor = document.createElement('button');
    document.body.appendChild(anchor);

    render(<GlobalMenu {...baseProps} isMobile anchorEl={anchor} />);

    const labelsInOrder = screen.getAllByRole('menuitem').map((item) => item.textContent);
    expect(labelsInOrder[labelsInOrder.indexOf('Handbuch') + 1]).toBe('Feedback geben');
  });
});

describe('GlobalMenu "Handbuch" entry', () => {
  afterEach(async () => {
    await i18n.changeLanguage('de');
  });

  it.each([false, true])('opens the manual in the app language in a new tab (mobile: %s)', async (isMobile) => {
    const anchor = document.createElement('button');
    document.body.appendChild(anchor);
    const onClose = vi.fn();
    await i18n.changeLanguage('fr');

    render(<GlobalMenu {...baseProps} isMobile={isMobile} anchorEl={anchor} onClose={onClose} />);

    const labelsInOrder = screen.getAllByRole('menuitem').map((item) => item.textContent);
    expect(labelsInOrder[labelsInOrder.indexOf('App-Hilfe') + 1]).toBe('Handbuch');
    const entry = screen.getByRole('menuitem', { name: 'Handbuch' });
    expect(entry).toHaveAttribute('href', '/fr/manuel');
    expect(entry).toHaveAttribute('target', '_blank');
    await userEvent.click(entry);
    expect(onClose).toHaveBeenCalled();
  });
});

describe('GlobalMenu development language switcher', () => {
  afterEach(async () => {
    vi.unstubAllEnvs();
    updateUiLanguage.mockReset();
    window.localStorage.removeItem(LANGUAGE_STORAGE_KEY);
    await i18n.changeLanguage('de');
  });

  it('opens a submenu that switches the language and saves it to the account', async () => {
    const anchor = document.createElement('button');
    document.body.appendChild(anchor);
    // The root language sync is mounted as in the app, and the account value
    // only changes once the refreshed user is loaded, as in AuthProvider.
    let accountLanguage = 'de';
    updateUiLanguage.mockImplementation(async (next: string) => {
      accountLanguage = next;
    });
    function AuthWithAccountLanguage({ children }: { children: ReactNode }) {
      const [user, setUser] = useState({ id: 1, ui_language: accountLanguage });
      const refreshUser = async () => {
        const refreshed = { id: 1, ui_language: accountLanguage };
        setUser(refreshed);
        return refreshed;
      };
      const auth = { user, refreshUser } as unknown as AuthContextValue;
      return <AuthContext.Provider value={auth}>{children}</AuthContext.Provider>;
    }

    render(
      <AuthWithAccountLanguage>
        <LanguageSynchronizer />
        <GlobalMenu {...baseProps} anchorEl={anchor} />
      </AuthWithAccountLanguage>,
    );
    await waitFor(() => expect(i18n.resolvedLanguage).toBe('de'));

    await userEvent.click(screen.getByRole('menuitem', { name: /Sprache/ }));
    const options = screen.getAllByRole('menuitemradio');
    expect(options.map((option) => option.textContent)).toEqual(['Deutsch', 'English (UK)', 'English (US)', 'Français', 'Español', 'Italiano', 'Português', 'Nederlands', 'Svenska']);
    expect(options.map((option) => option.getAttribute('lang'))).toEqual(['de', 'en', 'en', 'fr', 'es', 'it', 'pt', 'nl', 'sv']);
    expect(screen.getByRole('menuitemradio', { name: 'Deutsch' })).toHaveAttribute('aria-checked', 'true');

    await userEvent.click(screen.getByRole('menuitemradio', { name: 'Français' }));
    await waitFor(() => expect(i18n.resolvedLanguage).toBe('fr'));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(i18n.resolvedLanguage).toBe('fr');
    expect(updateUiLanguage).toHaveBeenCalledWith('fr');
    expect(window.localStorage.getItem(LANGUAGE_STORAGE_KEY)).toBe('fr');
  });

  it('is not rendered outside the development server', () => {
    vi.stubEnv('DEV', false);
    const anchor = document.createElement('button');
    document.body.appendChild(anchor);

    render(<GlobalMenu {...baseProps} anchorEl={anchor} />);

    expect(screen.queryByRole('menuitem', { name: /Sprache/ })).not.toBeInTheDocument();
    expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).not.toContain('SpracheDeutsch');
  });
});
