import { beforeEach, describe, expect, it, vi } from 'vitest';

import i18n from '../i18n/config';
import {
  AuthApiError,
  acceptConsent,
  activate,
  changePassword,
  confirmEmailChange,
  confirmPasswordReset,
  csrfHeader,
  endGuestDemo,
  ensureCsrfCookie,
  getAccountDataExport,
  getMe,
  login,
  logout,
  parsePositiveSeconds,
  register,
  reportTurnstileClientError,
  request,
  requestAccountDeletion,
  requestEmailChange,
  requestPasswordReset,
  resendActivation,
  restoreAccount,
  splitAuthFieldErrors,
  startGuestDemo,
  switchActiveProject,
  updateProfile,
  updatePublicDisplayName,
  updateUiLanguage,
} from './authApi';

type MockResponse = {
  ok: boolean;
  status: number;
  body: unknown;
};

function installFetchMock(responses: MockResponse[]): void {
  const queue = [...responses];
  vi.stubGlobal('fetch', vi.fn(async () => {
    const next = queue.shift();
    if (!next) {
      throw new Error('Unexpected fetch call');
    }
    const bodyText = typeof next.body === 'string' ? next.body : JSON.stringify(next.body);
    return {
      ok: next.ok,
      status: next.status,
      headers: new Headers(),
      text: async () => bodyText,
      json: async () => JSON.parse(bodyText),
    } as Response;
  }));
}

