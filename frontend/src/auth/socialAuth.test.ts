import { beforeEach, describe, expect, it, vi } from 'vitest';

const getCurrentUiLanguageMock = vi.fn(() => 'de');

vi.mock('../i18n', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../i18n')>();
  return {
    ...actual,
    getCurrentUiLanguage: () => getCurrentUiLanguageMock(),
  };
});

import { startSocialLogin, type SocialProvider } from './socialAuth';

const googleProvider: SocialProvider = {
  id: 'google',
  name: 'Google',
  login_url: '/api/auth/social/google/login/',
};

const microsoftProvider: SocialProvider = {
  id: 'microsoft',
  name: 'Microsoft',
  login_url: '/api/auth/social/microsoft/login/',
};

function stubFetch(): void {
  vi.stubGlobal('fetch', vi.fn(async () => ({
    ok: true,
    status: 200,
    headers: new Headers(),
    text: async () => JSON.stringify({ detail: 'ok' }),
    json: async () => ({ detail: 'ok' }),
  } as Response)));
}

function submittedFields(): Record<string, string> {
  const form = document.querySelector('form');
  return Object.fromEntries(
    Array.from(form?.querySelectorAll('input') ?? []).map((input) => [input.name, input.value]),
  );
}

describe('startSocialLogin', () => {
  beforeEach(() => {
    vi.unstubAllGlobals();
    getCurrentUiLanguageMock.mockReset();
    getCurrentUiLanguageMock.mockReturnValue('de');
    document.body.innerHTML = '';
    Object.defineProperty(document, 'cookie', {
      configurable: true,
      value: 'csrftoken=test-token',
      writable: true,
    });
    stubFetch();
  });

  it('submits a CSRF-protected POST form with the active UI language', async () => {
    const submit = vi.fn();
    vi.spyOn(HTMLFormElement.prototype, 'submit').mockImplementation(submit);
    getCurrentUiLanguageMock.mockReturnValue('sv');

    await startSocialLogin(googleProvider);

    const form = document.querySelector('form');
    expect(submit).toHaveBeenCalledTimes(1);
    expect(form?.method.toLowerCase()).toBe('post');
    expect(form?.getAttribute('action')).toBe('/api/auth/social/google/login/');
    expect(submittedFields()).toEqual({
      csrfmiddlewaretoken: 'test-token',
      process: 'login',
      language: 'sv',
    });
  });

  it('sends the active UI language for Microsoft login too', async () => {
    vi.spyOn(HTMLFormElement.prototype, 'submit').mockImplementation(vi.fn());
    getCurrentUiLanguageMock.mockReturnValue('fr');

    await startSocialLogin(microsoftProvider);

    expect(submittedFields()).toEqual({
      csrfmiddlewaretoken: 'test-token',
      process: 'login',
      language: 'fr',
    });
  });

  it('starts the connect process without sending a language field', async () => {
    vi.spyOn(HTMLFormElement.prototype, 'submit').mockImplementation(vi.fn());
    getCurrentUiLanguageMock.mockReturnValue('sv');

    await startSocialLogin(googleProvider, { process: 'connect' });

    expect(submittedFields()).toEqual({
      csrfmiddlewaretoken: 'test-token',
      process: 'connect',
    });
    expect(getCurrentUiLanguageMock).not.toHaveBeenCalled();
  });
});
