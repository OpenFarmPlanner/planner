/**
 * Guards that every supported locale defines exactly the same keys.
 *
 * A key present in one bundle but not the other is a silent bug: i18next
 * falls back to English, so a German user sees an English string with no
 * warning. This test makes that a build failure instead.
 *
 * Plural keys are the one exception: i18next resolves `<key>_<category>`
 * through `Intl.PluralRules`, and the categories differ per language
 * (German/English/Dutch/Swedish: one, other; French/Spanish/Italian/Portuguese: one, many, other). A plural
 * key is therefore compared by its base name, and each language must define
 * every category its own plural rules can select.
 */

import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { SUPPORTED_LANGUAGES } from '../i18n/languages';

const LOCALES_DIR = path.resolve(__dirname, '../i18n/locales');
const REFERENCE_LANGUAGE = 'de';

type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };

/** Flatten a bundle to `dotted.key -> value`, indexing arrays by position. */
function flatten(value: JsonValue, prefix = ''): Map<string, JsonValue> {
  const flat = new Map<string, JsonValue>();
  if (Array.isArray(value)) {
    value.forEach((entry, index) => {
      const key = `${prefix}.${index}`;
      if (entry !== null && typeof entry === 'object') {
        for (const [nested, nestedValue] of flatten(entry, key)) {
          flat.set(nested, nestedValue);
        }
      } else {
        flat.set(key, entry);
      }
    });
    return flat;
  }
  if (value !== null && typeof value === 'object') {
    for (const [key, entry] of Object.entries(value)) {
      const nextPrefix = prefix ? `${prefix}.${key}` : key;
      if (entry !== null && typeof entry === 'object') {
        for (const [nested, nestedValue] of flatten(entry as JsonValue, nextPrefix)) {
          flat.set(nested, nestedValue);
        }
      } else {
        flat.set(nextPrefix, entry as JsonValue);
      }
    }
    return flat;
  }
  flat.set(prefix, value);
  return flat;
}

const PLURAL_SUFFIX = /_(zero|one|two|few|many|other)$/;

/** `a.b_one` → `a.b`; non-plural keys are returned unchanged. */
function pluralBase(key: string): string {
  return key.replace(PLURAL_SUFFIX, '');
}

function isPluralKey(key: string): boolean {
  return PLURAL_SUFFIX.test(key);
}

/**
 * Keys with plural suffixes collapsed onto their base name, so bundles of
 * languages with different plural categories can be compared.
 */
function comparableKeys(bundle: Map<string, JsonValue>): Set<string> {
  return new Set([...bundle.keys()].map((key) => (isPluralKey(key) ? `${pluralBase(key)}_<plural>` : key)));
}

/** Plural categories `Intl.PluralRules` can select for cardinal numbers. */
function requiredPluralCategories(language: string): string[] {
  return [...new Intl.PluralRules(language).resolvedOptions().pluralCategories];
}

function readBundle(language: string, file: string): Map<string, JsonValue> {
  const raw = fs.readFileSync(path.join(LOCALES_DIR, language, file), 'utf8');
  return flatten(JSON.parse(raw) as JsonValue);
}

const namespaceFiles = fs
  .readdirSync(path.join(LOCALES_DIR, REFERENCE_LANGUAGE))
  .filter((file) => file.endsWith('.json'))
  .sort();

const otherLanguages = SUPPORTED_LANGUAGES
  .map((entry) => entry.code)
  .filter((code) => code !== REFERENCE_LANGUAGE);

