import { describe, expect, it } from 'vitest';
import {
  formatHistoryChangeValue,
  getBatchSummary,
  getCropFieldLabel,
  getCropHistoryRestoreError,
  getHistoryChangeFieldLabel,
  getHistoryActorLabel,
  getHistoryEntryMeta,
  getHistoryEntryTarget,
  getHistoryEntryTitle,
  getImportUndoPreviewLines,
  getImportUndoTextKeys,
  isBatchGroupEntry,
  isCurrentHistoryEntry,
  showsCropImportCaption,
} from '../pages/cropsHistoryUtils';
import i18n from '../i18n';
import type { CropHistoryEntry } from '../api/types';
import { SUPPORTED_LANGUAGES } from '../i18n/languages';
import { testMeasurements } from './helpers/measurements';

const t = i18n.getFixedT('de', 'crops');

function buildEntry(partial: Partial<CropHistoryEntry>): CropHistoryEntry {
  return {
    history_id: 1,
    history_date: '2026-03-23T14:48:00.000Z',
    history_type: 'snapshot',
    history_user: null,
    summary: '',
    ...partial,
  };
}

describe('cropsHistoryUtils', () => {
  it.each(SUPPORTED_LANGUAGES.map(({ code }) => code))('names a missing history reference in %s', (language) => {
    const translate = i18n.getFixedT(language, 'crops');
    const field = translate('history.fieldLabels.cropSpecies');
    const error = {
      isAxiosError: true,
      response: { status: 409, data: { code: 'crop_restore_reference_unavailable', field: 'crop_species_id' } },
    };
    expect(getCropHistoryRestoreError(error, translate, testMeasurements())).toBe(
      translate('history.restoreErrors.reference', { field }),
    );
    expect(getCropHistoryRestoreError(error, translate, testMeasurements())).toContain(field);
    expect(getCropHistoryRestoreError({
      isAxiosError: true,
      response: { status: 409, data: { code: 'crop_restore_image_unavailable' } },
    }, translate, testMeasurements())).toBe(translate('history.restoreErrors.image'));
  });

  it('builds a localized title with object label and display name', () => {
    const entry = buildEntry({
      object_type: 'crop',
      object_display_name: 'Bijella',
      action: 'updated',
    });

    expect(getHistoryEntryTitle(entry, t)).toBe('Kultur „Bijella“ bearbeitet');
  });

  it('falls back to generic localized labels for unknown object type and missing name', () => {
    const entry = buildEntry({
      object_type: 'unknown_type',
      object_display_name: null,
      action: 'created',
    });

    expect(getHistoryEntryTitle(entry, t)).toBe('Eintrag erstellt');
  });

  it('prefers actor_label over history_user and falls back to unknown user', () => {
    const withActor = buildEntry({ actor_label: 'Martin Stipsitz', history_user: 'ignored@example.com' });
    const withHistoryUser = buildEntry({ actor_label: '', history_user: 'user@example.com' });
    const withoutActor = buildEntry({ actor_label: '', history_user: null });

    const unknownUser = t('history.unknownUser');
    expect(getHistoryActorLabel(withActor, unknownUser, t)).toBe('Martin Stipsitz');
    expect(getHistoryActorLabel(withHistoryUser, unknownUser, t)).toBe('user@example.com');
    expect(getHistoryActorLabel(withoutActor, unknownUser, t)).toBe('Unbekannter Nutzer');
  });

  it('builds metadata line with explicit version timestamp wording', () => {
    const entry = buildEntry({
      actor_label: 'Martin Stipsitz',
      history_date: '2026-03-23T14:48:00.000Z',
    });

    const meta = getHistoryEntryMeta(entry, t);
    expect(meta).toContain('Version vom');
  });

  it('builds crop links from crop_id and summary fallback', () => {
    const withCropId = buildEntry({
      object_type: 'crop',
      crop_id: 42,
      summary: 'Crop #42 updated',
    });
    const withSummaryId = buildEntry({
      object_type: 'crop',
      summary: 'Crop #7 updated',
    });

    expect(getHistoryEntryTarget(withCropId)).toBe('/app/crops?cropId=42');
    expect(getHistoryEntryTarget(withSummaryId)).toBe('/app/crops?cropId=7');
  });

  it('builds planting plan link and returns null for unsupported types', () => {
    const plantingPlanEntry = buildEntry({
      object_type: 'planting_plan',
      summary: 'PlantingPlan #3 created',
    });
    const unsupportedEntry = buildEntry({
      object_type: 'field',
      summary: 'Field #2 updated',
    });

    expect(getHistoryEntryTarget(plantingPlanEntry)).toBe('/app/planting-plans');
    expect(getHistoryEntryTarget(unsupportedEntry)).toBeNull();
  });

  it('treats any batch entry as a group and plain revisions as not', () => {
    const child = buildEntry({ object_type: 'planting_plan', action: 'deleted' });
    expect(isBatchGroupEntry(buildEntry({ is_batch: true, children: [child] }))).toBe(true);
    expect(isBatchGroupEntry(buildEntry({ is_batch: true, children: [child, child] }))).toBe(true);
    expect(isBatchGroupEntry(buildEntry({ children: [child, child] }))).toBe(false);
  });

  it('summarizes a season-delete batch with per-action planting-plan counts', () => {
    const entry = buildEntry({
      is_batch: true,
      batch_operation_type: 'season_delete',
      batch_context: { season_label: '25/26' },
      children: [
        buildEntry({ object_type: 'season', action: 'deleted' }),
        buildEntry({ object_type: 'planting_plan', action: 'deleted' }),
        buildEntry({ object_type: 'planting_plan', action: 'deleted' }),
      ],
    });

    expect(getBatchSummary(entry, t)).toBe('Saison 25/26 gelöscht: 2 Anbaupläne gelöscht');
  });

  it('summarizes a season copy-data batch', () => {
    const entry = buildEntry({
      is_batch: true,
      batch_operation_type: 'season_copy_data',
      batch_context: { source_season_label: '24/25', target_season_label: '25/26' },
      children: [
        buildEntry({ object_type: 'planting_plan', action: 'created' }),
      ],
    });

    expect(getBatchSummary(entry, t)).toBe('Daten aus Saison 24/25 übernommen: 1 Anbauplan neu angelegt');
  });

  it('formats crop history change labels and values', () => {
    const change = {
      field: 'expected_yield',
      old_value: 2.5,
      new_value: 3,
    };

    expect(getHistoryChangeFieldLabel(change, t, testMeasurements())).toBe('Erwarteter Ertrag');
    expect(formatHistoryChangeValue(change.old_value, change.field, t, testMeasurements())).toBe('2,5 kg');
    expect(formatHistoryChangeValue(change.new_value, change.field, t, testMeasurements())).toBe('3 kg');
  });
});