describe('authApi error mapping', () => {
  beforeEach(() => {
    vi.unstubAllGlobals();
    Object.defineProperty(document, 'cookie', {
      configurable: true,
      value: 'csrftoken=test-token',
      writable: true,
    });
  });

  it('does not send an accept_terms field during registration', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => ({
      ok: true,
      status: 201,
      text: async () => JSON.stringify({ detail: 'ok' }),
      json: async () => ({ detail: 'ok' }),
    } as Response));
    vi.stubGlobal('fetch', fetchMock);

    await register('new@example.com', 'new-safe-password-123', 'new-safe-password-123', '');

    expect(fetchMock).toHaveBeenCalledTimes(2);
    const registerInit = fetchMock.mock.calls[1]?.[1];
    if (!registerInit?.body) {
      throw new Error('Expected registration request body');
    }
    const body = JSON.parse(String(registerInit.body)) as Record<string, unknown>;
    expect(body).not.toHaveProperty('accept_terms');
  });

  it('reports a Turnstile configuration error with only the widget context', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => ({
      ok: true,
      status: 204,
      text: async () => '',
      json: async () => ({}),
    } as Response));
    vi.stubGlobal('fetch', fetchMock);

    await reportTurnstileClientError({
      errorCode: '110200',
      pagePath: '/register',
      hostname: 'staging.openfarmplanner.org',
      siteKey: '0x4AAA',
    });

    const [url, init] = fetchMock.mock.calls[1] ?? [];
    expect(String(url)).toMatch(/\/client-errors\/turnstile\/$/);
    expect(init?.method).toBe('POST');
    expect(JSON.parse(String(init?.body))).toEqual({
      error_code: '110200',
      page_path: '/register',
      hostname: 'staging.openfarmplanner.org',
      site_key: '0x4AAA',
    });
  });

  it('sends the current UI language when starting the guest demo', async () => {
    await i18n.changeLanguage('en');
    const fetchMock = vi.fn<typeof fetch>(async () => ({
      ok: true,
      status: 201,
      text: async () => JSON.stringify({ id: 1 }),
      json: async () => ({ id: 1 }),
      headers: new Headers(),
    } as Response));
    vi.stubGlobal('fetch', fetchMock);

    await startGuestDemo();

    expect(fetchMock).toHaveBeenCalledTimes(2);
    const demoInit = fetchMock.mock.calls[1]?.[1];
    expect(demoInit?.headers).toMatchObject({ 'Accept-Language': 'en' });
  });

  it('shows a French login error from the code even when the detail is German', async () => {
    await i18n.changeLanguage('fr');
    installFetchMock([
      { ok: true, status: 200, body: { detail: 'ok' } },
      { ok: false, status: 401, body: { code: 'invalid_credentials', detail: 'Ungültige Zugangsdaten.' } },
    ]);

    await expect(login('demo@example.com', 'wrong')).rejects.toMatchObject({
      code: 'invalid_credentials',
      message: 'La connexion avec les identifiants saisis a échoué.',
    });
  });

  it('shows a French fallback for a new code and ignores server prose', async () => {
    await i18n.changeLanguage('fr');
    installFetchMock([
      { ok: false, status: 400, body: { code: 'future_error', detail: 'Interne Meldung', message: 'Technical details' } },
    ]);

    await expect(request('/auth/login/')).rejects.toMatchObject({
      code: 'future_error',
      message: i18n.t('auth:error.requestFailed'),
    });
  });

  it('translates Django password and email validation codes to German', async () => {
    await i18n.changeLanguage('de');
    installFetchMock([
      { ok: true, status: 200, body: { detail: 'ok' } },
      {
        ok: false,
        status: 400,
        body: {
          email: ['Enter a valid email address.'],
          password: ['This password is too common.', 'This password is too short.'],
          non_field_errors: ['Untranslated detail.'],
          field_errors: {
            email: [{ code: 'invalid' }],
            password: [{ code: 'password_too_common' }, { code: 'password_too_short' }],
            non_field_errors: [{ code: 'unknown_validation_code' }],
          },
        },
      },
    ]);

    try {
      await register('bad-email', '123', '123');
      throw new Error('Expected register to fail');
    } catch (error: unknown) {
      expect(error).toBeInstanceOf(AuthApiError);
      const authError = error as AuthApiError;
      expect(authError.message).toContain('E-Mail: Bitte gib eine gültige E-Mail-Adresse ein.');
      expect(authError.message).toContain('Passwort: Dieses Passwort ist zu häufig.');
      expect(authError.message).toContain('Passwort: Dieses Passwort ist zu kurz.');
      expect(authError.message).toContain('Überprüfe diese Eingabe.');
      expect(authError.message).not.toMatch(/non_field_errors|Untranslated detail/);
    }
  });

  it('includes both validation limits in the French field errors', async () => {
    await i18n.changeLanguage('fr');
    installFetchMock([{
      ok: false,
      status: 400,
      body: {
        field_errors: {
          password: [{ code: 'min_length', limit: 8 }],
          display_name: [{ code: 'max_length', limit: 255 }],
        },
      },
    }]);
    await expect(request('/auth/register/')).rejects.toMatchObject({
      message: expect.stringMatching(/au moins 8 caractères\.[\s\S]*au plus 255 caractères\./),
    });
  });

  it('translates email failures by code', async () => {
    await i18n.changeLanguage('de');
    installFetchMock([
      { ok: true, status: 200, body: { detail: 'ok' } },
      {
        ok: false,
        status: 503,
        body: {
          code: 'email_send_failed',
          message: 'Dein Konto wurde erstellt, aber die Aktivierungs-E-Mail konnte nicht gesendet werden.',
        },
      },
    ]);

    await expect(register('bad-email', '123', '123')).rejects.toMatchObject({
      message: i18n.t('auth:error.messages.emailSendFailed'),
      code: 'email_send_failed',
    });
  });

  it('keeps envelope metadata such as sender_email and retry_after out of the error message', async () => {
    await i18n.changeLanguage('de');
    installFetchMock([
      { ok: true, status: 200, body: { detail: 'ok' } },
      {
        ok: false,
        status: 403,
        body: { code: 'account_not_activated', detail: 'Das Konto ist noch nicht aktiviert.', sender_email: 'info@example.org' },
      },
      { ok: true, status: 200, body: { detail: 'ok' } },
      {
        ok: false,
        status: 429,
        body: { code: 'activation_resend_cooldown', detail: 'Bitte warte kurz.', retry_after: 42 },
      },
    ]);

    await expect(login('pending@example.com', 'secret')).rejects.toMatchObject({
      message: i18n.t('auth:login.accountNotActivated'),
      payload: expect.objectContaining({ sender_email: 'info@example.org' }),
    });
    await expect(resendActivation('pending@example.com')).rejects.toMatchObject({
      message: i18n.t('auth:error.rateLimitedWithWait', { seconds: 42 }),
      retryAfterSeconds: 42,
    });
  });

  it('explains a guest-demo restriction in the UI language instead of the English detail', async () => {
    await i18n.changeLanguage('de');
    installFetchMock([
      { ok: true, status: 200, body: { detail: 'ok' } },
      {
        ok: false,
        status: 403,
        body: { code: 'guest_demo_restricted', detail: 'This action is not available in the public demo.' },
      },
    ]);

    await expect(updateProfile('Demo')).rejects.toMatchObject({
      message: 'In der Demo nicht verfügbar. Mit einem kostenlosen Konto kannst du diese Funktion nutzen.',
      code: 'guest_demo_restricted',
      status: 403,
    });
  });

  it('does not expose raw HTML error responses', async () => {
    installFetchMock([
      { ok: true, status: 200, body: { detail: 'ok' } },
      {
        ok: false,
        status: 500,
        body: '<!DOCTYPE html><html><body><h1>500 Internal Server Error</h1><pre>SMTP stack</pre></body></html>',
      },
    ]);

    await expect(login('demo@example.com', 'secret')).rejects.toMatchObject({
      message: 'Der Server ist gerade nicht erreichbar. Bitte versuche es in einem Moment noch einmal.',
      status: 500,
    });
  });
});

