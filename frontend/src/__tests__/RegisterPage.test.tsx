import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { AuthApiError } from '../auth/authApi';
import RegisterPage from '../pages/auth/RegisterPage';

const logoutMock = vi.fn(async () => undefined);
const registerMock = vi.fn(async () => ({ detail: 'Registrierung erfolgreich.', sender_email: 'info@openfarmplanner.org' }));
let authUser: unknown = {
  id: 1,
  email: 'test@example.com',
  display_name: 'Test',
  display_label: 'test@example.com',
  is_active: true,
  default_project_id: 1,
  last_project_id: 1,
  resolved_project_id: 1,
  needs_project_selection: false,
  memberships: [],
  account_pending_deletion: false,
  scheduled_deletion_at: null,
};

vi.mock('../auth/useAuth', () => ({
  useAuth: () => ({
    user: authUser,
    register: registerMock,
    resendActivation: vi.fn(),
    logout: logoutMock,
  }),
}));

vi.mock('../api/api', () => ({
  projectAPI: {
    getPendingInvitation: vi.fn(async () => ({ data: { code: 'no_pending_invitation' } })),
  },
}));

vi.mock('../i18n', () => ({
  useTranslation: () => ({
    t: (key: string, params?: { user?: string; count?: number }) => {
      if (key === 'auth:register.loggedInHint') {
        return `Du bist bereits angemeldet als ${params?.user}. Möchtest du einen neuen Account erstellen?`;
      }
      if (key === 'auth:error.messages.minLength') {
        return `Bitte gib mindestens ${params?.count} Zeichen ein.`;
      }
      if (key === 'auth:error.messages.maxLength') {
        return `Bitte gib höchstens ${params?.count} Zeichen ein.`;
      }
      if (key === 'auth:passwordHint.minLength') {
        return `Mindestens ${params?.count} Zeichen.`;
      }
      const map: Record<string, string> = {
        'auth:register.title': 'Registrieren',
        'auth:register.subtitle': 'Erstelle dein kostenloses OpenFarmPlanner-Konto.',
        'auth:register.logoutAndCreate': 'Abmelden & neuen Account erstellen',
        'auth:register.backToApp': 'Zur App zurückkehren',
        'auth:register.email': 'E-Mail',
        'auth:register.displayName': 'Anzeigename',
        'auth:register.password': 'Passwort',
        'auth:register.passwordConfirm': 'Passwort bestätigen',
        'auth:register.passwordMismatch': 'Passwörter stimmen nicht überein.',
        'auth:register.failed': 'Registrierung fehlgeschlagen.',
        'auth:register.submit': 'Konto erstellen',
        'auth:activationEmail.resend': 'E-Mail erneut senden',
        'auth:activationEmail.wrongAddress': 'Adresse falsch? Neu registrieren',
        'auth:register.hasAccount': 'Bereits ein Konto? Anmelden',
        'auth:register.showPassword': 'Passwort anzeigen',
        'auth:register.hidePassword': 'Passwort ausblenden',
        'auth:register.termsNoticePrefix': 'Wenn du ein Konto erstellst, stimmst du den ',
        'auth:register.termsNoticeTermsLinkLabel': 'Nutzungsbedingungen',
        'auth:register.termsNoticeMiddle': ' zu. Wie wir deine personenbezogenen Daten verarbeiten, erfährst du in der ',
        'auth:register.termsNoticePrivacyLinkLabel': 'Datenschutzerklärung',
        'auth:register.termsNoticeSuffix': '.',
        'auth:error.messages.required': 'Dieses Feld ist erforderlich.',
        'auth:error.messages.invalidEmail': 'Bitte gib eine gültige E-Mail-Adresse ein.',
        'auth:error.messages.emailAlreadyExists': 'Mit dieser E-Mail-Adresse gibt es schon ein Konto.',
        'auth:error.messages.disposableEmail': 'Bitte verwende eine dauerhafte E-Mail-Adresse statt einer Wegwerfadresse.',
        'auth:error.messages.passwordTooCommon': 'Dieses Passwort ist zu häufig.',
        'auth:error.messages.passwordEntirelyNumeric': 'Dieses Passwort darf nicht nur aus Zahlen bestehen.',
        'auth:error.messages.invalid': 'Überprüfe diese Eingabe.',
      };
      return map[key] ?? key;
    },
  }),
}));