describe('isCurrentHistoryEntry', () => {
  it('trusts the backend flag wherever the entry sits in the list', () => {
    expect(isCurrentHistoryEntry(buildEntry({ is_current_version: true }), 5)).toBe(true);
    expect(isCurrentHistoryEntry(buildEntry({ is_current_version: false }), 0)).toBe(false);
  });

  it('falls back to "the newest row" when the backend did not say', () => {
    expect(isCurrentHistoryEntry(buildEntry({}), 0)).toBe(true);
    expect(isCurrentHistoryEntry(buildEntry({}), 1)).toBe(false);
  });
});

describe('formatHistoryChangeValue', () => {
  const value = (raw: unknown, field: string): string => formatHistoryChangeValue(raw, field, t, testMeasurements());

  it.each(SUPPORTED_LANGUAGES.map(({ code }) => code))('shows plant-health names, origins and distinct catalogue identities in %s', code => {
    const translate = i18n.getFixedT(code, 'crops');
    const first = '00000000-0000-0000-0000-000000000001';
    const second = '00000000-0000-0000-0000-000000000002';
    const display = formatHistoryChangeValue({ entries: [
      { name: 'Same name' }, { name: 'Same name', catalogue_identity: first }, { name: 'Same name', catalogue_identity: second },
    ] }, 'plant_health', translate, testMeasurements());
    expect(display).toBe(`Same name · ${translate('plantHealth.local')}; Same name · ${translate('plantHealth.catalogue')} (${first}); Same name · ${translate('plantHealth.catalogue')} (${second})`);
    expect(getHistoryChangeFieldLabel({ field: 'plant_health', old_value: null, new_value: null }, translate, testMeasurements())).toBe(translate('plantHealth.label'));
    expect(formatHistoryChangeValue(null, 'plant_health', translate, testMeasurements())).toBe(translate('plantHealth.unspecified'));
    expect(formatHistoryChangeValue({ entries: [] }, 'plant_health', translate, testMeasurements())).toBe(translate('plantHealth.emptySelection'));
    expect(translate('plantHealth.unspecified')).not.toBe(translate('plantHealth.emptySelection'));
  });

  it('handles malformed historical plant-health objects without rendering raw JSON', () => {
    for (const raw of [{ entries: [null] }, { entries: [{}] }, { entries: 3 }, {}]) {
      expect(value(raw, 'plant_health')).toBe(t('history.complexValue'));
    }
  });

  it('renders every kind of empty as the same placeholder', () => {
    expect(value(null, 'name')).toBe('Nicht gesetzt');
    expect(value(undefined, 'name')).toBe('Nicht gesetzt');
    expect(value('', 'name')).toBe('Nicht gesetzt');
  });

  it('keeps zero and false, which are values rather than emptiness', () => {
    expect(value(0, 'expected_yield')).toBe('0 kg');
    expect(value(0.004, 'expected_yield')).toBe('0,004 kg');
    expect(value('0.004', 'expected_yield')).toBe('0,004 kg');
    expect(value('1.230', 'expected_yield')).toBe('1,23 kg');
    expect(value(false, 'seeding_requirement')).toBe('Nein');
    expect(value(true, 'seeding_requirement')).toBe('Ja');
  });

  it('converts the metre-based fields to centimetres for display', () => {
    // Lengths are stored in SI metres; the form shows centimetres.
    expect(value(0.25, 'distance_within_row_m')).toBe('25 cm');
    expect(value(0.5, 'row_spacing_m')).toBe('50 cm');
    expect(value(0.015, 'sowing_depth_m')).toBe('1,5 cm');
  });

  it('appends the unit each numeric field is measured in', () => {
    expect(value(3.5, 'thousand_kernel_weight_g')).toBe('3,5 g');
    expect(value(10, 'sowing_calculation_safety_percent')).toBe('10 %');
    expect(value(10, 'sowing_calculation_safety_percent_direct')).toBe('10 %');
  });

  it('leaves a plain number unitless and formats it in German notation', () => {
    expect(value(45, 'growth_duration_days')).toBe('45');
    expect(value(1234.5, 'growth_duration_days')).toBe('1.234,5');
    expect(value(1.23456, 'growth_duration_days')).toBe('1,235');
  });

  it('translates the enum fields instead of showing the stored token', () => {
    expect(value('direct_sowing', 'cultivation_type')).toBe('Direktsaat');
    expect(value('pre_cultivation', 'cultivation_type')).toBe('Pflanzung');
    expect(value('per_sqm', 'harvest_method')).toBe('Pro m²');
    expect(value('per_plant', 'harvest_method')).toBe('Pro Pflanze');
    expect(value('high', 'nutrient_demand')).toBe('Starkzehrer');
    expect(value('f1_hybrid', 'seed_type')).toBe('F1-Hybrid');
    expect(value('open_pollinated', 'seed_type')).toBe('Samenfest');
  });

  it('passes an unknown enum token through rather than blanking the row', () => {
    expect(value('etwas_neues', 'cultivation_type')).toBe('etwas_neues');
    expect(value('etwas_neues', 'nutrient_demand')).toBe('etwas_neues');
  });

  it('renders a cultivation type list as a joined, translated list', () => {
    expect(value(['direct_sowing', 'pre_cultivation'], 'cultivation_types'))
      .toBe('Direktsaat, Pflanzung');
  });

  it('renders an empty cultivation_types list and other empty arrays as the empty placeholder (#2790)', () => {
    expect(value([], 'cultivation_types')).toBe('Nicht gesetzt');
    expect(value([], 'germination_types')).toBe('Nicht gesetzt');
    expect(value([], 'supplier_names')).toBe('Nicht gesetzt');
  });

  it('renders seed rate units with their symbol, on every unit field', () => {
    expect(value('g_per_m2', 'seed_rate_unit')).toBe('g / m²');
    expect(value('seeds_per_lfm', 'seed_rate_direct_unit')).toBe('Korn / lfm');
    expect(value('seeds_per_plant', 'seed_rate_pre_cultivation_unit')).toBe('Korn / Pflanze');
    expect(value('unbekannt', 'seed_rate_unit')).toBe('unbekannt');
  });

  it('spells out the per-method seed rates instead of dumping the object', () => {
    expect(value(
      { direct_sowing: { value: 2.5, unit: 'g_per_m2' } },
      'seed_rate_by_cultivation',
    )).toBe('Direktsaat: 2,5 g / m²');
  });

  it('skips seed rate methods that carry no numeric value', () => {
    expect(value(
      { direct_sowing: { value: 2, unit: 'g_per_m2' }, pre_cultivation: { unit: 'g_per_m2' } },
      'seed_rate_by_cultivation',
    )).toBe('Direktsaat: 2 g / m²');
  });

  it('falls back to the placeholder when no seed rate method is usable', () => {
    expect(value({}, 'seed_rate_by_cultivation')).toBe('Nicht gesetzt');
    expect(value([], 'seed_rate_by_cultivation')).toBe('Nicht gesetzt');
    expect(value('unsinn', 'seed_rate_by_cultivation')).toBe('Nicht gesetzt');
  });

  it('renders the creation pseudo-field as its own message', () => {
    expect(value('irgendwas', 'created')).toBe('Erstellt');
  });

  it('summarises an object it has no formatter for, rather than showing [object Object]', () => {
    expect(value({ a: 1 }, 'notes')).toBe('Details geändert');
  });

  it('shows measurements in the project units (#3231)', () => {
    const us = testMeasurements('us_customary', 'en-US');
    const shown = (raw: unknown, field: string, values?: Record<string, unknown>) => (
      formatHistoryChangeValue(raw, field, t, us, values)
    );
    expect(shown(0.0635, 'row_spacing_m')).toContain('2.5');
    expect(getHistoryChangeFieldLabel({ field: 'row_spacing_m' }, t, us)).toContain('in');
    expect(shown(us.toMetric(1.5, 'yieldPerArea'), 'expected_yield', { harvest_method: 'per_sqm' })).toBe('1.5 lb/ft²');
    expect(shown(us.toMetric(1.5, 'weight'), 'expected_yield', { harvest_method: 'per_plant' })).toBe('1.5 lb pro Pflanze');
    // Without its harvest method the unit of a yield is unknown: it stays metric and says so.
    expect(shown(3, 'expected_yield')).toBe('3 kg');
    expect(shown({ direct_sowing: { value: us.toMetric(1.25, 'seedWeightPerArea'), unit: 'g_per_m2' } }, 'seed_rate_by_cultivation'))
      .toBe('Direktsaat: 1.25 oz/100 ft²');
  });

  it('formats each item of a plain array with the same field rules', () => {
    expect(value([1.5, 2.5], 'expected_yield')).toBe('1,5 kg, 2,5 kg');
  });
});