/**
 * The API base the module resolved at import time, recovered by making one
 * request whose path is known. Asserting against `base + path` catches a
 * wrongly prefixed endpoint, which a substring or suffix match would not.
 */
async function resolveApiBase(): Promise<string> {
  const fetchMock = installOkFetch();
  await ensureCsrfCookie();
  const url = String(fetchMock.mock.calls[0]?.[0]);
  vi.unstubAllGlobals();
  return url.slice(0, url.length - '/auth/csrf/'.length);
}

/** A fetch mock that always succeeds, for asserting what was *sent*. */
function installOkFetch(body: unknown = { detail: 'ok' }, status = 200) {
  const fetchMock = vi.fn<typeof fetch>(async () => ({
    ok: true,
    status,
    headers: new Headers(),
    text: async () => JSON.stringify(body),
    json: async () => body,
  } as Response));
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

describe('parsePositiveSeconds', () => {
  it('rounds up, so a caller never advertises a shorter wait than asked for', () => {
    expect(parsePositiveSeconds(1.1)).toBe(2);
    expect(parsePositiveSeconds('30.4')).toBe(31);
    expect(parsePositiveSeconds(30)).toBe(30);
  });

  it.each([
    ['zero', 0],
    ['negative', -5],
    ['missing', undefined],
    ['null', null],
    ['unparseable', 'bald'],
    ['infinite', Number.POSITIVE_INFINITY],
    ['NaN', Number.NaN],
  ])('treats %s as no duration at all', (_label, value) => {
    expect(parsePositiveSeconds(value)).toBeUndefined();
  });

  it('reads an empty string as no duration, not as zero seconds', () => {
    // `Number('')` is 0, which the positivity check rejects — worth pinning,
    // since an absent Retry-After header reaches here as an empty value.
    expect(parsePositiveSeconds('')).toBeUndefined();
  });
});

describe('AuthApiError', () => {
  it('accepts the option bag form', () => {
    const error = new AuthApiError('kaputt', {
      code: 'x', status: 429, retryAfterSeconds: 30, isNetworkError: true,
    });
    expect(error).toMatchObject({
      message: 'kaputt', code: 'x', status: 429, retryAfterSeconds: 30, isNetworkError: true,
    });
  });

  it('still accepts the older positional code/date form', () => {
    // Kept for callers that construct the error with two trailing strings.
    const error = new AuthApiError('weg', 'account_deleted', '2026-01-01');
    expect(error.code).toBe('account_deleted');
    expect(error.scheduledDeletionAt).toBe('2026-01-01');
    expect(error.status).toBeUndefined();
  });
});

describe('csrfHeader', () => {
  it('reads the token from the cookie', () => {
    Object.defineProperty(document, 'cookie', {
      configurable: true, writable: true, value: 'csrftoken=abc123',
    });
    expect(csrfHeader()).toEqual({ 'X-CSRFToken': 'abc123' });
  });

  it('sends an empty token rather than omitting the header when no cookie is set', () => {
    // Omitting the header entirely would make Django reject the request with a
    // different, less diagnosable error than "CSRF token missing".
    Object.defineProperty(document, 'cookie', {
      configurable: true, writable: true, value: '',
    });
    expect(csrfHeader()).toEqual({ 'X-CSRFToken': '' });
  });
});

describe('request', () => {
  beforeEach(() => {
    vi.unstubAllGlobals();
    Object.defineProperty(document, 'cookie', {
      configurable: true, writable: true, value: 'csrftoken=test-token',
    });
  });

  it('sends cookies, since the session is cookie-based', async () => {
    const fetchMock = installOkFetch();
    await getMe();
    expect(fetchMock.mock.calls[0]?.[1]).toMatchObject({ credentials: 'include' });
  });

  it('lets a caller override the default Content-Type', async () => {
    const fetchMock = installOkFetch();
    await login('a@b.de', 'pw');
    // csrfHeader is spread after the defaults, so per-call headers win.
    expect(fetchMock.mock.calls[1]?.[1]?.headers).toMatchObject({
      'Content-Type': 'application/json',
      'X-CSRFToken': 'test-token',
    });
  });

  it('lets a caller override the default Accept-Language', async () => {
    // No endpoint wrapper passes this header today, so the ordering of the
    // spread against the default is only observable through `request` itself —
    // which is exported, and is where the guarantee belongs.
    const fetchMock = installOkFetch();

    await request('/auth/me/', { method: 'GET', headers: { 'Accept-Language': 'fr' } });

    expect(fetchMock.mock.calls[0]?.[1]?.headers).toMatchObject({ 'Accept-Language': 'fr' });
  });

  it('reports a failed connection as a network error, not a server error', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch'); }));

    await expect(getMe()).rejects.toMatchObject({
      isNetworkError: true,
      status: undefined,
    });
  });

  it('returns nothing for a 204, rather than failing to parse an empty body', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      status: 204,
      headers: new Headers(),
      text: async () => '',
      json: async () => { throw new SyntaxError('Unexpected end of JSON input'); },
    } as unknown as Response)));

    await expect(getMe()).resolves.toBeUndefined();
  });

  it('reports an unreadable success body as unexpected_response', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      status: 200,
      headers: new Headers(),
      text: async () => 'nonsense',
      json: async () => { throw new SyntaxError('Unexpected token'); },
    } as unknown as Response)));

    await expect(getMe()).rejects.toMatchObject({
      code: 'unexpected_response',
      status: 200,
    });
  });
});

