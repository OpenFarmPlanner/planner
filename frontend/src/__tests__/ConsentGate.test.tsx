import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import ConsentGate from '../auth/ConsentGate';
import type { ConsentChangesResponse } from '../auth/types';
import { tooltipOf } from './helpers/disabledActionTooltip';

const acceptConsentMock = vi.fn(async () => undefined);
const logoutMock = vi.fn(async () => undefined);
let authUser: unknown = {
  id: 1,
  email: 'test@example.com',
  pending_consents: ['terms'],
};

const getConsentChangesMock = vi.fn<(language: string) => Promise<ConsentChangesResponse>>();

vi.mock('../auth/authApi', async (importOriginal) => ({
  ...await importOriginal<typeof import('../auth/authApi')>(),
  getConsentChanges: (language: string) => getConsentChangesMock(language),
}));

const termsChanges: ConsentChangesResponse = {
  changes: {
    terms: [
      { id: 'v3', version: '2027-05-01', title: 'Lizenz', summary: 'Neue Regel.', details: 'Absatz eins.\n\nAbsatz zwei.' },
      { id: 'v2', version: '2027-01-31', title: null, summary: 'Ältere Regel.', details: null },
    ],
  },
};

vi.mock('../auth/useAuth', () => ({
  useAuth: () => ({
    user: authUser,
    acceptConsent: acceptConsentMock,
    logout: logoutMock,
  }),
}));

vi.mock('../i18n', () => ({
  useTranslation: () => ({
    i18n: { language: 'de', resolvedLanguage: 'de' },
    t: (key: string, params?: { date?: string }) => {
      const map: Record<string, string> = {
        'reconsent.accepting': 'Wird bestätigt…',
        'reconsent.logout': 'Abmelden',
        'reconsent.failed': 'Das hat leider nicht funktioniert. Bitte versuche es erneut.',
        'reconsent.additionalDocuments': 'Ebenfalls aktualisiert:',
        'reconsent.changes.title': 'Was sich geändert hat',
        'reconsent.changes.version': `Fassung vom ${params?.date ?? ''}`,
        'reconsent.terms.title': 'Die Nutzungsbedingungen wurden aktualisiert',
        'reconsent.terms.body': 'Bitte lies und bestätige die aktuelle Fassung, bevor du OpenFarmPlanner weiter nutzt.',
        'reconsent.terms.linkLabel': 'Nutzungsbedingungen lesen',
        'reconsent.terms.acceptButton': 'Akzeptieren',
        'reconsent.privacy.title': 'Die Datenschutzerklärung wurde aktualisiert',
        'reconsent.privacy.body': 'Bitte lies und bestätige die aktuelle Fassung, bevor du OpenFarmPlanner weiter nutzt.',
        'reconsent.privacy.linkLabel': 'Datenschutzerklärung lesen',
        'reconsent.privacy.acceptButton': 'Akzeptieren',
        'common:disabledReasons.busy': 'Aktion wird gerade verarbeitet.',
        'home:legal.terms.version': 'Stand: 17. Juli 2026',
        'home:legal.privacy.version': 'Stand: 17. Juli 2026',
      };
      return map[key] ?? key;
    },
  }),
}));

