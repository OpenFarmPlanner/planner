import { createInstance } from 'i18next';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  dataCeilingMessage,
  explainGraphicSaveError,
  extractApiErrorMessage,
  isAreaContainmentError,
  isAreaNameTakenError,
  isAreaInputSpacingMissingError,
  isAuthenticationExpiredError,
  isGuestDemoRestrictedError,
  isMaintenanceRefusalError,
  isMissingProjectHeaderError,
  isPlantingDateOutsideSeasonError,
} from '../api/errors';
import { SUPPORTED_LANGUAGES } from '../i18n/languages';
import i18n, { I18N_NAMESPACES, loadLanguages } from '../i18n/config';
import { createMissingKeyHandler, parseMissingKey } from '../i18n/missingTranslation';
import deCommon from '../i18n/locales/de/common.json';
import deHierarchy from '../i18n/locales/de/hierarchy.json';
import dePlantingPlans from '../i18n/locales/de/plantingPlans.json';
import { setActiveUnitSystem } from '../utils/activeUnitSystem';
import { formatCalendarDate } from '../utils/dateFormat';
import { resolveLocaleFromLanguage } from '../utils/numberLocalization';
import type { SaveOperation } from '../api/operatorAlerts';

const fallbackMessage = 'Ein Fehler ist aufgetreten';

type TranslationMap = Record<string, string>;

function createT(translations: TranslationMap) {
  return (key: string) => translations[key] ?? key;
}

function createAxiosError(status: number, data: unknown, validation?: string) {
  return {
    isAxiosError: true,
    response: {
      status,
      data,
      headers: { 'x-save-validation': validation },
    },
  };
}