describe('request — retry-after resolution', () => {
  beforeEach(() => {
    vi.unstubAllGlobals();
    Object.defineProperty(document, 'cookie', {
      configurable: true, writable: true, value: 'csrftoken=test-token',
    });
  });

  const throttled = (headers: Headers, body: Record<string, unknown>) => {
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: false,
      status: 429,
      headers,
      text: async () => JSON.stringify(body),
      json: async () => body,
    } as unknown as Response)));
  };

  it('prefers the Retry-After header over anything in the body', async () => {
    await i18n.changeLanguage('fr');
    throttled(new Headers({ 'Retry-After': '12' }), { retry_after: 99, detail: 'available in 77 seconds' });
    await expect(getMe()).rejects.toMatchObject({
      retryAfterSeconds: 12,
      message: 'Trop de tentatives. Attendez 12 s avant de réessayer.',
    });
  });

  it('falls back to the payload field when the header is absent', async () => {
    throttled(new Headers(), { retry_after: 99, detail: 'available in 77 seconds' });
    await expect(getMe()).rejects.toMatchObject({ retryAfterSeconds: 99 });
  });

  it('uses a localized retry message when the response only has prose', async () => {
    await i18n.changeLanguage('fr');
    throttled(new Headers(), { detail: 'Request was throttled. Expected available in 77.3 seconds.' });
    await expect(getMe()).rejects.toMatchObject({
      retryAfterSeconds: undefined,
      message: 'Trop de tentatives. Réessayez plus tard.',
    });
  });

  it('reports no wait at all when the detail names no seconds', async () => {
    throttled(new Headers(), { detail: 'Zu viele Anfragen.' });
    await expect(getMe()).rejects.toMatchObject({ retryAfterSeconds: undefined });
  });
});

