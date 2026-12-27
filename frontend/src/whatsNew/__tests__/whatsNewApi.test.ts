import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { postHintUpdate, request } = vi.hoisted(() => ({
  postHintUpdate: vi.fn().mockResolvedValue({}),
  request: vi.fn().mockResolvedValue({}),
}));
vi.mock('../../auth/accountHintApi', () => ({ postHintUpdate }));
vi.mock('../../auth/authApi', () => ({ request }));

import i18n from '../../i18n';
import {
  claimWhatsNewSummary,
  readWhatsNewFeed,
  readWhatsNewStatus,
  whatsNewAcceptLanguage,
} from '../whatsNewApi';

const originalLanguages = Object.getOwnPropertyDescriptor(Navigator.prototype, 'languages');
const originalLanguage = Object.getOwnPropertyDescriptor(Navigator.prototype, 'language');

function setBrowserLanguages(languages: string[], language = languages[0] ?? 'en') {
  Object.defineProperty(window.navigator, 'languages', { value: languages, configurable: true });
  Object.defineProperty(window.navigator, 'language', { value: language, configurable: true });
}

describe('whatsNewApi', () => {
  beforeEach(async () => {
    postHintUpdate.mockClear();
    request.mockClear();
    await i18n.changeLanguage('en');
    setBrowserLanguages(['sv-SE', 'en-US'], 'sv-SE');
  });

  afterEach(() => {
    if (originalLanguages) Object.defineProperty(window.navigator, 'languages', originalLanguages);
    if (originalLanguage) Object.defineProperty(window.navigator, 'language', originalLanguage);
  });

  it('combines the active app language first with browser preferred regional languages', () => {
    expect(whatsNewAcceptLanguage('en')).toBe('en, sv-SE, en-US');
    setBrowserLanguages(['sv-FI'], 'sv-FI');
    expect(whatsNewAcceptLanguage('en')).toBe('en, sv-FI');
  });

  it('tells the server this client renders the legal-notice block and sends browser languages', async () => {
    await claimWhatsNewSummary(7);
    expect(postHintUpdate).toHaveBeenCalledWith(
      '/auth/account/whats-new/summary/',
      { account: 7, legal: true, summaries: true },
      { 'Accept-Language': 'en, sv-SE, en-US' },
    );
  });

  it('sends browser preferred languages on status and feed reads', async () => {
    await readWhatsNewStatus(7);
    expect(request).toHaveBeenCalledWith('/auth/account/whats-new/status/?account=7', {
      cache: 'no-store',
      headers: { 'Accept-Language': 'en, sv-SE, en-US' },
    });
    await readWhatsNewFeed(7, 'de');
    expect(request).toHaveBeenCalledWith('/auth/account/whats-new/?account=7&language=de', {
      cache: 'no-store',
      headers: { 'Accept-Language': 'de, sv-SE, en-US' },
    });
  });
});
