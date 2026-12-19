import i18next, { type i18n as I18nInstance, type TFunction } from 'i18next';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { extractApiErrorMessage } from '../api/errors';
import { reportApplicationIncident } from '../api/operatorAlerts';
import { keywordList } from '../commands/keywordList';
import { formatExchangeIssue } from '../crops/cropExchangeImport';
import appI18n, { I18N_NAMESPACES } from '../i18n/config';
import deCommon from '../i18n/locales/de/common.json';
import deCrops from '../i18n/locales/de/crops.json';
import dePlantingPlans from '../i18n/locales/de/plantingPlans.json';
import {
  createMissingKeyHandler,
  formatMissingKeyFallback,
  hasExplicitDefaultValue,
  parseMissingKey,
} from '../i18n/missingTranslation';
import { formatOfferDiffChange } from '../pages/cropImportOffers';

const ALLOWED_NAMESPACES: ReadonlySet<string> = new Set(I18N_NAMESPACES);

async function createProductionTestI18n(
  initialLanguage: string,
  resources: Record<string, Record<string, Record<string, unknown>>>,
  onReport: (namespace: string, key: string) => void,
): Promise<I18nInstance> {
  const instance = i18next.createInstance();
  await instance.init({
    lng: initialLanguage,
    fallbackLng: false,
    ns: [...I18N_NAMESPACES],
    defaultNS: 'common',
    resources,
    saveMissing: true,
    saveMissingTo: 'current',
    saveMissingPlurals: false,
    missingKeyHandler: createMissingKeyHandler({
      isProduction: true,
      allowedNamespaces: ALLOWED_NAMESPACES,
      hasResourceBundle: (language, namespace) => instance.hasResourceBundle(language, namespace),
      existsInAnyLoadedLanguage: (namespace, key, count) => Object.keys(resources).some((code) => (
        instance.hasResourceBundle(code, namespace)
        && instance.exists(key, {
          ns: namespace,
          lng: code,
          fallbackLng: false,
          ...(count !== undefined ? { count } : {}),
        })
      )),
      report: onReport,
    }),
    parseMissingKeyHandler: parseMissingKey,
    interpolation: { escapeValue: false },
  });
  return instance;
}

describe('missing translation display fallback', () => {
  it('derives a neutral readable stand-in from the last key segment', () => {
    expect(formatMissingKeyFallback('library.publishWizard.comparison.fields.light_requirement'))
      .toBe('Light requirement');
    expect(formatMissingKeyFallback('common:actions.retry')).toBe('Retry');
    expect(formatMissingKeyFallback('crops:form.growthDurationDays')).toBe('Growth duration days');
    expect(formatMissingKeyFallback('fooBar')).toBe('Foo bar');
    expect(formatMissingKeyFallback('apiURLField')).toBe('Api url field');
    expect(formatMissingKeyFallback('my-kebab-key')).toBe('My kebab key');
  });

  it('preserves explicit defaultValue fallbacks including empty strings', () => {
    expect(parseMissingKey('crops:missing.key', 'Explicit fallback')).toBe('Explicit fallback');
    expect(parseMissingKey('crops:missing.key', '')).toBe('');
    expect(parseMissingKey('crops:missing.light_requirement', undefined)).toBe('Light requirement');
  });

  it('recognizes explicit defaultValue options', () => {
    expect(hasExplicitDefaultValue('Fallback')).toBe(true);
    expect(hasExplicitDefaultValue({ defaultValue: '' })).toBe(true);
    expect(hasExplicitDefaultValue({ defaultValue_other: 'Items' })).toBe(true);
    expect(hasExplicitDefaultValue({ count: 2 })).toBe(false);
    expect(hasExplicitDefaultValue(undefined)).toBe(false);
  });
});

