/**
 * UI-language resolution rules.
 *
 * Covers the contract in docs/i18n.md: browser tags normalise to a supported
 * language, unsupported ones fall back to English, and an explicit choice
 * always beats the browser.
 */

import { afterEach, describe, expect, it } from 'vitest';

import {
  AUTO_LANGUAGE,
  FALLBACK_LANGUAGE,
  LANGUAGE_STORAGE_KEY,
  detectBrowserLanguage,
  getLanguageDisplayName,
  getLanguageLabel,
  normalizeLanguagePreference,
  normalizeLanguageTag,
  readStoredLanguagePreference,
  resolveInitialLanguage,
  resolveLanguage,
  writeStoredLanguagePreference,
} from '../i18n/languages';

function navigatorWith(languages: string[]): Pick<Navigator, 'languages' | 'language'> {
  return { languages, language: languages[0] ?? '' } as Pick<Navigator, 'languages' | 'language'>;
}

afterEach(() => {
  window.localStorage.removeItem(LANGUAGE_STORAGE_KEY);
});

describe('normalizeLanguageTag', () => {
  it('maps every German regional tag to de', () => {
    for (const tag of ['de', 'de-AT', 'de-DE', 'de-CH', 'DE-at', 'de_DE']) {
      expect(normalizeLanguageTag(tag)).toBe('de');
    }
  });

  it('maps every English regional tag to en', () => {
    for (const tag of ['en', 'en-US', 'en-GB', 'EN-au', 'en_GB']) {
      expect(normalizeLanguageTag(tag)).toBe('en');
    }
  });

  it('maps every French regional tag to fr', () => {
    for (const tag of ['fr', 'fr-FR', 'fr-CA', 'fr-CH', 'FR-be', 'fr_FR']) {
      expect(normalizeLanguageTag(tag)).toBe('fr');
    }
  });

  it('maps every Spanish regional tag to es, including Latin American Spanish', () => {
    for (const tag of ['es', 'es-ES', 'es-419', 'es-MX', 'ES-ar', 'es_ES']) {
      expect(normalizeLanguageTag(tag)).toBe('es');
    }
  });

  it('normalizes Italian tags and detects Italian browsers', () => {
    for (const tag of ['it', 'it-IT', 'it-CH', 'IT_it']) expect(normalizeLanguageTag(tag)).toBe('it');
    expect(detectBrowserLanguage(navigatorWith(['it-IT']))).toBe('it');
    expect(normalizeLanguagePreference('it')).toBe('it');
    expect(getLanguageLabel('it')).toBe('Italiano');
  });

  it('maps Portuguese regional tags to the single European Portuguese bundle', () => {
    for (const tag of ['pt', 'pt-PT', 'pt-BR', 'PT_pt']) expect(normalizeLanguageTag(tag)).toBe('pt');
    expect(detectBrowserLanguage(navigatorWith(['pt-BR']))).toBe('pt');
    expect(normalizeLanguagePreference('pt')).toBe('pt');
    expect(getLanguageLabel('pt')).toBe('Português');
  });

  it('maps Swedish regional tags to the single sv-SE bundle', () => {
    for (const tag of ['sv', 'sv-SE', 'sv-FI', 'SV_fi']) expect(normalizeLanguageTag(tag)).toBe('sv');
    expect(detectBrowserLanguage(navigatorWith(['sv-FI']))).toBe('sv');
    expect(normalizeLanguagePreference('sv')).toBe('sv');
    expect(getLanguageLabel('sv')).toBe('Svenska');
  });

  it('maps Dutch regional tags to the single nl-NL bundle', () => {
    for (const tag of ['nl', 'nl-NL', 'nl-BE', 'NL_nl']) expect(normalizeLanguageTag(tag)).toBe('nl');
    expect(detectBrowserLanguage(navigatorWith(['nl-BE']))).toBe('nl');
    expect(normalizeLanguagePreference('nl')).toBe('nl');
    expect(getLanguageLabel('nl')).toBe('Nederlands');
  });

  it('returns null for unsupported and empty tags', () => {
    for (const tag of ['ja', 'ja-JP', 'ko-KR', 'zh-Hans', 'xx', '', '   ', null, undefined]) {
      expect(normalizeLanguageTag(tag)).toBeNull();
    }
  });
});