describe('extractApiErrorMessage', () => {
  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('returns fallback message for non-axios errors', () => {
    const t = createT({});

    const result = extractApiErrorMessage(new Error('boom'), t, fallbackMessage);

    expect(result).toBe(fallbackMessage);
  });

  it('returns fallback message for axios errors with non-400 status', () => {
    const t = createT({});
    const error = createAxiosError(500, { detail: 'Serverfehler' });

    const result = extractApiErrorMessage(error, t, fallbackMessage);

    expect(result).toBe(fallbackMessage);
  });

  it('returns a session-expired message for missing authentication credentials', () => {
    const t = createT({
      'errors.sessionExpired': 'Deine Sitzung ist abgelaufen.',
    });
    const error = createAxiosError(403, {
      detail: 'Authentication credentials were not provided.',
    });

    const result = extractApiErrorMessage(error, t, fallbackMessage);

    expect(result).toBe('Deine Sitzung ist abgelaufen.');
  });

  it('detects stale authenticated sessions', () => {
    expect(isAuthenticationExpiredError(createAxiosError(403, {
      detail: 'Authentication credentials were not provided.',
    }))).toBe(true);
    expect(isAuthenticationExpiredError(createAxiosError(401, {
      detail: 'Not authenticated',
    }))).toBe(true);
    expect(isAuthenticationExpiredError(createAxiosError(403, {
      detail: 'You do not have permission to perform this action.',
    }))).toBe(false);
  });



  it('hides arbitrary 503 detail', () => {
    const t = createT({});

    const error = createAxiosError(503, {
      detail: 'Temporärer Dienstfehler',
    });

    const result = extractApiErrorMessage(error, t, fallbackMessage);

    expect(result).toBe(fallbackMessage);
  });
  it('hides an unresolved string response', () => {
    const t = createT({});
    const error = createAxiosError(400, 'Ungültige Anfrage');

    const result = extractApiErrorMessage(error, t, fallbackMessage);

    expect(result).toBe(fallbackMessage);
  });

  it('formats 400 validation object errors with translated field names', () => {
    const t = createT({
      'fields.name': 'Name',
      'columns.category': 'Kategorie',
      description: 'Beschreibung',
      'validation.required': 'Pflichtfeld',
    });

    const error = createAxiosError(400, {
      name: ['This field is required.'],
      category: ['This field is required.'],
      description: 'This field is required.',
    });

    const result = extractApiErrorMessage(error, t, fallbackMessage);

    expect(result).toBe([
      'Name: Pflichtfeld',
      'Kategorie: Pflichtfeld',
      'Beschreibung: Pflichtfeld',
    ].join('\n'));
  });

  it('maps duplicate crop-name backend errors to user-friendly localized text', () => {
    const t = createT({
      'fields.name': 'Name',
      'crops:validation.cropNameUnique': 'Eine Kultur mit diesem Namen existiert bereits.',
    });

    const error = createAxiosError(400, {
      name: ['A crop with this name already exists.'],
    });

    const result = extractApiErrorMessage(error, t, fallbackMessage);

    expect(result).toBe('Name: Eine Kultur mit diesem Namen existiert bereits.');
  });

  it('maps crop name conflict responses to the crop form hint', () => {
    const t = createT({
      'crops:form.cropNameConflict': 'Diese Kultur existiert bereits in diesem Projekt. Füge stattdessen eine neue Sorte hinzu oder wähle einen anderen Namen.',
    });

    const error = createAxiosError(409, {
      code: 'crop_name_conflict',
      detail: 'A general crop with this name already exists in this project.',
    });

    const result = extractApiErrorMessage(error, t, fallbackMessage);

    expect(result).toBe('Diese Kultur existiert bereits in diesem Projekt. Füge stattdessen eine neue Sorte hinzu oder wähle einen anderen Namen.');
  });

  it.each(SUPPORTED_LANGUAGES.map(({ code }) => code))(
    'localizes the crop and project ceilings in %s (#2379)',
    async language => {
      await loadLanguages([language]);
      const t = i18n.getFixedT(language, 'crops');
      for (const [code, key] of [
        ['project_crop_limit_reached', 'errors.cropLimitReached'],
        ['user_project_limit_reached', 'errors.projectLimitReached'],
      ]) {
        const error = createAxiosError(409, { code, detail: 'English detail', limit: 5 });
        const expected = i18n.getFixedT(language, 'common')(key);
        expect(expected).not.toBe(key);
        expect(dataCeilingMessage(error, t)).toBe(expected);
        expect(extractApiErrorMessage(error, t, fallbackMessage)).toBe(expected);
      }
      expect(dataCeilingMessage(createAxiosError(409, { code: 'crop_name_conflict' }), t)).toBeUndefined();
    },
  );

  it('localizes variety conflicts through the crops namespace and preserves fallback', () => {
    const error = createAxiosError(409, {
      code: 'crop_variety_conflict', detail: 'A crop with this name and variety already exists.',
    });
    expect(extractApiErrorMessage(error, createT({
      'crops:form.duplicateNameVariety': 'Duplicate variety',
    }), fallbackMessage)).toBe('Duplicate variety');
    expect(extractApiErrorMessage(error, createT({}), fallbackMessage)).toBe(fallbackMessage);
  });

  it.each(SUPPORTED_LANGUAGES.map(({ code }) => code))(
    'renders variety conflicts in %s with a real translation function', async (language) => {
      await loadLanguages([language]);
      const t = i18n.getFixedT(language, 'common');
      const expected = i18n.getFixedT(language, 'crops')('form.duplicateNameVariety');
      expect(expected).not.toBe('form.duplicateNameVariety');
      expect(extractApiErrorMessage(createAxiosError(409, {
        code: 'crop_variety_conflict',
      }), t, fallbackMessage)).toBe(expected);
    },
  );

  it.each(SUPPORTED_LANGUAGES.map(({ code }) => code))(
    'names the field of a refused future actual date in %s (#3205)', async (language) => {
      await loadLanguages([language]);
      const t = i18n.getFixedT(language, 'plantingPlans');
      const onFields = vi.fn();
      const error = createAxiosError(400, {
        code: 'validation_error',
        field_errors: { actual_propagation_start_date: [{ code: 'actual_date_in_future' }] },
      });
      const message = t('actualDates.futureDate');
      expect(extractApiErrorMessage(error, t, fallbackMessage, 'update', onFields))
        .toBe(`${t('actualDates.actualLabels.propagation')}: ${message}`);
      expect(onFields).toHaveBeenCalledWith({ actual_propagation_start_date: message });
    },
  );

  it.each(SUPPORTED_LANGUAGES.map(({ code }) => code))(
    'localizes species_invariant_conflict with field label in %s without reporting an incident (#3308)',
    async (language) => {
      await loadLanguages([language]);
      const t = i18n.getFixedT(language, ['crops', 'common']);
      const send = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 204 }));
      const message = t('common:validation.speciesInvariantConflict');
      expect(message).not.toBe('validation.speciesInvariantConflict');
      for (const [field, labelKey] of [
        ['crop_family', 'crops:form.cropFamily'],
        ['nutrient_demand', 'crops:form.nutrientDemand'],
        ['rotation_break_years', 'crops:form.rotationBreakYears'],
      ] as const) {
        const onFields = vi.fn();
        const error = createAxiosError(400, {
          [field]: [
            'This field belongs to the general crop, which already holds a different value. Change it on the general crop instead.',
          ],
          code: 'validation_error',
          field_errors: { [field]: [{ code: 'species_invariant_conflict' }] },
        }, `crop_update ${field}:species_invariant_conflict`);
        expect(extractApiErrorMessage(error, t, fallbackMessage, 'crop_save', onFields))
          .toBe(`${t(labelKey)}: ${message}`);
        expect(onFields).toHaveBeenCalledWith({ [field]: message });
      }
      expect(send).not.toHaveBeenCalled();
    },
  );

  it('localizes a parcel dimension conflict in the growing areas view', async () => {
    await loadLanguages(['fr']);
    const t = i18n.getFixedT('fr', 'hierarchy');
    const error = createAxiosError(409, { code: 'parcel_contains_individual_positions' });
    expect(extractApiErrorMessage(error, t, fallbackMessage)).toBe(
      'Toutes les positions de tronc enregistrées doivent rester dans la parcelle.',
    );
  });

  it.each(SUPPORTED_LANGUAGES.map(({ code }) => code))(
    'identifies invalid supplier URLs from both flat and structured rejections in %s without reporting an incident',
    async (language) => {
      await loadLanguages([language]);
      const t = i18n.getFixedT(language, 'crops');
      const send = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 204 }));
      const message = t('suppliers:invalidUrl');
      const fields: Record<string, string>[] = [];
      const onFields = (messages: Record<string, string>) => { fields.push(messages); };
      for (const [field, labelKey, operation] of [
        ['supplier_product_url', 'form.supplierProductUrl', 'crop_save'],
        ['source_url', 'form.supplierSourceUrl', 'crop_save'],
        ['homepage_url', 'suppliers:homepage', 'supplier_save'],
      ] as const) {
        const expected = `${t(labelKey)}: ${message}`;
        expect(extractApiErrorMessage(createAxiosError(400, {
          [field]: ['Enter a valid URL.'],
        }), t, fallbackMessage, operation, onFields)).toBe(expected);
        expect(fields.at(-1)).toEqual({ [field]: message });
        expect(extractApiErrorMessage(createAxiosError(400, {
          [field]: ['Enter a valid URL.'],
          code: 'validation_error',
          field_errors: { [field]: [{ code: 'invalid' }] },
        }), t, fallbackMessage, operation, onFields)).toBe(expected);
        expect(fields.at(-1)).toEqual({ [field]: message });
      }
      expect(send).not.toHaveBeenCalled();
    },
  );

  it.each(SUPPORTED_LANGUAGES.map(({ code }) => code))(
    'explains length limits from both flat and structured rejections in %s without reporting a known rejection',
    async language => {
      await i18n.changeLanguage(language);
      const t = i18n.getFixedT(language, 'crops');
      const send = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 204 }));
      const fields: Record<string, string>[] = [];
      const onFields = (messages: Record<string, string>) => { fields.push(messages); };
      const limit = ['Ensure this field has no more than 255 characters.'];
      const expectedMax = t('auth:error.messages.maxLength', { count: 255 });
      const expectedLabel = t('form.supplierProductNameLabel');

      for (const error of [
        createAxiosError(400, { supplier_product_name: limit }),
        createAxiosError(400, {
          supplier_product_name: limit,
          code: 'validation_error',
          field_errors: { supplier_product_name: [{ code: 'max_length', limit: 255 }] },
        }),
      ]) {
        const message = extractApiErrorMessage(error, t, fallbackMessage, 'crop_save', onFields);
        expect(message).toBe(`${expectedLabel}: ${expectedMax}`);
        expect(message).toContain('255');
        expect(fields.at(-1)).toEqual({ supplier_product_name: expectedMax });
      }

      const maxWithoutLimit = createAxiosError(400, {
        code: 'validation_error',
        field_errors: { supplier_product_name: [{ code: 'max_length' }] },
      });
      expect(extractApiErrorMessage(maxWithoutLimit, t, fallbackMessage, 'crop_save'))
        .toBe(`${expectedLabel}: ${t('auth:error.messages.tooLong')}`);

      const minWithLimit = createAxiosError(400, {
        code: 'validation_error',
        field_errors: { supplier_product_name: [{ code: 'min_length', limit: 3 }] },
      });
      expect(extractApiErrorMessage(minWithLimit, t, fallbackMessage, 'crop_save'))
        .toBe(`${expectedLabel}: ${t('auth:error.messages.minLength', { count: 3 })}`);

      const minWithoutLimit = createAxiosError(400, {
        code: 'validation_error',
        field_errors: { supplier_product_name: [{ code: 'min_length' }] },
      });
      expect(extractApiErrorMessage(minWithoutLimit, t, fallbackMessage, 'crop_save'))
        .toBe(`${expectedLabel}: ${t('auth:error.messages.tooShort')}`);

      expect(send).not.toHaveBeenCalled();

      const notesLimit = ['Ensure this field has no more than 50000 characters.'];
      for (const operation of ['plan_save', 'area_save', 'grid_save'] as const) {
        expect(extractApiErrorMessage(createAxiosError(400, { notes: notesLimit }), t, fallbackMessage, operation))
          .toContain(t('auth:error.messages.maxLength', { count: 50000 }));
      }
      expect(send).not.toHaveBeenCalled();

      const unknown = createAxiosError(400, { private_field: limit });
      expect(extractApiErrorMessage(unknown, t, fallbackMessage, 'crop_save')).toBe(t('common:errors.unresolvedSave'));
      expect(send).toHaveBeenCalledTimes(1);
      expect(JSON.parse(String(send.mock.calls[0][1]?.body))).toEqual({
        category: 'unknown_field', operation: 'crop_save', field: 'unknown', code: 'unknown', status: 400, locale: language,
      });
    },
  );

  it.each(SUPPORTED_LANGUAGES.map(({ code }) => code))(
    'localizes expected_yield and thousand_kernel_weight_g decimal limits in %s without reporting an incident',
    async language => {
      await loadLanguages([language]);
      const t = i18n.getFixedT(language, ['crops', 'common']);
      const send = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 204 }));
      const fields: Record<string, string>[] = [];
      const onFields = (messages: Record<string, string>) => { fields.push(messages); };
      const expectedTooLarge = t('common:validation.numberTooLarge');

      for (const [field, labelKey, maxWholeDigits, maxDecimalPlaces, maxDigits] of [
        ['expected_yield', 'crops:form.expectedYield', 8, 3, 11],
        ['thousand_kernel_weight_g', 'crops:form.thousandKernelWeightLabel', 4, 2, 6],
      ] as const) {
        const label = t(labelKey);
        const expectedDecimal = t('common:validation.maxDecimalPlaces', { limit: maxDecimalPlaces });
        const flatDecimal = [`Ensure that there are no more than ${maxDecimalPlaces} decimal places.`];
        const flatWhole = [`Ensure that there are no more than ${maxWholeDigits} digits before the decimal point.`];

        for (const error of [
          createAxiosError(400, {
            [field]: flatDecimal,
            code: 'validation_error',
            field_errors: { [field]: [{ code: 'max_decimal_places', limit: maxDecimalPlaces }] },
          }, `crop_update ${field}:max_decimal_places`),
          createAxiosError(400, { [field]: flatDecimal }),
        ]) {
          expect(extractApiErrorMessage(error, t, fallbackMessage, 'crop_save', onFields))
            .toBe(`${label}: ${expectedDecimal}`);
          expect(fields.at(-1)).toEqual({ [field]: expectedDecimal });
        }

        for (const error of [
          createAxiosError(400, {
            [field]: flatWhole,
            code: 'validation_error',
            field_errors: { [field]: [{ code: 'max_whole_digits' }] },
          }, `crop_update ${field}:max_whole_digits`),
          createAxiosError(400, {
            [field]: [`Ensure that there are no more than ${maxDigits} digits in total.`],
            code: 'validation_error',
            field_errors: { [field]: [{ code: 'max_digits' }] },
          }, `crop_update ${field}:max_digits`),
          createAxiosError(400, { [field]: flatWhole }),
        ]) {
          expect(extractApiErrorMessage(error, t, fallbackMessage, 'crop_save', onFields))
            .toBe(`${label}: ${expectedTooLarge}`);
          expect(fields.at(-1)).toEqual({ [field]: expectedTooLarge });
        }
      }
      expect(send).not.toHaveBeenCalled();
    },
  );

  it.each(SUPPORTED_LANGUAGES.map(({ code }) => code))(
    'localizes supplier-offer germination_rate, packaging_sizes and currency 400 responses in %s without reporting an incident',
    async language => {
      await loadLanguages([language]);
      const t = i18n.getFixedT(language, ['crops', 'common']);
      const send = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 204 }));
      const fields: Record<string, string>[] = [];
      const onFields = (messages: Record<string, string>) => { fields.push(messages); };

      const cases: Array<[string, string, string, string]> = [
        ['germination_rate', 'Enter a percentage from 0 to 100.', 'crops:form.germinationRate', 'crops:form.germinationRateError'],
        ['packaging_sizes', 'A priced package must have a unique positive size and unit.', 'crops:form.packageSizesGroup', 'crops:form.offerPricedPackageSizeInvalid'],
        ['packaging_sizes', 'Enter a non-negative package price with at most four decimal places.', 'crops:form.packageSizesGroup', 'crops:form.offerPackagePriceInvalid'],
        ['package_currency', 'Select a valid currency.', 'crops:form.offerCurrency', 'crops:form.offerCurrencyRequired'],
      ];

      for (const [field, rawMessage, labelKey, expectedKey] of cases) {
        const expectedLabel = t(labelKey);
        const expectedMessage = t(expectedKey);
        const error = createAxiosError(400, { [field]: [rawMessage] });
        expect(extractApiErrorMessage(error, t, fallbackMessage, 'crop_save', onFields))
          .toBe(`${expectedLabel}: ${expectedMessage}`);
        expect(fields.at(-1)).toEqual({ [field]: expectedMessage });
      }
      expect(send).not.toHaveBeenCalled();
    },
  );

  it.each(SUPPORTED_LANGUAGES.map(({ code }) => code))(
    'localizes the growing-area containment and overflow rejections in %s', async language => {
      await loadLanguages([language]);
      const t = i18n.getFixedT(language, 'hierarchy');
      const limit = '11200.0';
      const formatted = new Intl.NumberFormat(resolveLocaleFromLanguage(language)).format(Number(limit));
      for (const [code, key] of [
        ['bed_larger_than_parcel', 'validation.bedLargerThanParcel'],
        ['parcel_larger_than_location', 'validation.parcelLargerThanLocation'],
      ]) {
        const error = createAxiosError(400, {
          code: 'validation_error',
          field_errors: { area_sqm: [{ code, limit }] },
          area_sqm: ['raw backend text'],
        });
        const message = extractApiErrorMessage(error, t, fallbackMessage, 'area_save');
        expect(message).toBe(t(key, { limit: formatted, unit: 'm²' }));
        expect(message).toContain(formatted);
        expect(message).not.toContain('{{');
        expect(isAreaContainmentError(error)).toBe(true);
      }
      const overflow = createAxiosError(400, {
        code: 'validation_error', field_errors: { area_sqm: [{ code: 'area_too_large', limit: '999999999.9' }] },
      });
      expect(extractApiErrorMessage(overflow, t, fallbackMessage, 'area_save')).toBe(t('validation.areaTooLarge'));
      expect(isAreaContainmentError(overflow)).toBe(false);
    },
  );

  it('names limits in the units of the active project (#3231)', async () => {
    await loadLanguages(['en']);
    const t = i18n.getFixedT('en', ['hierarchy', 'common']);
    const message = (field: string, code: string, limit: string) => extractApiErrorMessage(
      createAxiosError(400, { code: 'validation_error', field_errors: { [field]: [{ code, limit }] }, [field]: ['raw'] }),
      t, fallbackMessage, 'area_save',
    );
    expect(message('area_sqm', 'bed_larger_than_parcel', '23.2257600000')).toMatch(/23\.226 m²/);
    setActiveUnitSystem('us_customary');
    try {
      expect(message('area_sqm', 'bed_larger_than_parcel', '23.2257600000')).toMatch(/250 ft²/);
      // Rounded inward: 0.1 ft² would be less than the minimum.
      expect(message('area_usage_sqm', 'min_value', '0.01')).toMatch(/ft².*0\.11/);
      expect(message('area_usage_sqm', 'min_value', '0.01')).not.toMatch(/m²|\{\{/);
    } finally {
      setActiveUnitSystem('metric');
    }
  });

  it.each(SUPPORTED_LANGUAGES.map(({ code }) => code))(
    'localizes a taken parcel or bed name without reporting an incident in %s', async language => {
      await loadLanguages([language]);
      const send = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 204 }));
      for (const namespaces of [['hierarchy'], ['hierarchy', 'locations', 'common', 'fields']]) {
        const t = i18n.getFixedT(language, namespaces);
        for (const [code, key] of [
          ['field_name_taken', 'validation.duplicateFieldName'],
          ['bed_name_taken', 'validation.duplicateBedName'],
        ]) {
          const error = createAxiosError(400, {
            name: ['raw backend text'], code: 'validation_error', field_errors: { name: [{ code }] },
          });
          const onFields = vi.fn();
          expect(extractApiErrorMessage(error, t, fallbackMessage, 'area_save', onFields)).toBe(t(key));
          expect(onFields).toHaveBeenCalledWith({ name: t(key) });
          expect(isAreaNameTakenError(error)).toBe(true);
        }
      }
      expect(send).not.toHaveBeenCalled();
      send.mockRestore();
    },
  );

  it.each(SUPPORTED_LANGUAGES.map(({ code }) => code))(
    'explains a bulk bed series with a taken name without reporting an incident in %s', async language => {
      await loadLanguages([language]);
      const send = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 204 }));
      const t = i18n.getFixedT(language, 'hierarchy');
      // The duplicate check names the taken beds; the database constraint does not.
      for (const takenNames of [['Beet 2'], undefined]) {
        const error = createAxiosError(400, {
          beds: ['raw backend text'], taken_names: takenNames, code: 'validation_error',
          field_errors: { beds: [{ code: 'bed_name_taken' }], ...(takenNames ? { taken_names: takenNames } : {}) },
        });
        expect(explainGraphicSaveError(error, t, { fallback: fallbackMessage, operation: 'area_save' }).message)
          .toBe(t('validation.duplicateBedName'));
        expect(isAreaNameTakenError(error)).toBe(true);
      }
      expect(send).not.toHaveBeenCalled();
      send.mockRestore();
    },
  );

  it('does not treat other name rejections as a taken name', () => {
    expect(isAreaNameTakenError(createAxiosError(400, { field_errors: { name: [{ code: 'blank' }] } }))).toBe(false);
    expect(isAreaNameTakenError(new Error('boom'))).toBe(false);
  });

  it('recognises a planting date rejected by the season only', () => {
    const outside = createAxiosError(400, {
      code: 'validation_error',
      field_errors: { planting_date: [{ code: 'planting_date_outside_season', start: '2026-01-01', end: '2026-12-31' }] },
    });
    expect(isPlantingDateOutsideSeasonError(outside)).toBe(true);
    expect(isPlantingDateOutsideSeasonError(createAxiosError(400, { field_errors: { planting_date: [{ code: 'invalid' }] } }))).toBe(false);
    expect(isPlantingDateOutsideSeasonError(createAxiosError(400, { field_errors: { crop: [{ code: 'planting_date_outside_season' }] } }))).toBe(false);
    expect(isPlantingDateOutsideSeasonError(createAxiosError(500, {
      field_errors: { planting_date: [{ code: 'planting_date_outside_season' }] },
    }))).toBe(false);
    expect(isPlantingDateOutsideSeasonError(new Error('boom'))).toBe(false);
  });

  it('does not treat other rejections as an area containment error', () => {
    expect(isAreaContainmentError(new Error('boom'))).toBe(false);
    expect(isAreaContainmentError(createAxiosError(400, { field_errors: { name: [{ code: 'blank' }] } }))).toBe(false);
    expect(isAreaContainmentError(createAxiosError(500, {
      field_errors: { area_sqm: [{ code: 'bed_larger_than_parcel' }] },
    }))).toBe(false);
  });

  it('maps duplicate supplier-data backend codes to localized text', () => {
    const t = createT({
      'fields.supplier_id': 'Lieferant',
      'errors.supplierDataDuplicate': 'Für diesen Lieferanten sind bereits Daten für diese Kultur vorhanden.',
    });

    const error = createAxiosError(400, {
      supplier_id: ['supplier_data_duplicate'],
    });

    const result = extractApiErrorMessage(error, t, fallbackMessage);

    expect(result).toBe('Lieferant: Für diesen Lieferanten sind bereits Daten für diese Kultur vorhanden.');
  });

  it('keeps old duplicate supplier-data backend messages localized', () => {
    const t = createT({
      'fields.supplier_id': 'Lieferant',
      'errors.supplierDataDuplicate': 'Für diesen Lieferanten sind bereits Daten für diese Kultur vorhanden.',
    });

    const error = createAxiosError(400, {
      supplier_id: ['Supplier data for this crop already exists.'],
    });

    const result = extractApiErrorMessage(error, t, fallbackMessage);

    expect(result).toBe('Lieferant: Für diesen Lieferanten sind bereits Daten für diese Kultur vorhanden.');
  });



  it('never renders the api_error_response envelope as field errors', () => {
    // Regression: `detail` was looked up as a bare key and resolved to a
    // namespace section, so i18next's "key 'detail (de)' returned an object
    // instead of string" warning text reached the snackbar.
    const t = (key: string, options?: Record<string, unknown>) => {
      if (key === 'detail' || key === 'code' || key === 'checks') {
        return (options?.returnObjects ? { title: 'Details' } : `key '${key} (de)' returned an object instead of string.`) as string;
      }
      return key;
    };
    const error = createAxiosError(400, {
      code: 'public_crop_publishing_checks_failed',
      detail: 'Public crop publishing checks failed.',
      checks: { can_publish: false, blocking_reasons: ['missing_crop_species'] },
    });

    const result = extractApiErrorMessage(error, t, fallbackMessage);

    expect(result).toBe(fallbackMessage);
  });

  it('localizes a known code of the api_error_response envelope', () => {
    const t = createT({
      'errors.supplierDataDuplicate': 'Für diesen Lieferanten sind bereits Daten für diese Kultur vorhanden.',
    });
    const error = createAxiosError(400, {
      code: 'supplier_data_duplicate',
      detail: 'Supplier data for this crop already exists.',
    });

    expect(extractApiErrorMessage(error, t, fallbackMessage))
      .toBe('Für diesen Lieferanten sind bereits Daten für diese Kultur vorhanden.');
  });

  it('does not show a bare DRF detail as a field error', () => {
    const error = createAxiosError(400, { detail: 'JSON parse error - Expecting value' });

    expect(extractApiErrorMessage(error, createT({}), fallbackMessage)).toBe(fallbackMessage);
  });

  it('skips a field label key that resolves to a translation section', () => {
    const t = (key: string, options?: Record<string, unknown>) => {
      if (key !== 'library') return key;
      return (options?.returnObjects ? { title: 'Bibliothek' } : "key 'library (de)' returned an object instead of string.") as string;
    };
    const error = createAxiosError(400, { library: ['Ist ungültig'] });

    expect(extractApiErrorMessage(error, t, fallbackMessage)).toBe(fallbackMessage);
  });

  it('returns fallback when 400 object has no string or array messages', () => {
    const t = createT({});
    const error = createAxiosError(400, {
      amount: 123,
      active: false,
    });

    const result = extractApiErrorMessage(error, t, fallbackMessage);

    expect(result).toBe(fallbackMessage);
  });

  it('hides an unresolved backend message', () => {
    const t = createT({
      'messages.error': '',
      'common:errorFieldLabels.non_field_errors': 'Fehler',
    });

    const error = createAxiosError(400, {
      non_field_errors: ['Unbekannter Validierungsfehler'],
    });

    const result = extractApiErrorMessage(error, t, fallbackMessage);

    expect(result).toBe(fallbackMessage);
  });
  it('hides unknown fields and arbitrary non-field errors', () => {
    const t = createT({
      'messages.error': 'Allgemeiner Fehler',
      'common:errorFieldLabels.non_field_errors': 'Fehler',
    });

    const error = createAxiosError(400, {
      non_field_errors: ['Kombination ist nicht erlaubt'],
      unknown_field: ['Ungültiger Wert'],
    });

    const result = extractApiErrorMessage(error, t, fallbackMessage);

    expect(result).toBe(fallbackMessage);
  });

  it('translates the fallback labels for known backend fields', () => {
    const t = createT({
      'common:errorFieldLabels.area_usage_sqm': 'Fläche (m²)',
      'common:errorFieldLabels.planting_date': 'Pflanzdatum',
      'validation.required': 'Pflichtfeld',
    });
    const error = createAxiosError(400, {
      area_usage_sqm: ['This field is required.'],
      planting_date: ['This field is required.'],
    });

    const result = extractApiErrorMessage(error, t, fallbackMessage);

    expect(result).toBe([
      'Fläche (m²): Pflichtfeld',
      'Pflanzdatum: Pflichtfeld',
    ].join('\n'));
  });

  it('localizes planting plan area input validation errors', () => {
    const t = createT({
      'common:validation.areaInputPositive': 'Der Wert muss größer als 0 sein.',
      'common:validation.areaInputPlantsSpacingMissing': 'Für diese Kultur fehlen gültige Pflanzabstände. Die Fläche kann nicht aus der Pflanzenanzahl berechnet werden.',
      'common:errorFieldLabels.area_input_value': 'Fläche',
      'common:errorFieldLabels.area_input_unit': 'Flächeneingabe',
    });
    const error = createAxiosError(400, {
      area_input_value: ['Area input value must be greater than 0.'],
      area_input_unit: ['Crop spacing data is missing or invalid. Cannot calculate area from plant count.'],
    });

    const result = extractApiErrorMessage(error, t, fallbackMessage);

    expect(result).toBe([
      'Fläche: Der Wert muss größer als 0 sein.',
      'Flächeneingabe: Für diese Kultur fehlen gültige Pflanzabstände. Die Fläche kann nicht aus der Pflanzenanzahl berechnet werden.',
    ].join('\n'));
  });

  it('localizes the missing-spacing error with a page-namespace t (planting plans)', () => {
    // Regression: the planting-plans page resolves keys in its own namespace,
    // which left this message in English on the mobile dialog.
    const t = i18n.getFixedT('de', ['plantingPlans', 'common']) as (key: string) => string;
    const error = createAxiosError(400, {
      area_input_unit: ['Crop spacing data is missing or invalid. Cannot calculate area from plant count.'],
    });

    expect(extractApiErrorMessage(error, t, fallbackMessage)).toBe(
      'Flächeneingabe: Für diese Kultur fehlen Pflanz- oder Reihenabstand. '
      + 'Wir können die Fläche daher nicht aus der Pflanzenanzahl berechnen.',
    );
  });

  it.each(SUPPORTED_LANGUAGES.map(({ code }) => code))('protects unresolved and known nested validation in %s', async language => {
    await i18n.changeLanguage(language);
    const t = i18n.getFixedT(language, ['crops', 'common']);
    const integerMessage = i18n.getResource(language, 'common', 'validation.integer');
    const unresolvedSaveMessage = i18n.getResource(language, 'common', 'errors.unresolvedSave');
    const unresolvedActionMessage = i18n.getResource(language, 'common', 'errors.unresolvedAction');
    expect(integerMessage).toEqual(expect.stringMatching(/\S/));
    expect(unresolvedSaveMessage).toEqual(expect.stringMatching(/\S/));
    expect(unresolvedActionMessage).toEqual(expect.stringMatching(/\S/));
    const send = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 204 }));
    const required = createAxiosError(400, { field_errors: { rotation_break_years: [{ code: 'invalid_integer' }] }, code: 'validation_error' });
    expect(extractApiErrorMessage(required, t, fallbackMessage, 'crop_save')).toContain(integerMessage);
    expect(send).not.toHaveBeenCalled();
    const regression = createAxiosError(400, { rotation_break_years: ['A valid integer is required.'] });
    expect(extractApiErrorMessage(regression, t, fallbackMessage, 'crop_save')).toBe(unresolvedSaveMessage);
    expect(JSON.parse(String(send.mock.calls[0][1]?.body))).toMatchObject({
      category: 'unknown_message', operation: 'crop_save', field: 'rotation_break_years', code: 'invalid_integer', status: 400, locale: language,
    });
    extractApiErrorMessage(regression, t, fallbackMessage, 'crop_save');
    expect(send).toHaveBeenCalledTimes(1);
    const nested = createAxiosError(400, { offers: [{ private_field: ['private user input'] }] });
    expect(extractApiErrorMessage(nested, t, fallbackMessage)).toBe(unresolvedActionMessage);
    expect(JSON.parse(String(send.mock.calls[1][1]?.body))).toMatchObject({ category: 'unknown_field', field: 'unknown' });
    expect(JSON.stringify(send.mock.calls)).not.toContain('private');
  });

  it.each(SUPPORTED_LANGUAGES.map(({ code }) => code))(
    'names the field and the limit of a too-long note or text in %s (#1252)', async (language) => {
      await loadLanguages([language]);
      const send = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 204 }));
      const cases: [string[], SaveOperation, string, number][] = [
        [['hierarchy', 'locations', 'common', 'fields'], 'area_save', 'notes', 50000],
        [['hierarchy', 'locations', 'common', 'fields'], 'area_save', 'address', 10000],
        [['hierarchy', 'locations', 'common', 'fields'], 'area_save', 'description', 10000],
        [['hierarchy', 'locations', 'common', 'fields'], 'area_save', 'soil_description', 10000],
        [['hierarchy', 'locations', 'common', 'fields'], 'area_save', 'wind_exposure', 10000],
        [['hierarchy', 'locations', 'common', 'fields'], 'area_save', 'water_supply', 10000],
        [['crops', 'common'], 'crop_save', 'notes', 50000],
        [['crops', 'common'], 'crop_save', 'pests_diseases', 10000],
        [['crops', 'common'], 'crop_save', 'germination_pretreatment', 10000],
        [['plantingPlans', 'common'], 'plan_save', 'notes', 50000],
      ];
      for (const [namespaces, operation, field, limit] of cases) {
        const t = i18n.getFixedT(language, namespaces);
        const fields: Record<string, string>[] = [];
        const rejected = createAxiosError(400, {
          [field]: [`Ensure this field has no more than ${limit} characters.`],
          code: 'validation_error',
          field_errors: { [field]: [{ code: 'max_length', limit }] },
        });
        const expected = t('auth:error.messages.maxLength', { count: limit });

        const message = extractApiErrorMessage(rejected, t, fallbackMessage, operation, (m) => { fields.push(m); });

        expect(message, `${operation} ${field}`).toMatch(new RegExp(`: ${expected.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`));
        expect(fields.at(-1)).toEqual({ [field]: expected });
      }
      expect(send).not.toHaveBeenCalled();
    },
  );

  it.each(SUPPORTED_LANGUAGES.map(({ code }) => code))(
    'localizes the reasons a planting-plan save is rejected in %s', async (language) => {
      await loadLanguages([language]);
      const t = i18n.getFixedT(language, 'plantingPlans');
      const send = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 204 }));
      const rejected = (field: string, entry: Record<string, unknown>) => createAxiosError(400, {
        [field]: ['English text for API clients.'], code: 'validation_error', field_errors: { [field]: [entry] },
      });
      const fields: Record<string, string>[] = [];
      const onFields = (messages: Record<string, string>) => { fields.push(messages); };
      const cases: [Record<string, unknown>, string, string][] = [
        [{ code: 'planting_date_outside_season', start: '2025-09-01', end: '2026-08-31' }, 'planting_date',
          t('validation.plantingDateOutsideSeason', {
            start: formatCalendarDate('2025-09-01', { language }), end: formatCalendarDate('2026-08-31', { language }),
          })],
        [{ code: 'productive_lifespan_missing' }, 'crop',
          `${t('columns.crop')}: ${t('validation.productiveLifespanMissing')}`],
        [{ code: 'clearing_before_planting' }, 'clearing_date',
          `${t('common:errorFieldLabels.clearing_date')}: ${t('perennial.invalidDate')}`],
        [{ code: 'does_not_exist' }, 'crop', `${t('columns.crop')}: ${t('common:validation.relatedMissing')}`],
        [{ code: 'does_not_exist' }, 'bed', `${t('columns.bed')}: ${t('common:validation.relatedMissing')}`],
        [{ code: 'project_mismatch' }, 'season',
          `${t('common:errorFieldLabels.season')}: ${t('common:validation.notInProject')}`],
        [{ code: 'min_value', limit: 1 }, 'row_count',
          `${t('common:errorFieldLabels.row_count')}: ${t('common:validation.minValue', { limit: 1 })}`],
        [{ code: 'actual_harvest_before_planting' }, 'actual_harvest_start_date',
          t('actualDates.harvestErrors.occupancy')],
        [{ code: 'occupancy_after_recorded_harvest' }, 'actual_sowing_date',
          t('actualDates.harvestErrors.afterRecordedHarvest')],
        [{ code: 'occupancy_after_recorded_harvest' }, 'planting_date',
          t('actualDates.harvestErrors.afterRecordedHarvest')],
      ];
      for (const [entry, field, expected] of cases) {
        expect(expected).not.toMatch(/validation\.|perennial\.|errorFieldLabels|\{\{/);
        expect(extractApiErrorMessage(rejected(field, entry), t, fallbackMessage, 'grid_save', onFields)).toBe(expected);
        expect(fields.at(-1)).toEqual({ [field]: expected.split(': ').at(-1) });
      }
      expect(send).not.toHaveBeenCalled();
      const unknown = rejected('notes', { code: 'not_yet_known' });
      expect(extractApiErrorMessage(unknown, t, fallbackMessage, 'grid_save')).toBe(t('common:errors.unresolvedSave'));
      expect(send).toHaveBeenCalledTimes(1);
    },
  );

  it.each(SUPPORTED_LANGUAGES.map(({ code }) => code))(
    'localizes a crop species merged or replaced meanwhile in %s without sending an incident (#2762)',
    async (language) => {
      await loadLanguages([language]);
      const t = i18n.getFixedT(language, ['crops', 'common']);
      const send = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 204 }));
      const fields: Record<string, string>[] = [];
      const rejected = createAxiosError(400, {
        crop_species: ['English text for API clients.'],
        code: 'validation_error',
        field_errors: { crop_species: [{ code: 'crop_species_retired' }] },
      }, 'crop_create crop_species:crop_species_retired');
      const expected = t('form.cropSpeciesRetired');
      expect(expected).not.toMatch(/^form\./);

      expect(extractApiErrorMessage(rejected, t, fallbackMessage, 'crop_save', (messages) => {
        fields.push(messages);
      })).toBe(expected);
      expect(fields.at(-1)).toEqual({ crop_species: expected });
      expect(send).not.toHaveBeenCalled();
    },
  );

  it.each(SUPPORTED_LANGUAGES.map(({ code }) => code))(
    'localizes rejected crop seed-rate values and units in %s without sending an incident', async (language) => {
      await loadLanguages([language]);
      const t = i18n.getFixedT(language, ['crops', 'common']);
      const send = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 204 }));
      const rejected = (field: string, code: string) => createAxiosError(400, {
        [field]: ['English text for API clients.'],
        code: 'validation_error',
        field_errors: { [field]: [{ code }] },
      }, `crop_update ${field}:${code}`);
      const fields: Record<string, string>[] = [];
      const onFields = (messages: Record<string, string>) => { fields.push(messages); };
      const cases: [string, string, string, string][] = [
        ['seed_rate_pre_cultivation_unit', 'seed_rate_unit_required', 'form.seedRatePreCultivationUnit', 'form.seedRateUnitRequired'],
        ['seed_rate_direct_unit', 'seed_rate_unit_required', 'form.seedRateDirectUnit', 'form.seedRateUnitRequired'],
        ['seed_rate_pre_cultivation_value', 'seed_rate_value_positive', 'form.seedRatePreCultivationValue', 'form.seedRateValueRequired'],
        ['seed_rate_direct_value', 'seed_rate_value_positive', 'form.seedRateDirectValue', 'form.seedRateValueRequired'],
        ['seed_rate_pre_cultivation_unit', 'seed_rate_unit_unsupported', 'form.seedRatePreCultivationUnit', 'form.seedRateUnitUnsupported'],
        ['seed_rate_direct_unit', 'seed_rate_unit_unsupported', 'form.seedRateDirectUnit', 'form.seedRateUnitUnsupported'],
        ['seed_rate_unit', 'seed_rate_unit_unsupported', 'form.seedRateUnit', 'form.seedRateUnitUnsupported'],
        ['seed_rate_pre_cultivation_value', 'seed_rate_whole_number_required', 'form.seedRatePreCultivationValue', 'form.seedRateValueWholeNumberRequired'],
        ['seed_rate_direct_value', 'seed_rate_below_unit_minimum', 'form.seedRateDirectValue', 'form.seedRateValueBelowMinimum'],
      ];
      for (const [field, code, labelKey, messageKey] of cases) {
        const expectedLabel = t(labelKey);
        const expectedMessage = t(messageKey);
        expect(expectedLabel).not.toMatch(/^form\./);
        expect(expectedMessage).not.toMatch(/^form\./);
        expect(extractApiErrorMessage(rejected(field, code), t, fallbackMessage, 'crop_save', onFields))
          .toBe(`${expectedLabel}: ${expectedMessage}`);
        expect(fields.at(-1)).toEqual({ [field]: expectedMessage });
      }
      expect(extractApiErrorMessage(rejected('name', 'crop_variety_conflict'), t, fallbackMessage, 'crop_save', onFields))
        .toBe(t('form.duplicateNameVariety'));
      expect(fields.at(-1)).toEqual({ name: t('form.duplicateNameVariety') });
      expect(send).not.toHaveBeenCalled();
    },
  );

  it('samples the first unresolved field only and keeps localized writes quiet', async () => {
    await loadLanguages(['en']);
    const t = i18n.getFixedT('en', 'plantingPlans');
    const send = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 204 }));
    const rejected = (entries: Record<string, unknown>, header: string) => createAxiosError(400, {
      code: 'validation_error', field_errors: entries,
    }, header);
    const known = { row_count: [{ code: 'min_value', limit: 1 }] };
    const header = 'plan_update row_count:min_value cultivation_type:invalid_choice';
    extractApiErrorMessage(rejected(known, header), t, fallbackMessage, 'grid_save');
    expect(send).not.toHaveBeenCalled();
    const failure = rejected({ ...known, cultivation_type: [{ code: 'invalid_choice' }] }, header);
    extractApiErrorMessage(failure, t, fallbackMessage, 'grid_save');
    expect(send).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(send.mock.calls[0][1]?.body))).toMatchObject({
      field: 'unknown', code: 'unknown', action: 'plan_update',
      source_field: 'cultivation_type', rule: 'invalid_choice',
    });
  });

  it('never sends unregistered sources, rule text, request URLs or object IDs', () => {
    const send = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 204 }));
    const sample = (field: string, header: string) => {
      const error = createAxiosError(400, { [field]: ['private value 918273'] }, header);
      const config = { url: '/api/crops/918273/?private', method: 'PUT' };
      extractApiErrorMessage({ ...error, config }, createT({}), fallbackMessage, 'crop_save');
      return JSON.parse(String(send.mock.calls.at(-1)?.[1]?.body));
    };
    expect(sample('private key', 'crop_update unmapped:required')).toMatchObject({
      action: 'crop_update', source_field: 'unmapped', rule: 'unavailable',
    });
    expect(sample('botanical_name', 'crop_update botanical_name:private')).toMatchObject({
      action: 'crop_update', source_field: 'botanical_name', rule: 'unavailable',
    });
    const nested = createAxiosError(400, {
      layout: { name: ['private input'] }, name: ['This field is required.'],
    }, 'plan_update name:required');
    extractApiErrorMessage(nested, createT({}), fallbackMessage, 'grid_save');
    expect(JSON.parse(String(send.mock.calls.at(-1)?.[1]?.body))).toMatchObject({
      action: 'plan_update', source_field: 'layout', rule: 'unavailable',
    });
    expect(sample('name', 'private/918273 name:required')).not.toHaveProperty('action');
    expect(sample('name', 'crop_update ' + 'name:required '.repeat(9))).not.toHaveProperty('action');
    expect(JSON.stringify(send.mock.calls)).not.toMatch(/private|918273|\/api\/crops/);
  });

  it('shows the reported-save notice for uncoded planting-plan prose with one incident', async () => {
    await loadLanguages(['en']);
    const t = i18n.getFixedT('en', 'plantingPlans');
    const send = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 204 }));
    const error = createAxiosError(400, {
      planting_date: ['A brand-new rule.'], code: 'validation_error',
      field_errors: { planting_date: ['A brand-new rule.'] },
    });
    expect(extractApiErrorMessage(error, t, fallbackMessage, 'plan_save')).toBe(t('common:errors.unresolvedSave'));
    expect(send).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(send.mock.calls[0][1]?.body))).toMatchObject({ category: 'unknown_message', operation: 'plan_save' });
  });

  it('uses the reported-save wording for unexplained save rejections and reported-action wording for api_action (#2806)', async () => {
    await loadLanguages(['de', 'en']);
    const tDe = i18n.getFixedT('de', ['crops', 'common']);
    const tEn = i18n.getFixedT('en', ['crops', 'common']);
    const send = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 204 }));

    const saveReject = createAxiosError(400, { expected_yield_kg: ['Ensure that there are no more than 2 decimal places.'] });
    expect(extractApiErrorMessage(saveReject, tDe, fallbackMessage, 'crop_save')).toBe(
      'Speichern fehlgeschlagen. Das hätte nicht passieren dürfen – wir wurden automatisch benachrichtigt.',
    );
    expect(send).toHaveBeenCalledTimes(1);

    const saveEnvelopeReject = createAxiosError(400, { code: 'unmapped_save_code', detail: 'Rejected.' });
    expect(extractApiErrorMessage(saveEnvelopeReject, tEn, fallbackMessage, 'supplier_save')).toBe(
      "Saving failed. This shouldn't have happened – we've been notified automatically.",
    );
    expect(send).toHaveBeenCalledTimes(2);

    const actionFieldReject = createAxiosError(400, { expires_at: ['Expiry date must be in the future.'] });
    expect(extractApiErrorMessage(actionFieldReject, tDe, fallbackMessage, 'api_action')).toBe(
      'Aktion fehlgeschlagen. Das hätte nicht passieren dürfen – wir wurden automatisch benachrichtigt.',
    );
    expect(send).toHaveBeenCalledTimes(3);

    const actionEnvelopeReject = createAxiosError(400, { detail: 'Unknown token rejection.' });
    expect(extractApiErrorMessage(actionEnvelopeReject, tEn, fallbackMessage)).toBe(
      "Action failed. This shouldn't have happened – we've been notified automatically.",
    );
    expect(send).toHaveBeenCalledTimes(4);
  });

  it('localizes a rejected token expiry date at its field without an unknown_field incident (#2766)', async () => {
    await loadLanguages(['de', 'fr']);
    const send = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 204 }));
    const rejection = (entry: object) => createAxiosError(400, {
      expires_at: ['The expiry date must be within 365 days.'],
      code: 'validation_error',
      field_errors: { expires_at: [entry] },
    });
    const cases: [object, string, string][] = [
      [{ code: 'expiry_in_past' }, 'Wähle ein Datum in der Zukunft.', 'Choisissez une date dans le futur.'],
      [
        { code: 'expiry_too_far', limit: 365 },
        'Wähle ein Datum innerhalb der nächsten 365 Tage.',
        'Choisissez une date dans les 365 prochains jours.',
      ],
      [
        { code: 'direct_edit_expiry_required' },
        'Direkte Bearbeitung braucht ein Ablaufdatum.',
        "La modification directe exige une date d'expiration.",
      ],
      [
        { code: 'direct_edit_expiry_too_far', limit: 7 },
        'Bei direkter Bearbeitung höchstens 7 Tage in der Zukunft.',
        "Avec la modification directe, au maximum 7 jours à l'avance.",
      ],
    ];

    for (const [entry, german, french] of cases) {
      for (const [language, message, label] of [['de', german, 'Ablaufdatum'], ['fr', french, "Date d'expiration"]]) {
        const t = i18n.getFixedT(language, ['account', 'common']);
        const onFields = vi.fn();
        expect(extractApiErrorMessage(rejection(entry), t, fallbackMessage, 'api_action', onFields))
          .toBe(`${label}: ${message}`);
        expect(onFields).toHaveBeenCalledWith({ expires_at: message });
      }
    }
    expect(send).not.toHaveBeenCalled();
  });

  it('keeps explained field errors and non-reported fallbacks off the reported-incident wording (#2806)', async () => {
    await loadLanguages(['de']);
    const t = i18n.getFixedT('de', ['crops', 'common']);
    const generic = t('common:errors.generic');
    const send = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 204 }));

    const explained = createAxiosError(400, { name: ['This field is required.'] });
    expect(extractApiErrorMessage(explained, t, generic, 'crop_save')).toBe('Name: Dieses Feld ist erforderlich.');

    expect(extractApiErrorMessage({ isAxiosError: true, code: 'ERR_NETWORK' }, t, generic, 'crop_save')).toBe(generic);
    expect(extractApiErrorMessage(createAxiosError(500, { detail: 'Internal error' }), t, generic, 'crop_save')).toBe(generic);
    expect(extractApiErrorMessage(
      { ...createAxiosError(503, { code: 'write_locked', detail: 'Updating' }), config: { method: 'post' } },
      t, generic, 'crop_save',
    )).toBe(t('common:errors.maintenanceSave'));
    expect(extractApiErrorMessage(new Error('non-axios failure'), t, fallbackMessage, 'api_action')).toBe(generic);
    expect(extractApiErrorMessage(createAxiosError(409, { code: 'unknown_conflict' }), t, generic, 'crop_save')).toBe(generic);

    expect(send).not.toHaveBeenCalled();
  });

  it.each(SUPPORTED_LANGUAGES.map(({ code }) => code))(
    'provides non-empty, distinct unresolvedSave, unresolvedAction, and generic texts in %s (#2806)',
    async (language) => {
      await loadLanguages([language]);
      const t = i18n.getFixedT(language, 'common');
      const generic = t('errors.generic');
      const unresolvedSave = t('errors.unresolvedSave');
      const unresolvedAction = t('errors.unresolvedAction');
      for (const text of [generic, unresolvedSave, unresolvedAction]) {
        expect(text).toEqual(expect.stringMatching(/\S/));
        expect(text).not.toContain('errors.');
        expect(text).not.toContain('**');
      }
      expect(unresolvedSave).not.toBe(generic);
      expect(unresolvedAction).not.toBe(generic);
      expect(unresolvedSave).not.toBe(unresolvedAction);
    },
  );

  it('reports a missing active-language translation and unknown code even in English', async () => {
    const send = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('offline while reporting'));
    const instance = createInstance();
    await instance.init({
      lng: 'en', fallbackLng: 'de', defaultNS: 'common',
      resources: { en: { common: { errors: { generic: 'Try again' } } },
        de: { common: { errors: { supplierDataDuplicate: 'Nur Deutsch' } } } },
    });
    const t = instance.getFixedT('en', 'common');
    expect(t('errors.supplierDataDuplicate')).toBe('Nur Deutsch');
    const error = createAxiosError(400, { code: 'supplier_data_duplicate' });
    expect(extractApiErrorMessage(error, t, 'Try again')).toBe('Try again');
    expect(JSON.parse(String(send.mock.calls[0][1]?.body)).category).toBe('missing_translation');
    extractApiErrorMessage(createAxiosError(400, { code: 'arbitrary-code' }), t, 'Try again');
    expect(JSON.parse(String(send.mock.calls[1][1]?.body))).toMatchObject({ category: 'unknown_code', code: 'unknown' });
  });

  it('alerts on a caught save contract failure and excludes expected operational failures', () => {
    const send = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response());
    const t = createT({});
    for (const status of [401, 403, 404, 409, 429, 500, 503]) {
      extractApiErrorMessage(createAxiosError(status, {}), t, fallbackMessage, 'crop_save');
    }
    extractApiErrorMessage({ isAxiosError: true, code: 'ERR_NETWORK' }, t, fallbackMessage, 'crop_save');
    extractApiErrorMessage({ ...createAxiosError(400, {}), code: 'ERR_CANCELED' }, t, fallbackMessage, 'crop_save');
    expect(send).not.toHaveBeenCalled();
    expect(extractApiErrorMessage(new TypeError('private exception'), t, fallbackMessage, 'crop_save')).toBe(fallbackMessage);
    expect(JSON.parse(String(send.mock.calls[0][1]?.body))).toMatchObject({ category: 'save_failure', status: 0 });
  });

  it('explains a guest-demo restriction instead of a generic error or the English detail', () => {
    const t = i18n.getFixedT('de', ['crops', 'common']) as (key: string) => string;
    const error = createAxiosError(403, {
      code: 'guest_demo_restricted',
      detail: 'This action is not available in the public demo.',
    });

    expect(extractApiErrorMessage(error, t, fallbackMessage)).toBe(
      'In der Demo nicht verfügbar. Mit einem kostenlosen Konto kannst du diese Funktion nutzen.',
    );
  });
});