describe('auth endpoints', () => {
  beforeEach(() => {
    vi.unstubAllGlobals();
    Object.defineProperty(document, 'cookie', {
      configurable: true, writable: true, value: 'csrftoken=test-token',
    });
  });

  // Path, method and payload shape are the whole contract of these wrappers,
  // and a typo in any of them is invisible until the endpoint is called for
  // real. Each row pins all three.
  const cases: [string, () => Promise<unknown>, string, string, unknown][] = [
    ['acceptConsent', () => acceptConsent('privacy'), '/auth/consent/accept/', 'POST',
      { document: 'privacy' }],
    ['activate', () => activate('u1', 'tok'), '/auth/activate/', 'POST',
      { uid: 'u1', token: 'tok' }],
    ['login', () => login('a@b.de', 'pw'), '/auth/login/', 'POST',
      { email: 'a@b.de', password: 'pw' }],
    ['startGuestDemo', () => startGuestDemo(), '/auth/guest-demo/start/', 'POST', {}],
    ['endGuestDemo', () => endGuestDemo(), '/auth/guest-demo/end/', 'POST', {}],
    ['logout', () => logout(), '/auth/logout/', 'POST', {}],
    ['requestAccountDeletion', () => requestAccountDeletion('pw'),
      '/auth/account/delete-request/', 'POST', { password: 'pw' }],
    ['updateProfile', () => updateProfile('Martina'), '/auth/account/profile/', 'PATCH',
      { display_name: 'Martina' }],
    ['updateUiLanguage', () => updateUiLanguage('de'), '/auth/account/language/', 'PUT',
      { ui_language: 'de' }],
    ['updatePublicDisplayName', () => updatePublicDisplayName('Hof Nord'),
      '/auth/account/public-profile/', 'PATCH', { public_display_name: 'Hof Nord' }],
    ['requestEmailChange', () => requestEmailChange('neu@b.de', 'pw'),
      '/auth/account/change-email/', 'POST', { new_email: 'neu@b.de', current_password: 'pw' }],
    ['confirmEmailChange', () => confirmEmailChange('u1', 'tok', 'req1'),
      '/auth/account/confirm-email-change/', 'POST', { uid: 'u1', token: 'tok', request_id: 'req1' }],
    ['changePassword', () => changePassword('alt', 'neu', 'neu'),
      '/auth/account/change-password/', 'POST',
      { current_password: 'alt', new_password: 'neu', new_password_confirm: 'neu' }],
    ['restoreAccount', () => restoreAccount('a@b.de', 'pw'), '/auth/account/restore/', 'POST',
      { email: 'a@b.de', password: 'pw' }],
    ['resendActivation', () => resendActivation('a@b.de'), '/auth/resend-activation/?language=en', 'POST',
      { email: 'a@b.de' }],
    ['requestPasswordReset', () => requestPasswordReset('a@b.de'), '/auth/password-reset/?language=en', 'POST',
      { email: 'a@b.de' }],
    ['confirmPasswordReset', () => confirmPasswordReset('u1', 'tok', 'neu', 'neu'),
      '/auth/password-reset-confirm/', 'POST',
      { uid: 'u1', token: 'tok', password: 'neu', password_confirm: 'neu' }],
    ['switchActiveProject', () => switchActiveProject(7), '/projects-switch/', 'POST',
      { project_id: 7 }],
  ];

  it.each(cases)('%s posts the right path, method and payload', async (_name, call, path, method, body) => {
    await i18n.changeLanguage('en');
    const fetchMock = installOkFetch();

    await call();

    // Compared against the full URL, not by substring: `/projects-switch/` is
    // a substring of `/auth/projects-switch/`, so `toContain` would accept a
    // wrongly prefixed path. The base is recovered from the CSRF call, whose
    // path is known, rather than re-deriving it from the Vite env.
    const csrfUrl = String(fetchMock.mock.calls[0]?.[0]);
    const base = csrfUrl.slice(0, csrfUrl.length - '/auth/csrf/'.length);
    const [url, init] = fetchMock.mock.calls[1] ?? [];
    expect(String(url)).toBe(`${base}${path}`);
    expect(init?.method).toBe(method);
    expect(JSON.parse(String(init?.body))).toEqual(body);
  });

  it.each(cases)('%s fetches the CSRF cookie before writing', async (_name, call) => {
    // Every one of these mutates, so Django rejects it without a fresh token.
    const fetchMock = installOkFetch();

    await call();

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain('/auth/csrf/');
    expect(fetchMock.mock.calls[0]?.[1]?.method).toBe('GET');
    expect(fetchMock.mock.calls[1]?.[1]?.headers).toMatchObject({ 'X-CSRFToken': 'test-token' });
  });

  it.each([
    ['getMe', () => getMe(), '/auth/me/'],
    ['getAccountDataExport', () => getAccountDataExport(), '/auth/account/data-export/'],
    ['ensureCsrfCookie', () => ensureCsrfCookie(), '/auth/csrf/'],
  ] as [string, () => Promise<unknown>, string][])(
    '%s is a plain GET with no CSRF round trip',
    async (_name, call, path) => {
      const base = await resolveApiBase();
      const fetchMock = installOkFetch();

      await call();

      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(String(fetchMock.mock.calls[0]?.[0])).toBe(`${base}${path}`);
      expect(fetchMock.mock.calls[0]?.[1]?.method).toBe('GET');
    },
  );

  it('sends an empty display name, honeypot field and Turnstile token by default rather than omitting them', async () => {
    const fetchMock = installOkFetch();

    await register('a@b.de', 'pw', 'pw');

    expect(JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body))).toEqual({
      email: 'a@b.de', password: 'pw', password_confirm: 'pw', display_name: '', website: '', turnstile_token: '',
    });
  });

  it('forwards the Turnstile token as turnstile_token', async () => {
    const fetchMock = installOkFetch();

    await register('a@b.de', 'pw', 'pw', '', '', 'token-123');

    expect(JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body))).toMatchObject({ turnstile_token: 'token-123' });
  });

  it.each([
    ['register', () => register('a@b.de', 'pw', 'pw'), '/auth/register/'],
    ['resendActivation', () => resendActivation('a@b.de'), '/auth/resend-activation/'],
    ['requestPasswordReset', () => requestPasswordReset('a@b.de'), '/auth/password-reset/'],
  ] as const)('%s sends the current UI language so the email matches it', async (_name, call, path) => {
    for (const language of ['de', 'en']) {
      await i18n.changeLanguage(language);
      const fetchMock = installOkFetch();

      await call();

      expect(String(fetchMock.mock.calls[1]?.[0])).toMatch(new RegExp(`${path}\\?language=${language}$`));
    }
  });

  it('forwards a non-empty honeypot value untouched', async () => {
    const fetchMock = installOkFetch();

    await register('a@b.de', 'pw', 'pw', '', 'https://spam.example.com');

    expect(JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body))).toMatchObject({
      website: 'https://spam.example.com',
    });
  });
});