describe('translation bundle parity', () => {
  it('ships the same namespace files for every language', () => {
    for (const language of otherLanguages) {
      const files = fs
        .readdirSync(path.join(LOCALES_DIR, language))
        .filter((file) => file.endsWith('.json'))
        .sort();
      expect(files, `namespace files for "${language}"`).toEqual(namespaceFiles);
    }
  });

  it.each(namespaceFiles)('%s defines the same keys in every language', (file) => {
    const reference = comparableKeys(readBundle(REFERENCE_LANGUAGE, file));

    for (const language of otherLanguages) {
      const bundle = comparableKeys(readBundle(language, file));
      const missing = [...reference].filter((key) => !bundle.has(key)).sort();
      const extra = [...bundle].filter((key) => !reference.has(key)).sort();

      expect(missing, `keys missing from ${language}/${file}`).toEqual([]);
      expect(extra, `keys in ${language}/${file} but not in ${REFERENCE_LANGUAGE}/${file}`).toEqual([]);
    }
  });

  it.each(namespaceFiles)('%s defines every plural category of each language', (file) => {
    for (const language of SUPPORTED_LANGUAGES.map((entry) => entry.code)) {
      const bundle = readBundle(language, file);
      const pluralBases = new Set([...bundle.keys()].filter(isPluralKey).map(pluralBase));
      const missing = [...pluralBases].flatMap((base) => requiredPluralCategories(language)
        .map((category) => `${base}_${category}`)
        .filter((key) => !bundle.has(key)));

      expect(missing.sort(), `plural forms missing from ${language}/${file}`).toEqual([]);
    }
  });

  it.each(namespaceFiles)('%s has no blank translations', (file) => {
    for (const language of SUPPORTED_LANGUAGES.map((entry) => entry.code)) {
      const blank = [...readBundle(language, file)]
        .filter(([, value]) => typeof value === 'string' && value.trim() === '')
        .map(([key]) => key)
        .sort();
      expect(blank, `blank values in ${language}/${file}`).toEqual([]);
    }
  });

  it.each(namespaceFiles)('%s keeps interpolation placeholders identical across languages', (file) => {
    const reference = readBundle(REFERENCE_LANGUAGE, file);
    // `count` is always passed to a plural key, so a form may use it or spell
    // the number out ("1 Sorte" in German, while French `_one` also covers 0
    // and must interpolate it). How often a sentence repeats the symbol in
    // `unit` is grammar ("5 m² libres sur 10 m²", "5 of 10 m² free").
    const placeholders = (key: string, value: JsonValue): string[] =>
      typeof value === 'string'
        ? [...value.matchAll(/\{\{(\w+)/g)]
          .map((m) => m[1])
          .filter((name, index, names) => name !== 'unit' || names.indexOf(name) === index)
          .filter((name) => !(isPluralKey(key) && name === 'count'))
          .sort()
        : [];

    for (const language of otherLanguages) {
      const bundle = readBundle(language, file);
      for (const [key, value] of reference) {
        const candidates = isPluralKey(key)
          ? [...bundle.keys()].filter((candidate) => pluralBase(candidate) === pluralBase(key))
          : [key];
        for (const candidate of candidates) {
          // A placeholder dropped in translation renders an empty gap; an added
          // one renders literal "{{name}}". Both are visible bugs.
          expect(
            placeholders(candidate, bundle.get(candidate) ?? null),
            `placeholders for ${language}/${file}:${candidate}`,
          ).toEqual(placeholders(key, value));
        }
      }
    }
  });
});

// German capitalizes the third-person pronoun at the beginning of a sentence.
// Exempt those phrases individually so other uses at the same key are checked.
const THIRD_PERSON_PHRASES: Readonly<Record<string, string>> = {
  'common:notesDrawer.camera.noSignal': 'Sie wird möglicherweise von einer anderen App verwendet',
  'crops:import.help.notes.legacy': 'Sie gehören dann zum Namen direkt vor dem Strich.',
  'crops:import.help.notes.keepQuotes': 'Sie sorgen dafür, dass Trennzeichen und Zeilenumbrüche in Notizen erhalten bleiben.',
  'crops:library.translation.sectionGeneralHint': 'Sie gelten für alle Sprachen und werden nicht übersetzt.',
  'crops:library.sync.localInfo': 'Sie werden nicht geteilt und bei Updates der Kulturbibliothek nicht überschrieben.',
  'crops:bulkDelete.errors.writeFailed': 'Sie sind weiterhin im Projekt.',
  'crops:companions.form.varietyReadOnlyEmpty': 'Sie gelten für alle Sorten und werden im Formular von {{name}} bearbeitet.',
  'crops:companions.publishSkipped_other': 'Sie sind freier Text oder Kulturen ohne Kulturart.',
  'crops:plantHealth.publishSkipped': 'Sie bleiben im Projekt erhalten.',
  'help:pages.locations.intro': 'Sie bilden die oberste Ebene deiner Flächenstruktur.',
  'help:pages.cropLibrary.sections.1.points.2': 'Sie werden dann bei Updates aus der Kulturbibliothek nicht überschrieben.',
  'help:pages.plantingPlans.intro': 'Sie erscheinen dann im Jungpflanzenbedarf statt im Saatgutbedarf.',
};

describe('German form of address', () => {
  it.each(namespaceFiles)('%s uses informal address outside legal documents', (file) => {
    const namespace = file.replace(/\.json$/, '');
    const formalAddress = /(?<![\p{L}\p{M}])(?:Sie|Ihnen|Ihr(?:e[nrms]?)?)(?![\p{L}\p{M}])/u;
    const legalDocument = /^legal\.(?:imprint|privacy|terms)(?:\.|$)/;
    const formalKeys = [...readBundle(REFERENCE_LANGUAGE, file)]
      .filter(([key, value]) => {
        if (typeof value !== 'string' || (namespace === 'home' && legalDocument.test(key))) return false;
        const phrase = THIRD_PERSON_PHRASES[`${namespace}:${key}`];
        return formalAddress.test(phrase ? value.replace(phrase, '') : value);
      })
      .map(([key]) => key);
    expect(formalKeys).toEqual([]);
  });
});

describe('size of an area', () => {
  it.each(SUPPORTED_LANGUAGES)('$code writes length before width (#3506)', ({ code }) => {
    const directory = path.join(LOCALES_DIR, code);
    const reversed = fs.readdirSync(directory).filter((file) => file.endsWith('.json'))
      .flatMap((file) => [...flatten(JSON.parse(fs.readFileSync(path.join(directory, file), 'utf8')))])
      .filter(([, text]) => /\{\{\s*width\s*\}\}\s*×\s*\{\{\s*length\s*\}\}/.test(String(text)))
      .map(([key]) => key);
    expect(reversed).toEqual([]);
  });
});