describe('isGuestDemoRestrictedError', () => {
  it('matches only the guest-demo rejection code', () => {
    expect(isGuestDemoRestrictedError(createAxiosError(403, { code: 'guest_demo_restricted', detail: 'x' }))).toBe(true);
    expect(isGuestDemoRestrictedError(createAxiosError(403, { code: 'admin_required', detail: 'x' }))).toBe(false);
    expect(isGuestDemoRestrictedError(new Error('guest_demo_restricted'))).toBe(false);
  });
});

describe('isMissingProjectHeaderError', () => {
  it('matches the backend missing/invalid X-Project-Id rejection', () => {
    expect(isMissingProjectHeaderError(createAxiosError(400, { project: 'Missing X-Project-Id header.' }))).toBe(true);
    expect(isMissingProjectHeaderError(createAxiosError(400, { project: 'Invalid X-Project-Id header.' }))).toBe(true);
  });

  it('does not match unrelated 400s or other statuses', () => {
    expect(isMissingProjectHeaderError(createAxiosError(400, { name: ['This field is required.'] }))).toBe(false);
    expect(isMissingProjectHeaderError(createAxiosError(403, { project: 'Missing X-Project-Id header.' }))).toBe(false);
    expect(isMissingProjectHeaderError(new Error('Missing X-Project-Id header.'))).toBe(false);
  });
});

