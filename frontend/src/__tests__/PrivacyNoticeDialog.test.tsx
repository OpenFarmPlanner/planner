import { act, render, renderHook, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthUser, PrivacyNotice } from '../auth/types';
import i18n from '../i18n/config';
import { PrivacyNoticeDialog } from '../components/legal/PrivacyNoticeDialog';
import { usePrivacyNotice } from '../components/legal/usePrivacyNotice';

const dismissMock = vi.fn(async () => ({}) as AuthUser);
const acceptConsentMock = vi.fn();
let authUser: Partial<AuthUser> | null = null;

vi.mock('../auth/authApi', () => ({ dismissPrivacyNotice: (notice: string) => dismissMock(notice) }));
vi.mock('../auth/useAuth', () => ({
  useAuth: () => ({ user: authUser, acceptConsent: acceptConsentMock }),
}));

const NOTICE: PrivacyNotice = { id: 'trust-moderation-2026-12', effective_date: '2027-01-15' };

function renderDialog(notice: PrivacyNotice | null, onClose = vi.fn()): ReturnType<typeof vi.fn> {
  render(
    <MemoryRouter>
      <PrivacyNoticeDialog notice={notice} onClose={onClose} />
    </MemoryRouter>,
  );
  return onClose;
}

beforeEach(() => {
  dismissMock.mockClear();
  acceptConsentMock.mockClear();
  authUser = { id: 7, is_guest_demo: false, privacy_notice: NOTICE };
});

describe('PrivacyNoticeDialog', () => {
  it('shows the notice with the effective date formatted for the German UI and a link to the German policy', () => {
    renderDialog(NOTICE);

    expect(screen.getByRole('dialog', { name: 'Datenschutzhinweise zur Kulturbibliothek' })).toBeInTheDocument();
    expect(screen.getByText(/Die beschriebenen Änderungen gelten ab 15\. Januar 2027\./)).toBeInTheDocument();
    expect(screen.queryByText(/\{\{/)).not.toBeInTheDocument();
    const link = screen.getByRole('link', { name: 'Datenschutzerklärung lesen' });
    expect(link).toHaveAttribute('href', '/datenschutz');
    expect(link).toHaveAttribute('target', '_blank');
  });

  it('follows a language switch: copy, date format and policy link', async () => {
    const original = i18n.language;
    await act(async () => { await i18n.changeLanguage('en'); });
    try {
      renderDialog(NOTICE);

      expect(screen.getByRole('dialog', { name: 'Privacy information for the crop library' })).toBeInTheDocument();
      expect(screen.getByText(/The changes described apply from January 15, 2027\./)).toBeInTheDocument();
      expect(screen.getByRole('link', { name: 'Read privacy policy' })).toHaveAttribute('href', '/en/privacy');
    } finally {
      await act(async () => { await i18n.changeLanguage(original); });
    }
  });

  it('renders nothing without a notice', () => {
    renderDialog(null);

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('closes with the close button, the header icon and Escape', async () => {
    const user = userEvent.setup();
    const onClose = renderDialog(NOTICE);

    await user.click(screen.getAllByRole('button', { name: 'Schließen' })[0]);
    await user.click(screen.getAllByRole('button', { name: 'Schließen' })[1]);
    await user.keyboard('{Escape}');

    expect(onClose).toHaveBeenCalledTimes(3);
  });

  it('moves focus into the dialog and keeps both actions reachable by keyboard', async () => {
    const user = userEvent.setup();
    renderDialog(NOTICE);

    expect(screen.getByRole('dialog')).toContainElement(document.activeElement as HTMLElement);
    await user.tab();
    await user.tab();
    expect(screen.getByRole('dialog')).toContainElement(document.activeElement as HTMLElement);
    expect(screen.getByRole('link', { name: 'Datenschutzerklärung lesen' })).toBeVisible();
  });
});

describe('usePrivacyNotice', () => {
  it('offers the pending notice and persists its closure without recording a consent', async () => {
    const { result } = renderHook(() => usePrivacyNotice());
    expect(result.current.notice).toEqual(NOTICE);

    act(() => result.current.dismiss());

    expect(result.current.notice).toBeNull();
    await waitFor(() => expect(dismissMock).toHaveBeenCalledWith('trust-moderation-2026-12'));
    expect(acceptConsentMock).not.toHaveBeenCalled();
  });

  it('stays closed for the session even when saving the closure fails', async () => {
    dismissMock.mockRejectedValueOnce(new Error('offline'));
    const { result } = renderHook(() => usePrivacyNotice());

    act(() => result.current.dismiss());

    await waitFor(() => expect(dismissMock).toHaveBeenCalledTimes(1));
    expect(result.current.notice).toBeNull();
  });

  it('offers nothing when the account has no pending notice or is a guest demo', () => {
    authUser = { id: 7, is_guest_demo: false, privacy_notice: null };
    expect(renderHook(() => usePrivacyNotice()).result.current.notice).toBeNull();

    authUser = { id: 8, is_guest_demo: true, privacy_notice: NOTICE };
    expect(renderHook(() => usePrivacyNotice()).result.current.notice).toBeNull();

    authUser = null;
    expect(renderHook(() => usePrivacyNotice()).result.current.notice).toBeNull();
  });
});