describe('getHistoryChangeFieldLabel', () => {
  it('falls back rather than showing the raw column name', () => {
    expect(getHistoryChangeFieldLabel({ field: 'irgendwas' }, t, testMeasurements())).toBe('Feld');
  });

  it('distinguishes primary cultivation type from cultivation types (#2790)', () => {
    expect(getHistoryChangeFieldLabel({ field: 'cultivation_type' }, t, testMeasurements())).toBe('Primäre Anbauart');
    expect(getHistoryChangeFieldLabel({ field: 'cultivation_types' }, t, testMeasurements())).toBe('Anbauarten');
  });

  it.each(SUPPORTED_LANGUAGES.map(({ code }) => code))(
    'gives cultivation_type and cultivation_types distinct labels and formats empty lists in %s (#2790)',
    (language) => {
      const translate = i18n.getFixedT(language, 'crops');
      const primaryLabel = getCropFieldLabel('cultivation_type', translate, testMeasurements());
      const listLabel = getCropFieldLabel('cultivation_types', translate, testMeasurements());
      expect(primaryLabel).toBe(translate('library.publishWizard.comparison.fields.cultivation_type'));
      expect(listLabel).toBe(translate('library.publishWizard.comparison.fields.cultivation_types'));
      expect(primaryLabel).not.toBe(listLabel);
      expect(formatHistoryChangeValue([], 'cultivation_types', translate, testMeasurements())).toBe(translate('history.emptyValue'));
    },
  );
});