describe('isAreaInputSpacingMissingError', () => {
  it('detects the backend missing-spacing rejection', () => {
    const error = createAxiosError(400, {
      area_input_unit: ['Crop spacing data is missing or invalid. Cannot calculate area from plant count.'],
    });
    expect(isAreaInputSpacingMissingError(error)).toBe(true);
  });

  it('ignores other area input errors and non-axios errors', () => {
    expect(isAreaInputSpacingMissingError(createAxiosError(400, {
      area_input_unit: ['Crop must be selected to input area as plant count.'],
    }))).toBe(false);
    expect(isAreaInputSpacingMissingError(new Error('boom'))).toBe(false);
  });
});

describe('backend maintenance and unavailability', () => {
  const refusal = (code: string, method: string) => ({
    ...createAxiosError(503, { code, detail: 'English developer text', retry_after: 60 }),
    config: { method },
  });
  const messages = (language: string, kind: string) => {
    const t = i18n.getFixedT(language, 'common') as (key: string) => string;
    return extractApiErrorMessage(kind === 'save' ? refusal('write_locked', 'patch') : refusal('maintenance', 'get'),
      t, fallbackMessage);
  };

  const codes = SUPPORTED_LANGUAGES.map(({ code }) => code);
  beforeEach(async () => {
    await loadLanguages(codes);
  });

  it('shows the reference refusal text for a refused save', () => {
    expect(messages('de', 'save')).toBe(
      'OpenFarmPlanner wird gerade aktualisiert. Du kannst gleich wieder speichern.',
    );
  });

  it('shows a retry text, not a saving text, for a refused read', () => {
    expect(messages('de', 'read')).toBe('OpenFarmPlanner wird gerade aktualisiert. Versuche es gleich noch einmal.');
  });

  it('treats a write refused in full maintenance mode as a refused save', () => {
    const t = i18n.getFixedT('de', 'common') as (key: string) => string;
    expect(extractApiErrorMessage(refusal('maintenance', 'delete'), t, fallbackMessage))
      .toBe('OpenFarmPlanner wird gerade aktualisiert. Du kannst gleich wieder speichern.');
  });

  it('is localized in every supported language and never leaks the English detail', () => {
    for (const language of codes) {
      for (const kind of ['save', 'read']) {
        const text = messages(language, kind);
        expect(text).not.toBe(fallbackMessage);
        expect(text).toContain('OpenFarmPlanner');
        expect(text).not.toContain('English developer text');
      }
    }
  });

  it('says the outcome is unknown when a proxy answers a write during a restart', () => {
    const t = i18n.getFixedT('de', 'common') as (key: string) => string;
    const bad = { ...createAxiosError(502, '<html>Bad Gateway</html>'), config: { method: 'post' } };
    expect(extractApiErrorMessage(bad, t, fallbackMessage)).toContain('ob die Änderung gespeichert wurde');
    const gone = { ...createAxiosError(504, ''), config: { method: 'get' } };
    expect(extractApiErrorMessage(gone, t, fallbackMessage)).toContain('Versuche es gleich noch einmal');
  });

  it('keeps other 503 answers with an application code on their own path', () => {
    const t = i18n.getFixedT('de', ['common', 'projectInvitations']) as (key: string) => string;
    const mail = createAxiosError(503, { code: 'email_send_failed' });
    expect(extractApiErrorMessage(mail, t, fallbackMessage)).not.toContain('aktualisiert');
    expect(isMaintenanceRefusalError(mail)).toBe(false);
    expect(isMaintenanceRefusalError(refusal('write_locked', 'post'))).toBe(true);
  });

  it('shows loadingAfterUpdate for 502/503/504 reads during a known update', async () => {
    const { publishDeployStatus, resetDeployStatusStore } = await import(
      '../deployAnnouncement/deployStatusStore'
    );
    resetDeployStatusStore();
    publishDeployStatus({ phase: 'updating', maintenanceLocked: true });
    try {
      const t = i18n.getFixedT('de', 'common') as (key: string) => string;
      for (const status of [502, 503, 504]) {
        const readErr = { ...createAxiosError(status, {}), config: { method: 'get' } };
        expect(extractApiErrorMessage(readErr, t, fallbackMessage)).toBe(
          'Wird geladen, sobald die Aktualisierung fertig ist.',
        );
      }
      // Writes still report the write message, never the loading-after-update text.
      const writeErr = { ...createAxiosError(502, {}), config: { method: 'post' } };
      expect(extractApiErrorMessage(writeErr, t, fallbackMessage)).toContain(
        'ob die Änderung gespeichert wurde',
      );
    } finally {
      resetDeployStatusStore();
    }
  });
});