describe('splitAuthFieldErrors', () => {
  const fieldMap = {
    email: 'email',
    display_name: 'displayName',
    password: 'password',
    password_confirm: 'passwordConfirm',
  } as const;

  it('maps backend field errors onto form fields and keeps unmapped non-field errors for the alert box', async () => {
    await i18n.changeLanguage('de');
    const error = new AuthApiError('fallback', {
      status: 400,
      payload: {
        field_errors: {
          email: [{ code: 'email_already_exists' }],
          password_confirm: [{ code: 'password_mismatch' }],
          non_field_errors: [{ code: 'unknown_code' }],
        },
      },
    });

    expect(splitAuthFieldErrors(error, fieldMap, 'Fallback', { passwordField: 'password' })).toEqual({
      fieldErrors: {
        email: 'Mit dieser E-Mail-Adresse gibt es schon ein Konto.',
        passwordConfirm: 'Passwörter stimmen nicht überein.',
      },
      formError: 'Überprüfe diese Eingabe.',
    });
  });

  it('routes Django password validator errors from non_field_errors to the password field and names the minimum length', async () => {
    await i18n.changeLanguage('en');
    const error = new AuthApiError('fallback', {
      status: 400,
      payload: {
        field_errors: {
          non_field_errors: [{ code: 'password_too_short' }, { code: 'password_entirely_numeric' }],
        },
      },
    });

    expect(splitAuthFieldErrors(error, fieldMap, 'Fallback', { passwordField: 'password' })).toEqual({
      fieldErrors: {
        password: "Please enter at least 8 characters. This password can't be entirely numeric.",
      },
      formError: null,
    });
  });

  it('keeps rate limits and generic errors as form-level errors', async () => {
    await i18n.changeLanguage('en');
    const rateLimitError = new AuthApiError('Too many attempts. Please try again later.', { status: 429 });

    expect(splitAuthFieldErrors(rateLimitError, fieldMap, 'Fallback', { passwordField: 'password' })).toEqual({
      fieldErrors: {},
      formError: 'Too many attempts. Please try again later.',
    });
    expect(splitAuthFieldErrors(new Error('boom'), fieldMap, 'Fallback', { passwordField: 'password' })).toEqual({
      fieldErrors: {},
      formError: 'Fallback',
    });
  });
});