describe('growing methods in the history (#2912)', () => {
  it('labels the crop list and a plan choice and shows method names instead of raw objects', () => {
    expect(getHistoryChangeFieldLabel({ field: 'growing_methods' }, t, testMeasurements())).toBe('Anbauverfahren');
    expect(getHistoryChangeFieldLabel({ field: 'growing_method_id' }, t, testMeasurements())).toBe('Anbauverfahren');
    expect(formatHistoryChangeValue([
      { id: 1, name: 'Saatzwiebel', timing_windows: [] },
      { id: 2, name: 'Perlzwiebel', timing_windows: [] },
    ], 'growing_methods', t, testMeasurements())).toBe('Saatzwiebel; Perlzwiebel');
    expect(formatHistoryChangeValue([], 'growing_methods', t, testMeasurements())).toBe(t('history.emptyValue'));
  });
});

describe('getHistoryActorLabel', () => {
  it('skips a blank value at every level rather than rendering whitespace', () => {
    const blank = buildEntry({ actor_label: '  ', history_user: '  ' });

    expect(getHistoryActorLabel(blank, t('history.unknownUser'), t)).toBe('Unbekannter Nutzer');
  });

  it.each(SUPPORTED_LANGUAGES.map(({ code }) => code))(
    'names the API token or MCP connection of an agent change in %s',
    (language) => {
      const translate = i18n.getFixedT(language, 'crops');
      const entry = buildEntry({
        actor_label: 'Martin',
        actor_origin: { kind: 'mcp_connection', name: 'Claude' },
      });

      const label = getHistoryActorLabel(entry, translate('history.unknownUser'), translate);

      expect(label).toBe(translate('history.actorViaConnection', { actor: 'Martin', connection: 'Claude' }));
      expect(label).toContain('Martin');
      expect(label).toContain('Claude');
      expect(label).not.toBe('Martin');
    },
  );

  it('names the crop library for a crop revision of an automatic library change (#2762)', () => {
    const automatic = buildEntry({ actor_kind: 'crop_library' });
    const byMember = buildEntry({ actor_kind: 'crop_library', actor_label: 'Martin' });

    expect(getHistoryActorLabel(automatic, t('history.unknownUser'), t)).toBe('Kulturbibliothek');
    expect(getHistoryActorLabel(byMember, t('history.unknownUser'), t)).toBe('Martin');
  });

  it('keeps manual changes labelled with the account alone', () => {
    const manual = buildEntry({ actor_label: 'Martin' });
    const blankOrigin = buildEntry({
      actor_label: 'Martin', actor_origin: { kind: 'api_token', name: '  ' },
    });

    expect(getHistoryActorLabel(manual, t('history.unknownUser'), t)).toBe('Martin');
    expect(getHistoryActorLabel(blankOrigin, t('history.unknownUser'), t)).toBe('Martin');
  });
});