describe('production missing-key safeguards with extractApiErrorMessage (#2833)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  async function createProductionGermanI18n(
    onMissingKey: (namespace: string, key: string) => void,
    extraPlantingPlans: Record<string, unknown> = {},
  ) {
    const instance = createInstance();
    const resources = {
      de: {
        common: deCommon,
        plantingPlans: { ...dePlantingPlans, ...extraPlantingPlans },
        hierarchy: deHierarchy,
      },
    };
    await instance.init({
      lng: 'de',
      fallbackLng: false,
      ns: [...I18N_NAMESPACES],
      defaultNS: 'common',
      resources,
      saveMissing: true,
      saveMissingTo: 'current',
      saveMissingPlurals: false,
      missingKeyHandler: createMissingKeyHandler({
        isProduction: true,
        allowedNamespaces: new Set(I18N_NAMESPACES),
        hasResourceBundle: (language, namespace) => instance.hasResourceBundle(language, namespace),
        existsInAnyLoadedLanguage: (namespace, key, count) => (
          instance.hasResourceBundle('de', namespace)
          && instance.exists(key, {
            ns: namespace,
            lng: 'de',
            fallbackLng: false,
            ...(count !== undefined ? { count } : {}),
          })
        ),
        report: onMissingKey,
      }),
      parseMissingKeyHandler: parseMissingKey,
      interpolation: { escapeValue: false },
    });
    return instance;
  }

  it('resolves German field labels through speculative probes with zero missing_translation reports', async () => {
    const missingReports: Array<{ namespace: string; key: string }> = [];
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 204 }));
    const instance = await createProductionGermanI18n(
      (namespace, key) => missingReports.push({ namespace, key }),
      { columns: { ...dePlantingPlans.columns, length_m: 'Länge (m)' } },
    );
    const t = instance.getFixedT('de', 'plantingPlans') as (key: string, options?: Record<string, unknown>) => string;

    const spacingError = createAxiosError(400, {
      area_input_unit: ['Crop spacing data is missing or invalid. Cannot calculate area from plant count.'],
    });
    expect(extractApiErrorMessage(spacingError, t, fallbackMessage, 'planting_plan_save'))
      .toContain('Flächeneingabe:');

    const cultivationError = createAxiosError(400, {
      cultivation_type: ['This field is required.'],
    });
    expect(extractApiErrorMessage(cultivationError, t, fallbackMessage, 'planting_plan_save'))
      .toBe('Anbauart: Dieses Feld ist erforderlich.');

    const plantingDateError = createAxiosError(400, {
      planting_date: ['This field is required.'],
    });
    expect(extractApiErrorMessage(plantingDateError, t, fallbackMessage, 'planting_plan_save'))
      .toBe('Pflanztermin: Dieses Feld ist erforderlich.');

    const clearingDateError = createAxiosError(400, {
      code: 'validation_error',
      field_errors: {
        clearing_date: [{ code: 'clearing_before_planting' }],
      },
    });
    expect(extractApiErrorMessage(clearingDateError, t, fallbackMessage, 'planting_plan_save'))
      .toBe('Räumungsdatum: Gib ein Datum ab dem Pflanztermin ein.');

    const lengthError = createAxiosError(400, {
      length_m: ['This field is required.'],
    });
    expect(extractApiErrorMessage(lengthError, t, fallbackMessage, 'planting_plan_save'))
      .toBe('Länge (m): Dieses Feld ist erforderlich.');

    expect(missingReports).toEqual([]);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('reports only the area_save rejection for an unmapped length_m field without any app_runtime missing_translation report', async () => {
    const missingReports: Array<{ namespace: string; key: string }> = [];
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 204 }));
    const instance = await createProductionGermanI18n((namespace, key) => {
      missingReports.push({ namespace, key });
    });
    const t = instance.getFixedT('de', 'hierarchy') as (key: string, options?: Record<string, unknown>) => string;

    const bedError = createAxiosError(400, { length_m: ['Ensure this value is greater than or equal to 0.'] }, 'bed_create');
    expect(extractApiErrorMessage(bedError, t, fallbackMessage, 'area_save'))
      .toBe(deCommon.errors.unresolvedSave);

    expect(missingReports).toEqual([]);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(fetchSpy.mock.calls[0][1]?.body))).toMatchObject({
      category: 'unknown_field',
      operation: 'area_save',
      action: 'bed_create',
      source_field: 'length_m',
    });
  });

  it('still renders a readable stand-in and reports once for a genuine missing literal UI key', async () => {
    const missingReports: Array<{ namespace: string; key: string }> = [];
    const instance = await createProductionGermanI18n((namespace, key) => {
      missingReports.push({ namespace, key });
    });
    const t = instance.getFixedT('de', 'plantingPlans');

    expect(t('genuine.missing_ui_key')).toBe('Missing ui key');
    expect(t('genuine.missing_ui_key')).toBe('Missing ui key');
    expect(missingReports).toEqual([
      { namespace: 'plantingPlans', key: 'genuine.missing_ui_key' },
    ]);
  });
});