function getFormInputs() {
  const emailInput = screen.getByLabelText(/E-Mail/i) as HTMLInputElement;
  const displayNameInput = screen.getByLabelText(/Anzeigename/i) as HTMLInputElement;
  const passwordInputs = screen
    .getAllByLabelText(/^Passwort/i)
    .filter((el) => el.tagName === 'INPUT') as HTMLInputElement[];
  return {
    emailInput,
    displayNameInput,
    passwordInput: passwordInputs[0],
    passwordConfirmInput: passwordInputs[1],
  };
}

describe('RegisterPage', () => {
  beforeEach(() => {
    logoutMock.mockReset();
    logoutMock.mockResolvedValue(undefined);
    registerMock.mockReset();
    registerMock.mockResolvedValue({ detail: 'Registrierung erfolgreich.', sender_email: 'info@openfarmplanner.org' });
    authUser = {
      id: 1,
      email: 'test@example.com',
      display_name: 'Test',
      display_label: 'test@example.com',
      is_active: true,
      default_project_id: 1,
      last_project_id: 1,
      resolved_project_id: 1,
      needs_project_selection: false,
      memberships: [],
      account_pending_deletion: false,
      scheduled_deletion_at: null,
    };
  });

  it('password toggle buttons use translated German aria-labels (BUG-M02 regression guard)', () => {
    authUser = null;

    render(
      <MemoryRouter initialEntries={['/register']}>
        <RegisterPage />
      </MemoryRouter>,
    );

    const toggleButtons = screen.getAllByRole('button', { name: /Passwort anzeigen/i });
    expect(toggleButtons).toHaveLength(2);
    toggleButtons.forEach((btn) => {
      expect(btn).not.toHaveAttribute('aria-label', 'Show password');
      expect(btn).not.toHaveAttribute('aria-label', 'Hide password');
    });
  });

  it('password fields carry autocomplete="new-password" (BUG-L02 regression guard)', () => {
    authUser = null;

    render(
      <MemoryRouter initialEntries={['/register']}>
        <RegisterPage />
      </MemoryRouter>,
    );

    const passwordInputs = screen
      .getAllByLabelText(/Passwort/i)
      .filter((el) => el.tagName === 'INPUT' && (el as HTMLInputElement).type === 'password');
    expect(passwordInputs.length).toBeGreaterThanOrEqual(1);
    passwordInputs.forEach((input) => {
      expect(input).toHaveAttribute('autocomplete', 'new-password');
    });
  });

  it('keeps password visibility toggles keyboard accessible', async () => {
    authUser = null;
    const user = userEvent.setup();

    render(
      <MemoryRouter initialEntries={['/register']}>
        <RegisterPage />
      </MemoryRouter>,
    );

    const passwordInput = document.querySelector('input[type="password"]') as HTMLInputElement;
    const toggleButton = screen.getAllByRole('button', { name: 'Passwort anzeigen' })[0];

    for (let tabs = 0; tabs < 10 && document.activeElement !== toggleButton; tabs += 1) {
      await user.tab();
    }

    expect(toggleButton).toHaveFocus();

    await user.keyboard('{Enter}');
    expect(passwordInput.type).toBe('text');
    expect(toggleButton).toHaveFocus();
    expect(toggleButton).toHaveAccessibleName('Passwort ausblenden');

    await user.keyboard(' ');
    expect(passwordInput.type).toBe('password');
    expect(toggleButton).toHaveFocus();
    expect(toggleButton).toHaveAccessibleName('Passwort anzeigen');
  });

  it('shows logged-in info banner and account-switch actions instead of redirecting', async () => {
    const user = userEvent.setup();

    render(
      <MemoryRouter initialEntries={['/register']}>
        <RegisterPage />
      </MemoryRouter>,
    );

    expect(screen.getByText('Registrieren')).toBeInTheDocument();
    expect(screen.getByText(/Du bist bereits angemeldet als/)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Abmelden & neuen Account erstellen' }));

    expect(logoutMock).toHaveBeenCalledTimes(1);
  });

  it('registers without a terms-acceptance checkbox (account creation implies consent)', async () => {
    authUser = null;
    const user = userEvent.setup();

    render(
      <MemoryRouter initialEntries={['/register']}>
        <RegisterPage />
      </MemoryRouter>,
    );

    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();

    const submitButton = screen.getByRole('button', { name: 'Konto erstellen' });
    expect(submitButton).toBeEnabled();

    await user.type(screen.getByLabelText(/E-Mail/i), 'new@example.com');
    const passwordInputs = screen.getAllByLabelText(/^Passwort/i).filter((el) => el.tagName === 'INPUT');
    await user.type(passwordInputs[0], 'new-safe-password-123');
    await user.type(passwordInputs[1], 'new-safe-password-123');

    await user.click(submitButton);

    expect(registerMock).toHaveBeenCalledWith('new@example.com', 'new-safe-password-123', 'new-safe-password-123', '', '', '');
    // Builds without VITE_TURNSTILE_SITE_KEY render no Turnstile widget.
    expect(screen.queryByTestId('turnstile-widget')).not.toBeInTheDocument();
  }, 20000);

  it('shows a shared legal notice linking to the terms and the privacy policy', () => {
    authUser = null;

    render(
      <MemoryRouter initialEntries={['/register']}>
        <RegisterPage />
      </MemoryRouter>,
    );

    expect(screen.getByRole('link', { name: 'Nutzungsbedingungen' })).toHaveAttribute('href', '/nutzungsbedingungen');
    expect(screen.getByRole('link', { name: 'Datenschutzerklärung' })).toHaveAttribute('href', '/datenschutz');
  });

  it('replaces the form with the confirmation view and returns to it via "Neu registrieren"', async () => {
    authUser = null;
    const user = userEvent.setup();

    render(
      <MemoryRouter initialEntries={['/register']}>
        <RegisterPage />
      </MemoryRouter>,
    );

    expect(screen.queryByRole('button', { name: 'E-Mail erneut senden' })).not.toBeInTheDocument();

    await user.type(screen.getByLabelText(/E-Mail/i), 'new@example.com');
    const passwordInputs = screen.getAllByLabelText(/^Passwort/i).filter((el) => el.tagName === 'INPUT');
    await user.type(passwordInputs[0], 'new-safe-password-123');
    await user.type(passwordInputs[1], 'new-safe-password-123');
    await user.click(screen.getByRole('button', { name: 'Konto erstellen' }));

    expect(await screen.findByRole('button', { name: 'E-Mail erneut senden' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Konto erstellen' })).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Adresse falsch? Neu registrieren' }));

    expect(screen.getByRole('button', { name: 'Konto erstellen' })).toBeInTheDocument();
    expect(screen.getByLabelText(/E-Mail/i)).toHaveValue('new@example.com');
  }, 20000);

  it('shows the minimum password length before submitting and marks nothing invalid on open', () => {
    authUser = null;

    render(
      <MemoryRouter initialEntries={['/register']}>
        <RegisterPage />
      </MemoryRouter>,
    );

    const { emailInput, displayNameInput, passwordInput, passwordConfirmInput } = getFormInputs();
    expect(emailInput).toHaveAttribute('aria-invalid', 'false');
    expect(displayNameInput).toHaveAttribute('aria-invalid', 'false');
    expect(passwordInput).toHaveAttribute('aria-invalid', 'false');
    expect(passwordConfirmInput).toHaveAttribute('aria-invalid', 'false');
    expect(passwordInput).toHaveAccessibleDescription('Mindestens 8 Zeichen.');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('marks all required fields at once and focuses the email field on empty submit', async () => {
    authUser = null;
    const user = userEvent.setup();

    render(
      <MemoryRouter initialEntries={['/register']}>
        <RegisterPage />
      </MemoryRouter>,
    );

    await user.click(screen.getByRole('button', { name: 'Konto erstellen' }));

    const { emailInput, displayNameInput, passwordInput, passwordConfirmInput } = getFormInputs();
    expect(registerMock).not.toHaveBeenCalled();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();

    expect(emailInput).toHaveAttribute('aria-invalid', 'true');
    expect(emailInput).toHaveAccessibleDescription('Dieses Feld ist erforderlich.');
    expect(emailInput).toHaveFocus();

    expect(displayNameInput).toHaveAttribute('aria-invalid', 'false');

    expect(passwordInput).toHaveAttribute('aria-invalid', 'true');
    expect(passwordInput).toHaveAccessibleDescription('Dieses Feld ist erforderlich. Mindestens 8 Zeichen.');

    expect(passwordConfirmInput).toHaveAttribute('aria-invalid', 'true');
    expect(passwordConfirmInput).toHaveAccessibleDescription('Dieses Feld ist erforderlich.');

    // Correcting a field clears its error immediately.
    await user.type(emailInput, 'grower@example.com');
    expect(emailInput).toHaveAttribute('aria-invalid', 'false');
  });

  it('reports a short password at the password field with the minimum length and focuses it', async () => {
    authUser = null;
    const user = userEvent.setup();

    render(
      <MemoryRouter initialEntries={['/register']}>
        <RegisterPage />
      </MemoryRouter>,
    );

    const { emailInput, passwordInput, passwordConfirmInput } = getFormInputs();
    await user.type(emailInput, 'grower@example.com');
    await user.type(passwordInput, 'garten1');
    await user.type(passwordConfirmInput, 'garten1');
    await user.click(screen.getByRole('button', { name: 'Konto erstellen' }));

    expect(registerMock).not.toHaveBeenCalled();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(emailInput).toHaveAttribute('aria-invalid', 'false');
    expect(passwordInput).toHaveAttribute('aria-invalid', 'true');
    expect(passwordInput).toHaveAccessibleDescription('Bitte gib mindestens 8 Zeichen ein.');
    expect(passwordInput).toHaveFocus();
    expect(passwordConfirmInput).toHaveAttribute('aria-invalid', 'false');

    await user.type(passwordInput, '2');
    expect(passwordInput).toHaveAttribute('aria-invalid', 'false');
    expect(passwordInput).toHaveAccessibleDescription('Mindestens 8 Zeichen.');
  });

  it('reports different passwords at the confirmation field and focuses it', async () => {
    authUser = null;
    const user = userEvent.setup();

    render(
      <MemoryRouter initialEntries={['/register']}>
        <RegisterPage />
      </MemoryRouter>,
    );

    const { emailInput, passwordInput, passwordConfirmInput } = getFormInputs();
    await user.type(emailInput, 'grower@example.com');
    await user.type(passwordInput, 'garten123');
    await user.type(passwordConfirmInput, 'garten456');
    await user.click(screen.getByRole('button', { name: 'Konto erstellen' }));

    expect(registerMock).not.toHaveBeenCalled();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(emailInput).toHaveAttribute('aria-invalid', 'false');
    expect(passwordInput).toHaveAttribute('aria-invalid', 'false');
    expect(passwordConfirmInput).toHaveAttribute('aria-invalid', 'true');
    expect(passwordConfirmInput).toHaveAccessibleDescription('Passwörter stimmen nicht überein.');
    expect(passwordConfirmInput).toHaveFocus();

    await user.clear(passwordConfirmInput);
    await user.type(passwordConfirmInput, 'garten123');
    expect(passwordConfirmInput).toHaveAttribute('aria-invalid', 'false');
  });

  it('reports an invalid email format together with password errors on one submit', async () => {
    authUser = null;
    const user = userEvent.setup();

    render(
      <MemoryRouter initialEntries={['/register']}>
        <RegisterPage />
      </MemoryRouter>,
    );

    const { emailInput, passwordInput, passwordConfirmInput } = getFormInputs();
    await user.type(emailInput, 'not-an-email');
    await user.type(passwordInput, 'garten1');
    await user.type(passwordConfirmInput, 'other');
    await user.click(screen.getByRole('button', { name: 'Konto erstellen' }));

    expect(registerMock).not.toHaveBeenCalled();
    expect(emailInput).toHaveAttribute('aria-invalid', 'true');
    expect(emailInput).toHaveAccessibleDescription('Bitte gib eine gültige E-Mail-Adresse ein.');
    expect(emailInput).toHaveFocus();
    expect(passwordInput).toHaveAttribute('aria-invalid', 'true');
    expect(passwordInput).toHaveAccessibleDescription('Bitte gib mindestens 8 Zeichen ein.');
    expect(passwordConfirmInput).toHaveAttribute('aria-invalid', 'true');
    expect(passwordConfirmInput).toHaveAccessibleDescription('Passwörter stimmen nicht überein.');
  });

  it('shows a server email error at the email field, focuses it, and clears it on edit', async () => {
    authUser = null;
    registerMock.mockRejectedValueOnce(new AuthApiError('E-Mail: Mit dieser E-Mail-Adresse gibt es schon ein Konto.', {
      status: 400,
      payload: {
        field_errors: {
          email: [{ code: 'email_already_exists' }],
        },
      },
    }));
    const user = userEvent.setup();

    render(
      <MemoryRouter initialEntries={['/register']}>
        <RegisterPage />
      </MemoryRouter>,
    );

    const { emailInput, passwordInput, passwordConfirmInput } = getFormInputs();
    await user.type(emailInput, 'taken@example.com');
    await user.type(passwordInput, 'garten123');
    await user.type(passwordConfirmInput, 'garten123');
    await user.click(screen.getByRole('button', { name: 'Konto erstellen' }));

    await waitFor(() => expect(emailInput).toHaveAttribute('aria-invalid', 'true'));
    expect(emailInput).toHaveAccessibleDescription('Mit dieser E-Mail-Adresse gibt es schon ein Konto.');
    expect(emailInput).toHaveFocus();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();

    await user.type(emailInput, 'x');
    expect(emailInput).toHaveAttribute('aria-invalid', 'false');
  });

  it('routes server password validator errors from non_field_errors to the password field', async () => {
    authUser = null;
    registerMock.mockRejectedValueOnce(new AuthApiError('Dieses Passwort ist zu häufig.', {
      status: 400,
      payload: {
        field_errors: {
          non_field_errors: [{ code: 'password_too_common' }, { code: 'password_entirely_numeric' }],
        },
      },
    }));
    const user = userEvent.setup();

    render(
      <MemoryRouter initialEntries={['/register']}>
        <RegisterPage />
      </MemoryRouter>,
    );

    const { emailInput, passwordInput, passwordConfirmInput } = getFormInputs();
    await user.type(emailInput, 'grower@example.com');
    await user.type(passwordInput, '12345678');
    await user.type(passwordConfirmInput, '12345678');
    await user.click(screen.getByRole('button', { name: 'Konto erstellen' }));

    await waitFor(() => expect(passwordInput).toHaveAttribute('aria-invalid', 'true'));
    expect(passwordInput).toHaveAccessibleDescription(
      /Dieses Passwort ist zu häufig\. Dieses Passwort darf nicht nur aus Zahlen bestehen\..*Mindestens 8 Zeichen\./,
    );
    expect(passwordInput).toHaveFocus();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();

    await user.type(passwordInput, 'a');
    expect(passwordInput).toHaveAttribute('aria-invalid', 'false');
  });

  it('keeps non-field errors such as rate limits and server errors in the alert box', async () => {
    authUser = null;
    registerMock.mockRejectedValueOnce(new AuthApiError('Zu viele Versuche. Bitte warte noch 30 s.', {
      status: 429,
      retryAfterSeconds: 30,
    }));
    const user = userEvent.setup();

    render(
      <MemoryRouter initialEntries={['/register']}>
        <RegisterPage />
      </MemoryRouter>,
    );

    const { emailInput, passwordInput, passwordConfirmInput } = getFormInputs();
    await user.type(emailInput, 'grower@example.com');
    await user.type(passwordInput, 'garten123');
    await user.type(passwordConfirmInput, 'garten123');
    await user.click(screen.getByRole('button', { name: 'Konto erstellen' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Zu viele Versuche. Bitte warte noch 30 s.');
    expect(emailInput).toHaveAttribute('aria-invalid', 'false');
    expect(passwordInput).toHaveAttribute('aria-invalid', 'false');
    expect(passwordConfirmInput).toHaveAttribute('aria-invalid', 'false');
  });
});