describe('getBatchSummary', () => {
  const plan = (action: string) => buildEntry({ object_type: 'planting_plan', action });

  it('describes crop deletion and recovery without trash terminology', () => {
    expect(getBatchSummary(buildEntry({
      is_batch: true, batch_operation_type: 'crop_bulk_delete', batch_context: { deleted_count: 1 },
    }), t)).toBe('1 Eintrag gelöscht');
    expect(getBatchSummary(buildEntry({
      is_batch: true, batch_operation_type: 'crop_bulk_undelete', batch_context: { restored_count: 2 },
    }), t)).toBe('2 Einträge wiederhergestellt');
  });

  it('names a seasonal removal and its Undo in history', () => {
    const context = { action: 'retirement', name: 'Beet 3', season_label: '2027' };
    expect(getBatchSummary(buildEntry({
      is_batch: true, batch_operation_type: 'geometry_change', batch_context: context,
    }), t)).toBe('Beet 3 ab Saison 2027 entfernt');
    expect(getBatchSummary(buildEntry({
      is_batch: true, batch_operation_type: 'batch_reverted',
      batch_context: { ...context, reverted_operation_type: 'geometry_change' },
    }), t)).toBe('Wiederhergestellt: Beet 3 ab Saison 2027 entfernt');
    expect(getBatchSummary(buildEntry({
      is_batch: true, batch_operation_type: 'geometry_change',
      batch_context: { action: 'physical_change', name: 'Beet 3', season_label: '2027' },
    }), t)).toBe('Maße von Beet 3 geändert');
  });

  it('names a growing-area removal by its area or count', () => {
    expect(getBatchSummary(buildEntry({
      is_batch: true, batch_operation_type: 'area_removal', batch_context: { name: 'Beet 3', count: 1 },
    }), t)).toBe('Beet 3 entfernt');
    expect(getBatchSummary(buildEntry({
      is_batch: true, batch_operation_type: 'area_removal', batch_context: { name: '', count: 3 },
    }), t)).toBe('3 Anbauflächen entfernt');
  });

  it('names a plant move that divided harvest shares by plant count, and its Undo', () => {
    const shares = { individual_move: true, harvest_allocation: 'plant_count' };
    expect(getBatchSummary(buildEntry({
      is_batch: true, batch_operation_type: 'individual_placement', batch_context: shares,
      children: [plan('created'), plan('updated')],
    }), t)).toBe('Einzelpflanzen verschoben, Ernteanteile nach Pflanzenzahl verteilt: '
      + '1 Anbauplan neu angelegt, 1 Anbauplan bearbeitet');
    expect(getBatchSummary(buildEntry({
      is_batch: true, batch_operation_type: 'batch_reverted',
      batch_context: { individual_move: true, reverted_operation_type: 'individual_placement' },
    }), t)).toBe('Wiederhergestellt: Einzelpflanzen verschoben');
    expect(getBatchSummary(buildEntry({
      is_batch: true, batch_operation_type: 'individual_placement', batch_context: {},
    }), t)).toBe('Einzelpflanzen platziert');
  });

  it('names a crop species review and its Undo (#2762)', () => {
    const review = buildEntry({
      is_batch: true,
      batch_operation_type: 'crop_import',
      batch_context: { source: 'library_species_review', applied_count: 2, kept_count: 1, updated_count: 3 },
    });
    expect(getBatchSummary(review, t)).toBe('Kulturart-Prüfung: 3 Kulturen');
    expect(getImportUndoTextKeys(review).action).toBe('history.import.undoChange');
    expect(showsCropImportCaption(review)).toBe(true);
    expect(getBatchSummary(buildEntry({
      is_batch: true,
      batch_operation_type: 'batch_reverted',
      batch_context: { reverted_operation_type: 'crop_import', source: 'library_species_review' },
    }), t)).toBe('Kulturart-Prüfung rückgängig gemacht');
  });

  it('names a crop library swap applied automatically, its actor and its Undo (#2762)', () => {
    const automatic = buildEntry({
      is_batch: true,
      batch_operation_type: 'crop_import',
      batch_context: { source: 'library_species_review', automatic: true, applied_count: 4, updated_count: 4 },
    });
    expect(getBatchSummary(automatic, t)).toBe('Kulturbibliothek: 4 Kulturen automatisch umgestellt');
    expect(getHistoryActorLabel(automatic, t('history.unknownUser'), t)).toBe('Kulturbibliothek');
    expect(getImportUndoTextKeys(automatic).action).toBe('history.import.undoChange');
    expect(getBatchSummary(buildEntry({
      is_batch: true,
      batch_operation_type: 'batch_reverted',
      batch_context: { reverted_operation_type: 'crop_import', source: 'library_species_review', automatic: true },
    }), t)).toBe('Automatische Umstellung der Kulturbibliothek rückgängig gemacht');
  });

  it('falls back for an operation type it does not know', () => {
    expect(getBatchSummary(buildEntry({ is_batch: true, batch_operation_type: 'etwas_neues' }), t))
      .toBe('Mehrere Änderungen');
  });

  it('shows the base text alone when no planting plan was touched', () => {
    expect(getBatchSummary(buildEntry({
      is_batch: true,
      batch_operation_type: 'season_create',
      batch_context: { season_label: '25/26' },
    }), t)).toBe('Saison 25/26 erstellt');
  });

  it('lists the counts in a fixed order, not in the order the children arrived', () => {
    const summary = getBatchSummary(buildEntry({
      is_batch: true,
      batch_operation_type: 'season_copy_data',
      batch_context: { source_season_label: '24/25' },
      children: [plan('updated'), plan('created'), plan('deleted')],
    }), t);

    expect(summary).toBe(
      'Daten aus Saison 24/25 übernommen: 1 Anbauplan gelöscht, 1 Anbauplan neu angelegt, '
      + '1 Anbauplan bearbeitet',
    );
  });

  it('treats a child with no action as an update', () => {
    expect(getBatchSummary(buildEntry({
      is_batch: true,
      batch_operation_type: 'season_create',
      batch_context: { season_label: '25/26' },
      children: [buildEntry({ object_type: 'planting_plan' })],
    }), t)).toBe('Saison 25/26 erstellt: 1 Anbauplan bearbeitet');
  });

  it('describes a revert by naming the operation it undid', () => {
    expect(getBatchSummary(buildEntry({
      is_batch: true,
      batch_operation_type: 'batch_reverted',
      batch_context: { reverted_operation_type: 'season_delete', season_label: '25/26' },
    }), t)).toBe('Wiederhergestellt: Saison 25/26 gelöscht');
  });

  it('names created planting plans once without duplicating child counts', () => {
    const origin = { kind: 'mcp_connection' as const, name: 'Claude' };
    expect(getBatchSummary(buildEntry({
      is_batch: true,
      batch_operation_type: 'crop_import',
      actor_origin: origin,
      batch_context: { source: 'planting_plan_import', created_count: 1, updated_count: 0 },
      children: [plan('created')],
    }), t)).toBe('1 Anbauplan angelegt');

    expect(getBatchSummary(buildEntry({
      is_batch: true,
      batch_operation_type: 'crop_import',
      actor_origin: origin,
      batch_context: { source: 'planting_plan_import', created_count: 3, updated_count: 0 },
      children: [plan('created'), plan('created'), plan('created')],
    }), t)).toBe('3 Anbaupläne angelegt');

    expect(getBatchSummary(buildEntry({
      is_batch: true,
      batch_operation_type: 'crop_import',
      batch_context: { source: 'planting_plan_import', created_count: 1, updated_count: 0 },
      children: [plan('created')],
    }), t)).toBe('1 Anbauplan importiert');

    expect(getBatchSummary(buildEntry({
      is_batch: true,
      batch_operation_type: 'crop_import',
      batch_context: { source: 'planting_plan_import', created_count: 3, updated_count: 0 },
      children: [plan('created'), plan('created'), plan('created')],
    }), t)).toBe('3 Anbaupläne importiert');
  });

  it('distinguishes undone connection-created plans from undone file imports', () => {
    expect(getBatchSummary(buildEntry({
      is_batch: true,
      batch_operation_type: 'batch_reverted',
      batch_context: {
        reverted_operation_type: 'crop_import',
        source: 'planting_plan_import',
        created_count: 1,
        reverted_from_connection: true,
      },
    }), t)).toBe('Anlegen von 1 Anbauplan rückgängig gemacht');

    expect(getBatchSummary(buildEntry({
      is_batch: true,
      batch_operation_type: 'batch_reverted',
      batch_context: {
        reverted_operation_type: 'crop_import',
        source: 'planting_plan_import',
        created_count: 3,
        reverted_from_connection: true,
      },
    }), t)).toBe('Anlegen von 3 Anbauplänen rückgängig gemacht');

    expect(getBatchSummary(buildEntry({
      is_batch: true,
      batch_operation_type: 'batch_reverted',
      batch_context: {
        reverted_operation_type: 'crop_import',
        source: 'planting_plan_import',
        created_count: 3,
      },
    }), t)).toBe('Anbauplan-Import rückgängig gemacht');
  });

  it('controls crop-count captions, undo wording, and undo preview lines per source', () => {
    const origin = { kind: 'api_token' as const, name: 'Planungsskript' };
    const connectionPlans = buildEntry({
      is_batch: true,
      batch_operation_type: 'crop_import',
      actor_origin: origin,
      batch_context: { source: 'planting_plan_import', created_count: 3, updated_count: 0 },
    });
    const filePlans = buildEntry({
      is_batch: true,
      batch_operation_type: 'crop_import',
      batch_context: { source: 'planting_plan_import', created_count: 1, updated_count: 0 },
    });
    const planUpdate = buildEntry({
      is_batch: true,
      batch_operation_type: 'crop_import',
      actor_origin: origin,
      batch_context: { source: 'planting_plan_update', created_count: 0, updated_count: 1 },
    });
    const growingAreas = buildEntry({
      is_batch: true,
      batch_operation_type: 'crop_import',
      batch_context: { source: 'growing_area_import', created_count: 2, updated_count: 0 },
    });
    const cropImport = buildEntry({
      is_batch: true,
      batch_operation_type: 'crop_import',
      batch_context: { created_count: 2, updated_count: 1 },
    });
    const libraryUpdate = buildEntry({
      is_batch: true,
      batch_operation_type: 'crop_import',
      batch_context: { source: 'public_library_bulk_update', created_count: 0, updated_count: 3 },
    });

    expect(showsCropImportCaption(connectionPlans)).toBe(false);
    expect(showsCropImportCaption(filePlans)).toBe(false);
    expect(showsCropImportCaption(planUpdate)).toBe(false);
    expect(showsCropImportCaption(growingAreas)).toBe(false);
    expect(showsCropImportCaption(cropImport)).toBe(true);
    expect(showsCropImportCaption(libraryUpdate)).toBe(true);

    expect(getImportUndoTextKeys(connectionPlans).action).toBe('history.import.undoChange');
    expect(getImportUndoTextKeys(planUpdate).action).toBe('history.import.undoChange');
    expect(getImportUndoTextKeys(filePlans).action).toBe('history.import.undo');
    expect(getImportUndoTextKeys(growingAreas).action).toBe('history.import.undo');
    expect(getImportUndoTextKeys(cropImport).action).toBe('history.import.undo');

    expect(getImportUndoPreviewLines(connectionPlans, { created_count: 3, updated_count: 0 }, t))
      .toEqual(['3 neu angelegte Anbaupläne werden entfernt.']);
    expect(getImportUndoPreviewLines(filePlans, { created_count: 1, updated_count: 0 }, t))
      .toEqual(['1 neu angelegter Anbauplan wird entfernt.']);
    expect(getImportUndoPreviewLines(planUpdate, { created_count: 0, updated_count: 1 }, t))
      .toEqual(['Der Anbauplan wird auf seinen Stand vor dieser Änderung zurückgesetzt.']);
    expect(getImportUndoPreviewLines(growingAreas, { created_count: 2, updated_count: 0 }, t))
      .toEqual(['2 neu angelegte Anbauflächen werden entfernt.']);
    expect(getImportUndoPreviewLines(growingAreas, { created_count: 1, updated_count: 1 }, t))
      .toEqual([
        '1 neu angelegte Anbaufläche wird entfernt.',
        '1 bestehende Anbaufläche wird auf ihren Stand vor dem Import zurückgesetzt.',
      ]);
    expect(getImportUndoPreviewLines(cropImport, { created_count: 2, updated_count: 1 }, t))
      .toEqual([
        '2 neu angelegte Kulturen werden entfernt.',
        '1 bestehende Kultur wird auf ihren Stand vor dem Import zurückgesetzt.',
      ]);
  });

  it.each(SUPPORTED_LANGUAGES.map(({ code }) => code))(
    'formats all new planting-plan and growing-area history strings in %s',
    (language) => {
      const translate = i18n.getFixedT(language, 'crops');
      const origin = { kind: 'mcp_connection' as const, name: 'Claude' };
      for (const count of [0, 1, 2, 1_000_000]) {
        const created = getBatchSummary(buildEntry({
          is_batch: true,
          batch_operation_type: 'crop_import',
          actor_origin: origin,
          batch_context: { source: 'planting_plan_import', created_count: count },
        }), translate);
        const undone = getBatchSummary(buildEntry({
          is_batch: true,
          batch_operation_type: 'batch_reverted',
          batch_context: {
            reverted_operation_type: 'crop_import',
            source: 'planting_plan_import',
            created_count: count,
            reverted_from_connection: true,
          },
        }), translate);
        const planUndo = getImportUndoPreviewLines(buildEntry({
          is_batch: true,
          batch_operation_type: 'crop_import',
          batch_context: { source: 'planting_plan_import' },
        }), { created_count: count, updated_count: 0 }, translate);
        const areaUndo = getImportUndoPreviewLines(buildEntry({
          is_batch: true,
          batch_operation_type: 'crop_import',
          batch_context: { source: 'growing_area_import' },
        }), { created_count: count, updated_count: 0 }, translate);

        expect(created).toContain(String(count));
        expect(undone).toContain(String(count));
        expect(planUndo[0]).toContain(String(count));
        expect(areaUndo[0]).toContain(String(count));
      }
    },
  );
});