describe('explainGraphicSaveError (#2777)', () => {
  const headline = 'Die Anordnung konnte nicht gespeichert werden.';
  const unconfirmed = 'Es ist unklar, ob die Anordnung gespeichert wurde.';

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each(SUPPORTED_LANGUAGES.map(({ code }) => code))(
    'explains every transport, HTTP, session and maintenance cause cleanly in %s without status codes or raw details',
    async language => {
      await loadLanguages([language]);
      const t = i18n.getFixedT(language, ['fields', 'common']);
      const fallback = t('graphical.cropLayout.saveError');
      const unconfirmedFallback = t('graphical.cropLayout.saveUnconfirmed');

      const cases: Array<{
        label: string;
        error: unknown;
        cause: string;
        retryable: boolean;
        expectedHeadline: string;
        expectedDetailKey: string;
      }> = [
        {
          label: 'network error (offline)',
          error: { isAxiosError: true, code: 'ERR_NETWORK', message: 'Network Error' },
          cause: 'offline',
          retryable: true,
          expectedHeadline: fallback,
          expectedDetailKey: 'common:errors.saveCauses.offline',
        },
        {
          label: 'client timeout',
          error: { isAxiosError: true, code: 'ECONNABORTED', message: 'timeout of 10000ms exceeded' },
          cause: 'timeout',
          retryable: true,
          expectedHeadline: unconfirmedFallback,
          expectedDetailKey: 'common:errors.saveCauses.timeout',
        },
        {
          label: 'gateway timeout (504)',
          error: createAxiosError(504, { detail: '504 Gateway Time-out raw nginx message' }),
          cause: 'timeout',
          retryable: true,
          expectedHeadline: unconfirmedFallback,
          expectedDetailKey: 'common:errors.saveCauses.timeout',
        },
        {
          label: 'server error (500)',
          error: createAxiosError(500, { detail: 'Internal Server Error traceback 500' }),
          cause: 'server',
          retryable: true,
          expectedHeadline: fallback,
          expectedDetailKey: 'common:errors.saveCauses.server',
        },
        {
          label: 'missing permission (403)',
          error: createAxiosError(403, { detail: 'You do not have permission to perform this action.' }),
          cause: 'forbidden',
          retryable: false,
          expectedHeadline: fallback,
          expectedDetailKey: 'common:errors.saveCauses.forbidden',
        },
        {
          label: 'deleted record (404)',
          error: createAxiosError(404, { detail: 'Not found.' }),
          cause: 'notFound',
          retryable: false,
          expectedHeadline: fallback,
          expectedDetailKey: 'common:errors.saveCauses.notFound',
        },
        {
          label: 'expired session (401)',
          error: createAxiosError(401, { detail: 'Authentication credentials were not provided.' }),
          cause: 'sessionExpired',
          retryable: false,
          expectedHeadline: fallback,
          expectedDetailKey: 'common:errors.sessionExpired',
        },
        {
          label: 'maintenance write lock (503)',
          error: {
            ...createAxiosError(503, { code: 'write_locked', detail: 'Deploy write lock active' }),
            config: { method: 'post' },
          },
          cause: 'maintenance',
          retryable: true,
          expectedHeadline: fallback,
          expectedDetailKey: 'common:errors.maintenanceSave',
        },
        {
          label: 'backend restart unavailable (502)',
          error: {
            ...createAxiosError(502, { detail: 'Bad Gateway' }),
            config: { method: 'post' },
          },
          cause: 'unavailable',
          retryable: true,
          expectedHeadline: unconfirmedFallback,
          expectedDetailKey: 'common:errors.unavailableSave',
        },
      ];

      for (const item of cases) {
        const result = explainGraphicSaveError(item.error, t, { fallback, unconfirmedFallback });
        const expectedDetail = t(item.expectedDetailKey);
        expect(result.cause, item.label).toBe(item.cause);
        expect(result.retryable, item.label).toBe(item.retryable);
        expect(result.headline, item.label).toBe(item.expectedHeadline);
        expect(result.detail, item.label).toBe(expectedDetail);
        expect(result.message, item.label).toBe(`${item.expectedHeadline}\n${expectedDetail}`);
        expect(result.message, item.label).not.toMatch(/\b(401|403|404|408|500|502|503|504)\b/);
        expect(result.message, item.label).not.toMatch(/traceback|nginx|permission to perform|Not found|Deploy write lock/i);
      }

      // Timeout headline must differ from the definitive "could not be saved" headline.
      expect(unconfirmedFallback).not.toBe(fallback);
    },
  );

  it('detects navigator.onLine === false and TimeoutError / Failed to fetch non-Axios errors', async () => {
    await loadLanguages(['de']);
    const t = i18n.getFixedT('de', ['fields', 'common']);

    vi.spyOn(window.navigator, 'onLine', 'get').mockReturnValue(false);
    const offline = explainGraphicSaveError(new Error('offline'), t, { fallback: headline, unconfirmedFallback: unconfirmed });
    expect(offline.cause).toBe('offline');
    expect(offline.retryable).toBe(true);

    vi.spyOn(window.navigator, 'onLine', 'get').mockReturnValue(true);
    const fetchFail = explainGraphicSaveError(new TypeError('Failed to fetch'), t, { fallback: headline, unconfirmedFallback: unconfirmed });
    expect(fetchFail.cause).toBe('offline');
    expect(fetchFail.retryable).toBe(true);

    const timeoutErr = new Error('aborted');
    timeoutErr.name = 'TimeoutError';
    const timeout = explainGraphicSaveError(timeoutErr, t, { fallback: headline, unconfirmedFallback: unconfirmed });
    expect(timeout.cause).toBe('timeout');
    expect(timeout.headline).toBe(unconfirmed);
    expect(timeout.retryable).toBe(true);
  });

  it('preserves existing specific Graphic reasons and distinguishes retryable vs non-retryable conflicts', async () => {
    await loadLanguages(['de']);
    const t = i18n.getFixedT('de', ['fields', 'common']);

    const overlap = explainGraphicSaveError(
      createAxiosError(409, { code: 'layout_overlapping_footprint', detail: 'Overlap' }),
      t,
      { fallback: headline, unconfirmedFallback: unconfirmed },
    );
    expect(overlap.cause).toBe('specific');
    expect(overlap.retryable).toBe(false);
    expect(overlap.message).toBe(t('graphical.cropLayout.overlap'));

    const busy = explainGraphicSaveError(
      createAxiosError(409, { code: 'layout_allocation_busy', detail: 'Busy' }),
      t,
      { fallback: headline, unconfirmedFallback: unconfirmed },
    );
    expect(busy.cause).toBe('specific');
    expect(busy.retryable).toBe(true);
    expect(busy.message).toBe(t('graphical.cropLayout.allocationBusy'));

    const requestChanged = explainGraphicSaveError(
      createAxiosError(409, { code: 'layout_request_changed', detail: 'Changed' }),
      t,
      { fallback: headline, unconfirmedFallback: unconfirmed },
    );
    expect(requestChanged.cause).toBe('specific');
    expect(requestChanged.retryable).toBe(false);
    expect(requestChanged.message).toBe(t('individualPlants.requestChanged'));

    const guestDemo = explainGraphicSaveError(
      createAxiosError(403, { code: 'guest_demo_restricted', detail: 'Guest demo' }),
      t,
      { fallback: headline, unconfirmedFallback: unconfirmed },
    );
    expect(guestDemo.cause).toBe('guestDemo');
    expect(guestDemo.retryable).toBe(false);
    expect(guestDemo.message).toBe(t('common:guestDemo.restricted'));

    const drfAuthExpired = explainGraphicSaveError(
      createAxiosError(403, { detail: 'Authentication credentials were not provided.' }),
      t,
      { fallback: headline, unconfirmedFallback: unconfirmed },
    );
    expect(drfAuthExpired.cause).toBe('sessionExpired');
    expect(drfAuthExpired.retryable).toBe(false);
  });
});