describe('production missing translation incident reporting', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('renders a readable stand-in and reports only key and namespace once in production', async () => {
    const post = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 204 }));
    const previousLanguage = appI18n.language;
    await appI18n.changeLanguage('en');

    try {
      const instance = await createProductionTestI18n(
        'en',
        {
          en: {
            common: { actions: { save: 'Save' } },
            crops: { form: { name: 'Crop' } },
          },
        },
        (namespace, translationKey) => {
          reportApplicationIncident(null, 'missing_translation', 'app_runtime', 0, 'unknown', 'unknown', {
            namespace,
            translationKey,
          });
        },
      );

      const rendered = instance.t('crops:library.publishWizard.comparison.fields.light_requirement', {
        cropName: 'Secret Farm Variety',
        count: 3,
      });
      expect(rendered).toBe('Light requirement');
      expect(rendered).not.toContain('library.publishWizard');
      expect(rendered).not.toContain('Licht');

      // Re-rendering the same missing key sends no second request in this session.
      expect(instance.t('crops:library.publishWizard.comparison.fields.light_requirement')).toBe('Light requirement');

      expect(post).toHaveBeenCalledTimes(1);
      const [url, init] = post.mock.calls[0];
      expect(String(url)).toMatch(/api\/client-errors\/application\/$/);
      expect(init).toMatchObject({
        method: 'POST',
        credentials: 'same-origin',
        mode: 'same-origin',
        referrerPolicy: 'strict-origin',
      });
      const rawBody = String(init?.body);
      expect(JSON.parse(rawBody)).toEqual({
        category: 'missing_translation',
        operation: 'app_runtime',
        status: 0,
        field: 'unknown',
        code: 'unknown',
        locale: 'en',
        namespace: 'crops',
        translation_key: 'library.publishWizard.comparison.fields.light_requirement',
      });
      expect(rawBody).not.toContain('Secret Farm Variety');
      expect(rawBody).not.toContain('Light requirement');
    } finally {
      await appI18n.changeLanguage(previousLanguage);
    }
  });

  it('suppresses incidents while a lazy namespace bundle has not loaded or during a language switch', async () => {
    const report = vi.fn();
    const instance = await createProductionTestI18n(
      'de',
      {
        de: {
          common: { actions: { save: 'Speichern' } },
          // `crops` intentionally omitted to emulate an unloaded lazy bundle.
        },
      },
      report,
    );

    // Before `crops` bundle has loaded: no false alarm.
    expect(instance.t('crops:form.light_requirement')).toBe('Light requirement');
    expect(report).not.toHaveBeenCalled();

    // Switching to an unloaded language also sends no incident.
    await instance.changeLanguage('fr');
    expect(instance.t('common:actions.save')).toBe('Save');
    expect(report).not.toHaveBeenCalled();

    // Once the language's bundle finishes loading, truly missing keys are reported.
    instance.addResourceBundle('fr', 'crops', { form: { name: 'Culture' } }, true, true);
    expect(instance.t('crops:form.name')).toBe('Culture');
    expect(report).not.toHaveBeenCalled();

    expect(instance.t('crops:form.missing_label')).toBe('Missing label');
    expect(report).toHaveBeenCalledTimes(1);
    expect(report).toHaveBeenCalledWith('crops', 'form.missing_label');
  });

  it('never reports i18n.exists checks or calls with an explicit fallback', async () => {
    const report = vi.fn();
    const instance = await createProductionTestI18n(
      'en',
      {
        en: {
          common: { actions: { save: 'Save' } },
          crops: { form: { name: 'Crop' } },
        },
      },
      report,
    );

    expect(instance.exists('crops:does.not.exist')).toBe(false);
    expect(instance.t('crops:does.not.exist', 'Custom fallback')).toBe('Custom fallback');
    expect(instance.t('crops:does.not.exist', { defaultValue: 'Explicit fallback' })).toBe('Explicit fallback');
    expect(instance.t('crops:does.not.exist', { defaultValue: '' })).toBe('');
    expect(instance.t(['crops:does.not.exist', 'crops:form.name'])).toBe('Crop');

    expect(report).not.toHaveBeenCalled();
  });

  it('does not report in non-production or test builds', () => {
    const report = vi.fn();
    const devHandler = createMissingKeyHandler({
      isProduction: false,
      allowedNamespaces: ALLOWED_NAMESPACES,
      hasResourceBundle: () => true,
      existsInAnyLoadedLanguage: () => false,
      report,
    });
    devHandler(['de'], 'crops', 'missing.key', 'missing.key', false, {});
    expect(report).not.toHaveBeenCalled();

    const post = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 204 }));
    // The real app i18n instance runs in test mode and keeps raw keys visible without sending incidents.
    expect(appI18n.t('crops:definitely_missing_test_key')).toBe('definitely_missing_test_key');
    expect(post).not.toHaveBeenCalled();
  });

  it('skips sending when offline', async () => {
    const post = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 204 }));
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);

    const instance = await createProductionTestI18n(
      'en',
      { en: { crops: { form: { name: 'Crop' } } } },
      (namespace, translationKey) => {
        reportApplicationIncident(null, 'missing_translation', 'app_runtime', 0, 'unknown', 'unknown', {
          namespace,
          translationKey,
        });
      },
    );

    expect(instance.t('crops:offline.missing_key')).toBe('Missing key');
    expect(post).not.toHaveBeenCalled();
  });

  it('suppresses stand-ins and missing_translation reports on speculative lookups while still reporting genuine missing UI keys', async () => {
    const report = vi.fn();
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 204 }));
    const instance = await createProductionTestI18n(
      'de',
      {
        de: {
          common: deCommon,
          crops: deCrops,
          plantingPlans: {
            ...dePlantingPlans,
            columns: { ...dePlantingPlans.columns, length_m: 'Länge (m)' },
          },
          navigation: {
            globalSearch: { keywords: { export: 'exportieren, herunterladen' } },
          },
        },
      },
      report,
    );

    const tPlans = instance.getFixedT('de', 'plantingPlans') as (
      key: string,
      options?: Record<string, unknown>,
    ) => string;
    const makeError = (data: unknown) => ({ isAxiosError: true, response: { status: 400, data } });

    expect(extractApiErrorMessage(makeError({ area_input_unit: ['This field is required.'] }), tPlans, 'Fallback'))
      .toBe('Flächeneingabe: Dieses Feld ist erforderlich.');
    expect(extractApiErrorMessage(makeError({ cultivation_type: ['This field is required.'] }), tPlans, 'Fallback'))
      .toBe('Anbauart: Dieses Feld ist erforderlich.');
    expect(extractApiErrorMessage(makeError({ length_m: ['This field is required.'] }), tPlans, 'Fallback'))
      .toBe('Länge (m): Dieses Feld ist erforderlich.');
    expect(extractApiErrorMessage(makeError({ planting_date: ['This field is required.'] }), tPlans, 'Fallback'))
      .toBe('Pflanztermin: Dieses Feld ist erforderlich.');

    // keywordList probes the active language and `en` (unloaded here) without injecting stand-ins.
    const tNav = instance.getFixedT('de', 'navigation');
    expect(keywordList(tNav, 'navigation:globalSearch.keywords.export')).toEqual(['exportieren', 'herunterladen']);
    expect(keywordList(tNav, 'navigation:globalSearch.keywords.nonexistent_command')).toEqual([]);

    // Unmapped raw field names in crop import formatters are not passed to t() as keys.
    const tCrops = instance.getFixedT('de', 'crops') as TFunction<'crops'>;
    expect(formatExchangeIssue({
      code: 'invalid_value', table: 'supplier_offers', row: 2, field: 'unmapped_custom_col',
    }, tCrops)).toContain('unmapped_custom_col');
    expect(formatOfferDiffChange({
      field: 'supplier_offer',
      action: 'update',
      supplier: 'BioSaat',
      offer_field: 'unmapped_offer_col',
      current: 'a',
      new: 'b',
    }, tCrops)).toContain('unmapped_offer_col');

    expect(report).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();

    // Genuine missing literal UI keys still render the readable stand-in and report once.
    expect(instance.t('crops:library.genuinely_missing_label')).toBe('Genuinely missing label');
    expect(instance.t('crops:library.genuinely_missing_label')).toBe('Genuinely missing label');
    expect(report).toHaveBeenCalledTimes(1);
    expect(report).toHaveBeenCalledWith('crops', 'library.genuinely_missing_label');
  });
});