describe('getHistoryEntryTarget', () => {
  it('prefers the explicit crop id over one parsed out of the summary', () => {
    expect(getHistoryEntryTarget(buildEntry({
      object_type: 'crop', crop_id: 7, summary: 'Crop #42 updated',
    }))).toBe('/app/crops?cropId=7');
  });

  it('falls back to the crop list when no id can be found anywhere', () => {
    expect(getHistoryEntryTarget(buildEntry({ object_type: 'crop', summary: 'ohne Nummer' })))
      .toBe('/app/crops');
  });
});

describe('getHistoryEntryMeta', () => {
  it('renders the recorded actor or the localized unknown state beside the timestamp', () => {
    const withActor = getHistoryEntryMeta(buildEntry({ actor_label: 'Anna' }), t);
    const withoutActor = getHistoryEntryMeta(
      buildEntry({ actor_label: '', history_user: null }), t,
    );

    expect(withActor).toContain('Version vom');
    expect(withActor).toContain('Von Anna');
    expect(withoutActor).toContain('Version vom');
    expect(withoutActor).toContain('Von Unbekannter Nutzer');
  });

  it('names the connection of an API token change in the German metadata line', () => {
    const meta = getHistoryEntryMeta(buildEntry({
      actor_label: 'Martin', actor_origin: { kind: 'api_token', name: 'Planungsskript' },
    }), t);

    expect(meta).toContain('Von Martin über Planungsskript');
  });

  it('formats the timestamp in German regardless of the active language', () => {
    // `toLocaleString('de-DE')` is hardcoded, so an English UI still shows
    // German date formatting here.
    const meta = getHistoryEntryMeta(
      buildEntry({ history_date: '2026-03-23T14:48:00.000Z' }), t,
    );

    expect(meta).toContain('23.3.2026');
  });
});
