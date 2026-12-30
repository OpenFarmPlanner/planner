/**
 * Texts that name a metric unit are wrong in a project with US customary units
 * (#3231, docs/units.md). A new text takes the unit symbol as a placeholder,
 * filled from `measurementUnitKey`; `ALLOWED` names the few exceptions.
 */

import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { SUPPORTED_LANGUAGES } from '../i18n/languages';

const LOCALES_DIR = path.resolve(__dirname, '../i18n/locales');

// Unit symbols are the same in every language. A bare "g" or "m" only counts
// after a number or placeholder, in parentheses or as part of a rate.
const METRIC_UNIT = new RegExp([
  '°C|m²',
  '(?<![\\p{L}\\p{N}{.])(?:kg|cm|mm)(?![\\p{L}\\p{N}}])',
  '(?<=[\\p{N}}]\\s?)[gm](?![\\p{L}\\p{N}])',
  '(?<=\\()[gm](?=\\))',
  '(?<![\\p{L}\\p{N}{.])g\\s?/',
  '^[gm]$',
].join('|'), 'u');

// The symbols themselves, column names of files (always metric), and the
// thousand kernel weight, which stays in grams. `previewMetres` is shown in
// metric projects only (Swedish says "radmeter"); its twin is `previewFeet`.
// Files are always metric: the headings of the table export and of the diameter
// column in the project export, and the help on the yield column of a crop import.
const ALLOWED = /^common:units\.|^common:tableExport\.(?:unitWeight|measured|estimated)$|^fields:individualPlants\.canopy$|^crops:import\.help\.quantities\.yield$|^plantingPlans:rows\.previewMetres$|^crops:export\.columns\.|^projectInvitations:tabular\.|thousandKernelWeight|thousand_kernel_weight|tkw/i;

function collectTexts(value: unknown, key: string, texts: Map<string, string>): void {
  if (typeof value === 'string') {
    texts.set(key, value);
  } else if (value !== null && typeof value === 'object') {
    for (const [name, entry] of Object.entries(value)) {
      collectTexts(entry, key.endsWith(':') ? `${key}${name}` : `${key}.${name}`, texts);
    }
  }
}

function keysWithMetricUnit(): string[] {
  const found = new Set<string>();
  for (const { code } of SUPPORTED_LANGUAGES) {
    const directory = path.join(LOCALES_DIR, code);
    for (const file of fs.readdirSync(directory).filter((name) => name.endsWith('.json'))) {
      const texts = new Map<string, string>();
      collectTexts(JSON.parse(fs.readFileSync(path.join(directory, file), 'utf8')), `${path.basename(file, '.json')}:`, texts);
      for (const [key, text] of texts) {
        if (METRIC_UNIT.test(text) && !ALLOWED.test(key)) found.add(key);
      }
    }
  }
  return [...found].sort();
}

describe('fixed metric units in translations', () => {
  it.each(['Area (m²)', '{{value}} m', '10 cm', 'Grams (g)', 'g / m²', 'in kg only', '18 °C', '1 m with Shift'])(
    'recognizes "%s"', (text) => expect(text).toMatch(METRIC_UNIT),
  );

  it.each(['{{m}} rows', 'Programme', 'l’area', '{{kg}}', '5 min', '3 months'])(
    'ignores "%s"', (text) => expect(text).not.toMatch(METRIC_UNIT),
  );

  it('exist only where a metric unit is right in every project', () => {
    expect(keysWithMetricUnit(), 'New text with a fixed metric unit: use a unit placeholder').toEqual([]);
  });
});