describe('detectBrowserLanguage', () => {
  it('detects de-AT as German', () => {
    expect(detectBrowserLanguage(navigatorWith(['de-AT']))).toBe('de');
  });

  it('detects en-GB as English', () => {
    expect(detectBrowserLanguage(navigatorWith(['en-GB']))).toBe('en');
  });

  it('detects French and Spanish browsers', () => {
    expect(detectBrowserLanguage(navigatorWith(['fr-CA']))).toBe('fr');
    expect(detectBrowserLanguage(navigatorWith(['es-419']))).toBe('es');
    expect(detectBrowserLanguage(navigatorWith(['es-MX', 'en-US']))).toBe('es');
  });

  it('falls back to English for unsupported browser languages', () => {
    expect(detectBrowserLanguage(navigatorWith(['ja-JP', 'ko-KR']))).toBe(FALLBACK_LANGUAGE);
    expect(detectBrowserLanguage(navigatorWith([]))).toBe(FALLBACK_LANGUAGE);
  });

  it('picks the first supported entry rather than the first entry', () => {
    expect(detectBrowserLanguage(navigatorWith(['ja-JP', 'de-CH', 'en-US']))).toBe('de');
  });
});

describe('resolveLanguage', () => {
  it('lets a stored choice override the browser language', () => {
    expect(resolveLanguage('de', 'en')).toBe('de');
    expect(resolveLanguage('en', 'de')).toBe('en');
  });

  it('follows the browser language for the auto preference', () => {
    expect(resolveLanguage(AUTO_LANGUAGE, 'de')).toBe('de');
    expect(resolveLanguage(null, 'en')).toBe('en');
  });
});

describe('stored preference', () => {
  it('round-trips an explicit choice', () => {
    writeStoredLanguagePreference('de');
    expect(readStoredLanguagePreference()).toBe('de');
  });

  it('round-trips the auto preference', () => {
    writeStoredLanguagePreference(AUTO_LANGUAGE);
    expect(readStoredLanguagePreference()).toBe(AUTO_LANGUAGE);
  });

  it('reports no preference when nothing was ever chosen', () => {
    expect(readStoredLanguagePreference()).toBeNull();
  });

  it('ignores an unsupported stored value instead of trusting it', () => {
    window.localStorage.setItem(LANGUAGE_STORAGE_KEY, 'ja');
    expect(readStoredLanguagePreference()).toBeNull();
  });

  it('survives a reload: the stored choice still wins over the browser language', () => {
    // The suite reports de-DE as the browser language (see setupTests).
    writeStoredLanguagePreference('en');
    expect(resolveInitialLanguage()).toBe('en');
  });

  it('uses the browser language when no choice was made', () => {
    expect(resolveInitialLanguage()).toBe('de');
  });
});

describe('normalizeLanguagePreference', () => {
  it('accepts the supported values', () => {
    expect(normalizeLanguagePreference('de')).toBe('de');
    expect(normalizeLanguagePreference('en')).toBe('en');
    expect(normalizeLanguagePreference('fr')).toBe('fr');
    expect(normalizeLanguagePreference('es')).toBe('es');
    expect(normalizeLanguagePreference(AUTO_LANGUAGE)).toBe(AUTO_LANGUAGE);
  });

  it('treats anything else as auto rather than throwing', () => {
    expect(normalizeLanguagePreference('ja')).toBe(AUTO_LANGUAGE);
    expect(normalizeLanguagePreference(undefined)).toBe(AUTO_LANGUAGE);
  });
});

describe('getLanguageLabel', () => {
  it('names each language in that language, not in the UI language', () => {
    expect(getLanguageLabel('de')).toBe('Deutsch');
    expect(getLanguageLabel('en')).toBe('English (UK)');
    expect(getLanguageLabel('fr')).toBe('Français');
    expect(getLanguageLabel('es')).toBe('Español');
  });
});

describe('getLanguageDisplayName', () => {
  it('names a language in the given display language, not in the language being named', () => {
    expect(getLanguageDisplayName('de', 'en')).toBe('German');
    expect(getLanguageDisplayName('en', 'de')).toBe('Englisch');
  });

  it('names a language in itself when display and named language match', () => {
    expect(getLanguageDisplayName('de', 'de')).toBe('Deutsch');
    expect(getLanguageDisplayName('en', 'en')).toBe('English');
  });

  it('falls back to the raw code for an empty or unrecognized value', () => {
    expect(getLanguageDisplayName(null, 'en')).toBe('');
    expect(getLanguageDisplayName(undefined, 'en')).toBe('');
  });
});