describe('ConsentGate', () => {
  beforeEach(() => {
    acceptConsentMock.mockClear();
    logoutMock.mockClear();
    getConsentChangesMock.mockReset();
    getConsentChangesMock.mockResolvedValue({ changes: {} });
    authUser = {
      id: 1,
      email: 'test@example.com',
      pending_consents: ['terms'],
    };
  });

  it('explains that the terms changed, links to the full text, shows the version, and offers a concise accept button', () => {
    render(
      <MemoryRouter>
        <ConsentGate />
      </MemoryRouter>,
    );

    expect(screen.getByRole('heading', { name: 'Die Nutzungsbedingungen wurden aktualisiert' })).toBeInTheDocument();
    expect(screen.getByText(/bevor du OpenFarmPlanner weiter nutzt/)).toBeInTheDocument();
    expect(screen.getByText('Stand: 17. Juli 2026')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Nutzungsbedingungen lesen' })).toHaveAttribute('href', '/nutzungsbedingungen');
    expect(screen.getByRole('button', { name: 'Akzeptieren' })).toBeInTheDocument();
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
  });

  it('lists what changed in every missed version above the link, newest first', async () => {
    getConsentChangesMock.mockResolvedValue(termsChanges);
    render(
      <MemoryRouter>
        <ConsentGate />
      </MemoryRouter>,
    );

    const section = await screen.findByRole('region', { name: 'Was sich geändert hat' });
    expect(screen.getAllByRole('heading', { level: 3 }).map((heading) => heading.textContent))
      .toEqual(['Fassung vom 1. Mai 2027', 'Fassung vom 31. Januar 2027']);
    for (const text of ['Lizenz', 'Neue Regel.', 'Absatz eins.', 'Absatz zwei.', 'Ältere Regel.']) {
      expect(within(section).getByText(text)).toBeInTheDocument();
    }
    const link = screen.getByRole('link', { name: 'Nutzungsbedingungen lesen' });
    expect(section.compareDocumentPosition(link)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(getConsentChangesMock).toHaveBeenCalledWith('de');
    expect(screen.getByRole('button', { name: 'Akzeptieren' })).toBeEnabled();
  });

  it.each([
    ['fails', () => Promise.reject(new Error('unreachable'))],
    ['never answers', () => new Promise<ConsentChangesResponse>(() => undefined)],
    ['has nothing for this document', () => Promise.resolve({ changes: { privacy: termsChanges.changes.terms } })],
  ])('works without a summary when the request %s', async (_case, answer) => {
    getConsentChangesMock.mockImplementation(answer);
    const user = userEvent.setup();
    render(
      <MemoryRouter>
        <ConsentGate />
      </MemoryRouter>,
    );

    await user.click(screen.getByRole('button', { name: 'Akzeptieren' }));
    await user.click(screen.getByRole('button', { name: 'Abmelden' }));

    expect(acceptConsentMock).toHaveBeenCalledWith('terms');
    expect(logoutMock).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('region')).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('moves focus to the heading on mount so screen readers announce the page', () => {
    render(
      <MemoryRouter>
        <ConsentGate />
      </MemoryRouter>,
    );

    expect(screen.getByRole('heading', { name: 'Die Nutzungsbedingungen wurden aktualisiert' })).toHaveFocus();
  });

  it('accepts the current terms version with a single click, no checkbox required', async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter>
        <ConsentGate />
      </MemoryRouter>,
    );

    await user.click(screen.getByRole('button', { name: 'Akzeptieren' }));

    expect(acceptConsentMock).toHaveBeenCalledWith('terms');
  });

  it('can render and accept a required privacy policy consent', async () => {
    authUser = {
      id: 1,
      email: 'test@example.com',
      pending_consents: ['privacy'],
    };
    const user = userEvent.setup();

    render(
      <MemoryRouter>
        <ConsentGate />
      </MemoryRouter>,
    );

    expect(screen.getByRole('heading', { name: 'Die Datenschutzerklärung wurde aktualisiert' })).toBeInTheDocument();
    expect(screen.getByText('Stand: 17. Juli 2026')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Datenschutzerklärung lesen' })).toHaveAttribute('href', '/datenschutz');

    await user.click(screen.getByRole('button', { name: 'Akzeptieren' }));

    expect(acceptConsentMock).toHaveBeenCalledWith('privacy');
  });

  it('links to the privacy policy when it is also pending after the terms update', () => {
    authUser = {
      id: 1,
      email: 'test@example.com',
      pending_consents: ['terms', 'privacy'],
    };

    render(
      <MemoryRouter>
        <ConsentGate />
      </MemoryRouter>,
    );

    expect(screen.getByRole('link', { name: 'Nutzungsbedingungen lesen' })).toHaveAttribute('href', '/nutzungsbedingungen');
    expect(screen.getByText('Ebenfalls aktualisiert:')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Datenschutzerklärung lesen' })).toHaveAttribute('href', '/datenschutz');
  });

  it('is fully keyboard-operable: tab reaches the accept and logout buttons', async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter>
        <ConsentGate />
      </MemoryRouter>,
    );

    await user.tab();
    expect(screen.getByRole('link', { name: 'Nutzungsbedingungen lesen' })).toHaveFocus();
    await user.tab();
    expect(screen.getByRole('button', { name: 'Akzeptieren' })).toHaveFocus();
    await user.tab();
    expect(screen.getByRole('button', { name: 'Abmelden' })).toHaveFocus();

    await user.tab({ shift: true });
    expect(screen.getByRole('button', { name: 'Akzeptieren' })).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(acceptConsentMock).toHaveBeenCalledWith('terms');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Akzeptieren' })).toBeEnabled());
  });

  it('offers a logout option instead of trapping the user', async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter>
        <ConsentGate />
      </MemoryRouter>,
    );

    await user.click(screen.getByRole('button', { name: 'Abmelden' }));

    expect(logoutMock).toHaveBeenCalledTimes(1);
  });

  it('explains why both actions are disabled while consent is being saved', async () => {
    acceptConsentMock.mockImplementationOnce(() => new Promise(() => undefined));
    const user = userEvent.setup();
    render(
      <MemoryRouter>
        <ConsentGate />
      </MemoryRouter>,
    );

    await user.click(screen.getByRole('button', { name: 'Akzeptieren' }));

    const acceptingButton = screen.getByRole('button', { name: 'Wird bestätigt…' });
    expect(acceptingButton).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Abmelden' })).toBeDisabled();

    expect(await tooltipOf(user, acceptingButton)).toHaveTextContent('Aktion wird gerade verarbeitet.');
  });

  it('shows a localized fallback when accepting fails with an unexpected error', async () => {
    acceptConsentMock.mockRejectedValueOnce(new Error('Technical consent failure'));
    const user = userEvent.setup();
    render(
      <MemoryRouter>
        <ConsentGate />
      </MemoryRouter>,
    );

    await user.click(screen.getByRole('button', { name: 'Akzeptieren' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Das hat leider nicht funktioniert. Bitte versuche es erneut.');
    expect(screen.queryByText('Technical consent failure')).not.toBeInTheDocument();
  });

  it('renders nothing when there are no pending consents', () => {
    authUser = { id: 1, email: 'test@example.com', pending_consents: [] };

    const { container } = render(
      <MemoryRouter>
        <ConsentGate />
      </MemoryRouter>,
    );

    expect(container).toBeEmptyDOMElement();
  });
});
