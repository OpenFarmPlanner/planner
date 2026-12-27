import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { GlobalMenu } from '../navigation/GlobalMenu';
import { useNotifications } from '../notifications/useNotifications';
import { useNotificationMenuItems } from '../notifications/useNotificationMenuItems';
import i18n from '../i18n/config';
import type { AppNotification } from '../api/types';

const { notificationListMock, navigateMock } = vi.hoisted(() => ({
  notificationListMock: vi.fn(),
  navigateMock: vi.fn(),
}));

vi.mock('../api/api', async () => {
  const actual = await vi.importActual<typeof import('../api/api')>('../api/api');
  return {
    ...actual,
    notificationAPI: { list: notificationListMock, markRead: vi.fn() },
  };
});

vi.mock('react-router', async () => {
  const actual = await vi.importActual<typeof import('react-router')>('react-router');
  return { ...actual, useNavigate: () => navigateMock };
});

const notification = (overrides: Partial<AppNotification> = {}): AppNotification => ({
  id: 1,
  notification_type: 'crop_species_proposal_accepted',
  message: 'Your proposal for the crop species "Kürbis" was accepted.',
  context: { name: 'Kürbis' },
  target_type: 'public_crop',
  target_id: 42,
  is_read: false,
  created_at: new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString(),
  ...overrides,
});

/** Mirrors RootLayout's compact branch: the row is built outside the menu and passed in. */
function MenuHarness({ compact }: { compact: boolean }) {
  const controller = useNotifications(true);
  const items = useNotificationMenuItems(controller, () => {});
  return (
    <GlobalMenu
      anchorEl={document.body}
      open
      historyLoading={false}
      userLabel=""
      isMobile={compact}
      notificationItems={compact ? items : undefined}
      onClose={() => {}}
      onOpenProjectSwitcher={() => {}}
      onOpenCreateProject={() => {}}
      onOpenProjectSettings={() => {}}
      onOpenProjectHistory={async () => {}}
      onOpenAccountSettings={() => {}}
      onOpenShortcuts={() => {}}
      onOpenHelp={() => {}}
      onOpenFeedback={() => {}}
      canLeaveDemoProject={false}
      isGuestDemoSession={false}
      onLeaveDemoProject={async () => {}}
      onLogout={async () => {}}
      t={(key: string) => i18n.t(key, { ns: 'navigation' })}
    />
  );
}

const renderMenu = (compact = true) => render(
  <MemoryRouter>
    <MenuHarness compact={compact} />
  </MemoryRouter>,
);

const mockUnreadList = (unreadCount: number, results: AppNotification[] = []) => {
  notificationListMock.mockResolvedValue({
    data: { count: unreadCount, next: null, previous: null, results, unread_count: unreadCount },
  });
};

describe('GlobalMenu notifications row', () => {
  beforeEach(() => {
    notificationListMock.mockReset();
    navigateMock.mockReset();
    mockUnreadList(1, [notification()]);
  });

  it('shows a single row with the unread count and removes the inline notification list', async () => {
    mockUnreadList(20, Array.from({ length: 20 }, (_, i) => notification({ id: i + 1 })));
    renderMenu();

    const row = await screen.findByRole('menuitem', { name: 'Benachrichtigungen (20 ungelesen)' });
    expect(row).toHaveTextContent('Benachrichtigungen');
    expect(row).toHaveTextContent('20');
    expect(screen.queryByText('Dein Vorschlag für die Kulturart „Kürbis“ wurde angenommen.')).not.toBeInTheDocument();
    expect(screen.queryByText('Alle Benachrichtigungen anzeigen')).not.toBeInTheDocument();
    expect(screen.queryByText('Keine neuen Benachrichtigungen')).not.toBeInTheDocument();
    // Only the row and divider sit before the project section label.
    const menuChildren = Array.from(screen.getByRole('menu').children);
    expect(menuChildren[0]).toBe(row);
    expect(menuChildren[1].tagName).toBe('HR');
    expect(menuChildren[2]).toHaveTextContent('Projektaktionen');
  });

  it.each([
    [1, '1', 'Benachrichtigungen (1 ungelesen)'],
    [20, '20', 'Benachrichtigungen (20 ungelesen)'],
    [100, '99+', 'Benachrichtigungen (100 ungelesen)'],
    [142, '99+', 'Benachrichtigungen (142 ungelesen)'],
  ])('formats count %i as %s and exposes the exact count in the accessible name', async (count, expectedBadge, expectedLabel) => {
    mockUnreadList(count, [notification()]);
    renderMenu();

    const row = await screen.findByRole('menuitem', { name: expectedLabel });
    expect(row).toHaveTextContent(expectedBadge);
    if (count > 99) {
      expect(row).not.toHaveTextContent(String(count));
    }
  });

  it('opens /app/notifications filtered to unread when unread notifications exist', async () => {
    mockUnreadList(3, [notification()]);
    renderMenu();

    fireEvent.click(await screen.findByRole('menuitem', { name: 'Benachrichtigungen (3 ungelesen)' }));

    expect(navigateMock).toHaveBeenCalledWith('/app/notifications?filter=unread');
  });

  it('shows no count and opens /app/notifications (all) when nothing is unread', async () => {
    mockUnreadList(0, []);
    renderMenu();

    await waitFor(() => expect(notificationListMock).toHaveBeenCalled());
    const row = screen.getByRole('menuitem', { name: 'Benachrichtigungen' });
    expect(row).toHaveTextContent(/^Benachrichtigungen$/);

    fireEvent.click(row);

    expect(navigateMock).toHaveBeenCalledWith('/app/notifications');
  });

  it('stays usable without a count when loading notifications failed', async () => {
    notificationListMock.mockRejectedValue(new Error('network error'));
    renderMenu();

    await waitFor(() => expect(notificationListMock).toHaveBeenCalled());
    const row = await screen.findByRole('menuitem', { name: 'Benachrichtigungen' });
    expect(row).not.toHaveAttribute('aria-disabled', 'true');
    expect(row).toHaveTextContent(/^Benachrichtigungen$/);
    expect(screen.queryByText('Benachrichtigungen konnten nicht geladen werden.')).not.toBeInTheDocument();

    fireEvent.click(row);

    expect(navigateMock).toHaveBeenCalledWith('/app/notifications');
  });

  it('opens with focus at the top of the menu before project actions', async () => {
    renderMenu();

    const row = await screen.findByRole('menuitem', { name: 'Benachrichtigungen (1 ungelesen)' });
    const menuItems = Array.from(screen.getByRole('menu').querySelectorAll('li'));
    const projectSectionLabel = screen.getByRole('menuitem', { name: 'Projektaktionen' });

    await waitFor(() => expect(menuItems).toContain(document.activeElement));
    expect(document.activeElement).toBe(row);
    expect(menuItems.indexOf(row)).toBeLessThan(menuItems.indexOf(projectSectionLabel));
  });

  it('omits the row entirely on the full topbar, where the bell owns it', async () => {
    renderMenu(false);

    await waitFor(() => expect(notificationListMock).toHaveBeenCalled());
    expect(screen.queryByRole('menuitem', { name: /Benachrichtigungen/ })).not.toBeInTheDocument();
  });
});
