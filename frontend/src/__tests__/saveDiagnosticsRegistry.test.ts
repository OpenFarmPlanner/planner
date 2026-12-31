import { afterEach, describe, expect, it, vi } from 'vitest';
import saveDiagnostics from '../../../backend/farm/common/save_diagnostics.json';
import { extractApiErrorMessage } from '../api/errors';
import type { SaveOperation } from '../api/operatorAlerts';
import i18n, { loadLanguages } from '../i18n/config';
import { SUPPORTED_LANGUAGES } from '../i18n/languages';

const pageNamespaces: Record<string, [SaveOperation, string[]]> = {
  crop: ['crop_save', ['crops', 'common']],
  plan: ['plan_save', ['plantingPlans', 'common']],
  location: ['area_save', ['hierarchy', 'common']],
  field: ['area_save', ['hierarchy', 'common']],
  bed: ['area_save', ['hierarchy', 'common']],
};

function rejected(message: string, action: string) {
  return {
    isAxiosError: true,
    response: { status: 400, data: { notes: [message] }, headers: { 'x-save-validation': action } },
  };
}

// The API stays quiet for these registered messages/tokens (#2594, #2607), so the browser must localize each.
describe('save diagnostics registry', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('stores normalized keys mapped to non-empty translation keys', () => {
    const entries = Object.entries(saveDiagnostics.localized_messages);
    expect(entries.length).toBeGreaterThan(0);
    for (const [message, translationKey] of entries) {
      expect(message).toBe(message.trim().toLowerCase());
      expect(typeof translationKey).toBe('string');
      expect(translationKey.length).toBeGreaterThan(0);
    }
  });

  it.each(SUPPORTED_LANGUAGES.map(({ code }) => code))('localizes every registered message in %s', async language => {
    await loadLanguages([language]);
    const send = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 204 }));
    for (const action of Object.keys(saveDiagnostics.actions)) {
      const [operation, namespaces] = pageNamespaces[action.split('_')[0]];
      const t = i18n.getFixedT(language, namespaces);
      for (const message of Object.keys(saveDiagnostics.localized_messages)) {
        const text = message.replace(/^./, first => first.toUpperCase());
        const shown = extractApiErrorMessage(rejected(text, action), t, 'fallback', operation);
        expect(shown, `${action}: ${message}`).not.toMatch(/fallback|\.[a-z]+[A-Z]/);
      }
    }
    expect(send).not.toHaveBeenCalled();
  });

  it.each(SUPPORTED_LANGUAGES.map(({ code }) => code))(
    'localizes registered species_invariant_conflict for all three fields in %s',
    async language => {
      expect(saveDiagnostics.rules).toContain('species_invariant_conflict');
      await loadLanguages([language]);
      const send = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 204 }));
      const t = i18n.getFixedT(language, ['crops', 'common']);
      const expectedMessage = t('common:validation.speciesInvariantConflict');
      for (const field of ['crop_family', 'nutrient_demand', 'rotation_break_years'] as const) {
        const error = {
          isAxiosError: true,
          response: {
            status: 400,
            data: {
              [field]: ['This field belongs to the general crop, which already holds a different value. Change it on the general crop instead.'],
              code: 'validation_error',
              field_errors: { [field]: [{ code: 'species_invariant_conflict' }] },
            },
            headers: { 'x-save-validation': `crop_update ${field}:species_invariant_conflict` },
          },
        };
        const shown = extractApiErrorMessage(error, t, 'fallback', 'crop_save');
        expect(shown).toContain(expectedMessage);
        expect(shown).not.toContain('fallback');
      }
      expect(send).not.toHaveBeenCalled();
    },
  );

  it.each(SUPPORTED_LANGUAGES.map(({ code }) => code))(
    'localizes every crop-layout rejection code without sending an incident in %s (#3309)',
    async language => {
      const layoutCodes = [
        'layout_needs_bed',
        'layout_needs_measured_bed',
        'layout_outside_bed',
        'layout_needs_spacing',
        'layout_does_not_fit',
        'layout_area_needs_area_plan',
        'layout_bed_changed',
        'layout_rows_follow_layout',
      ] as const;
      await loadLanguages([language]);
      const send = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 204 }));
      const tGrid = i18n.getFixedT(language, 'common');
      const tPlan = i18n.getFixedT(language, ['plantingPlans', 'common', 'fields']);
      const unresolvedSave = tGrid('common:errors.unresolvedSave');

      for (const code of layoutCodes) {
        const error = {
          isAxiosError: true,
          response: {
            status: 400,
            data: { code, detail: 'Raw backend English layout detail.' },
          },
        };
        for (const [operation, t] of [['grid_save', tGrid], ['plan_save', tPlan]] as const) {
          const shown = extractApiErrorMessage(error, t, 'fallback', operation);
          expect(shown, `${language} ${operation} ${code}`).toBeTruthy();
          expect(shown, `${language} ${operation} ${code}`).not.toBe('fallback');
          expect(shown, `${language} ${operation} ${code}`).not.toBe(unresolvedSave);
          expect(shown, `${language} ${operation} ${code}`).not.toContain('Raw backend English');
        }
      }
      expect(send).not.toHaveBeenCalled();
    },
  );
});
