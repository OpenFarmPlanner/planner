import { describe, expect, it } from 'vitest';
import type { SeedDemand } from '../api/types';
import {
  getPackageBlockerTooltip,
  getPackageCellState,
  getDisplayedPackageCellState,
  getRequiredAmountDiagnostic,
  getSeedDemandInputLinks,
  hasPackageInformation,
  seedDemandInputPath,
  type SeedDemandTranslator,
} from '../pages/seedDemandDiagnostics';

const translations: Record<string, string> = {
  'seedDemand.requiredAmountUnavailable': 'Nicht berechenbar ({{reason}})',
  'seedDemand.requiredAmountUnavailableTooltip': 'Fehlende Angabe: {{reason}}.',
  'seedDemand.requiredAmountUnavailableMultipleTooltip': 'Fehlende Angaben: {{reasons}}.',
  'plantingPlans:validation.cultivationTypeRequired': 'Anbauart ist ein Pflichtfeld',
  'seedDemand.calculationBlockers.missingSeedRate': 'Aussaatmenge fehlt',
  'seedDemand.calculationBlockers.missingArea': 'Beetfläche fehlt',
  'seedDemand.calculationBlockers.missingPlantQuantity': 'Pflanzenanzahl fehlt',
  'seedDemand.calculationBlockers.missingRowSpacing': 'Reihenabstand fehlt',
  'seedDemand.calculationBlockers.missingTkg': 'TKG fehlt',
  'seedDemand.calculationBlockers.missingData': 'notwendige Angaben fehlen',
  'seedDemand.packageBlockers.requiredAmountUnavailable': 'Kein Packungsvorschlag. {{details}}',
  'seedDemand.packageBlockers.unitConversionUnavailable': 'Einheiten nicht umrechenbar.',
  'seedDemand.packageBlockers.noMatchingPackageSizes': 'Keine passende Packungsgröße.',
  'seedDemand.noSupplierConfiguredTooltip': 'Keine Lieferantendaten.',
  'seedDemand.supplierNotSelectedTooltip': 'Kein Lieferant ausgewählt.',
  'seedDemand.noPackagesAvailableTooltip': 'Keine Packungsgrößen hinterlegt.',
  'seedDemand.inputCrop': 'Kultur #{{id}}',
  'seedDemand.inputActions.area': 'Beetfläche ergänzen',
  'seedDemand.inputActions.rowSpacing': 'Reihenabstand ergänzen',
  'seedDemand.inputActions.distanceWithinRow': 'Abstand in der Reihe ergänzen',
  'seedDemand.inputActions.tkg': 'TKG ergänzen',
  'seedDemand.inputActions.other': 'Angabe ergänzen',
  'fields:graphical.cropLayout.planNumber': 'Anbauplan #{{id}}',
};

const t: SeedDemandTranslator = (key, options = {}) => Object.entries(options).reduce(
  (text, [name, value]) => text.replace(`{{${name}}}`, String(value)),
  translations[key] ?? key,
);

const row = (overrides: Partial<SeedDemand>): SeedDemand => ({
  crop_id: 1,
  crop_name: 'Test',
  total_grams: null,
  required_amount_value: null,
  required_amount_unit: 'g',
  warning: null,
  ...overrides,
});

describe('seed demand diagnostics', () => {
  it('opens the cultivation-type control of the affected plan in its source season', () => {
    expect(seedDemandInputPath({ plan_id: 17, season_id: 4, field: 'cultivation_type' })).toBe(
      '/app/planting-plans?planId=17&edit=true&demandField=cultivation_type&sourceSeason=4',
    );
  });


  it.each([
    ['missing_cultivation_type', 'Anbauart ist ein Pflichtfeld'],
    ['missing_seed_rate', 'Aussaatmenge fehlt'],
    ['missing_area', 'Beetfläche fehlt'],
    ['missing_plant_quantity', 'Pflanzenanzahl fehlt'],
    ['missing_row_spacing', 'Reihenabstand fehlt'],
    ['missing_tkg', 'TKG fehlt'],
  ])('renders the visible blocker for %s', (blocker, expected) => {
    expect(getRequiredAmountDiagnostic(row({ calculation_blockers: [blocker] }), t)?.displayText)
      .toBe(expected);
  });

  it('uses stable precedence and lists every missing input in the tooltip', () => {
    const diagnostic = getRequiredAmountDiagnostic(row({
      calculation_blockers: ['missing_row_spacing', 'missing_area'],
    }), t);

    expect(diagnostic?.displayText).toBe('Beetfläche fehlt, Reihenabstand fehlt');
    expect(diagnostic?.tooltipText).toBe('Fehlende Angaben: Beetfläche fehlt, Reihenabstand fehlt.');
  });

  it.each([
    ['required_amount_unavailable', 'Kein Packungsvorschlag. Fehlende Angabe: Beetfläche fehlt.'],
    ['supplier_data_missing', 'Keine Lieferantendaten.'],
    ['supplier_not_selected', 'Kein Lieferant ausgewählt.'],
    ['package_sizes_missing', 'Keine Packungsgrößen hinterlegt.'],
    ['unit_conversion_unavailable', 'Einheiten nicht umrechenbar.'],
    ['no_matching_package_sizes', 'Keine passende Packungsgröße.'],
  ])('uses the matching package tooltip for %s', (packageBlocker, expected) => {
    expect(getPackageBlockerTooltip(row({
      calculation_blockers: packageBlocker === 'required_amount_unavailable' ? ['missing_area'] : [],
      package_blocker: packageBlocker,
    }), t)).toBe(expected);
  });

  it('leaves normal calculated values without a required-amount diagnostic', () => {
    expect(getRequiredAmountDiagnostic(row({
      required_amount_value: 12.5,
      required_amount_unit: 'g',
    }), t)).toBeNull();
  });
});

describe('getPackageCellState', () => {
  it('returns "computed" when a package selection exists', () => {
    expect(getPackageCellState(row({
      required_amount_value: 10,
      package_suggestion: { selection: [{ size_value: 5, size_unit: 'g', count: 2 }] },
    } as Partial<SeedDemand>))).toBe('computed');
  });

  it('returns "unavailableRequirement" when the required amount is missing', () => {
    expect(getPackageCellState(row({ required_amount_value: null }))).toBe('unavailableRequirement');
  });

  it('returns "chooseSupplier" when no supplier data is available', () => {
    expect(getPackageCellState(row({
      required_amount_value: 10,
      supplier_options: [],
    } as Partial<SeedDemand>))).toBe('chooseSupplier');
  });

  it('returns "calculationError" for a non-actionable blocker', () => {
    expect(getPackageCellState(row({ package_blocker: 'unit_conversion_unavailable' }))).toBe('calculationError');
  });
});

describe('package information', () => {
  it('asks for the package sizes of the selected offer even while the total is blocked', () => {
    const blocked = row({
      supplier_options: [{ supplier_id: 10, supplier_name: 'Nord', offer_id: 27 }],
      selected_supplier_id: 10,
      seed_packages: [],
      package_blocker: 'required_amount_unavailable',
    });
    expect(getDisplayedPackageCellState(blocked)).toBe('notConfigured');
    expect(hasPackageInformation(blocked)).toBe(true);
  });

  it('has nothing to add when the reason is shown in another column', () => {
    expect(hasPackageInformation(row({ package_blocker: 'required_amount_unavailable' }))).toBe(false);
    expect(hasPackageInformation(row({
      required_amount_value: 10,
      supplier_options: [{ supplier_id: 10, supplier_name: 'Nord' }, { supplier_id: 11, supplier_name: 'Süd' }],
    }))).toBe(false);
  });
});

describe('getSeedDemandInputLinks', () => {
  const context = {
    cropLabels: new Map([[1, 'Erbse (Early)'], [2, 'Erbse']]),
    formatDate: (isoDate: string) => isoDate.split('-').reverse().join('.'),
  };

  it('names field actions without an internal crop identifier', () => {
    const links = getSeedDemandInputLinks(row({}), [
      { crop_id: 1, field: 'row_spacing_m' },
      { crop_id: 1, field: 'distance_within_row_m' },
    ], t, context);
    expect(links.map(link => link.label)).toEqual(['Reihenabstand ergänzen', 'Abstand in der Reihe ergänzen']);
    expect(links[0].path).toBe('/app/crops?cropId=1&action=edit&focus=row_spacing_m');
  });

  it('names the inherited source crop, and its identifier only when the name is unknown', () => {
    const labels = getSeedDemandInputLinks(row({}), [
      { crop_id: 2, field: 'row_spacing_m' },
      { crop_id: 99, field: 'tkg_unknown' },
    ], t, context).map(link => link.label);
    expect(labels).toEqual(['Reihenabstand ergänzen\u00a0· Erbse', 'Angabe ergänzen\u00a0· Kultur #99']);
  });

  it('tells plans apart by area and date and keeps the plan number for exact duplicates', () => {
    const plan = (planId: number, date: string | null, area: string | null = 'Beet 1') => ({
      plan_id: planId, season_id: 7, field: 'area_usage_sqm', area_name: area, planting_date: date,
    });
    const labels = getSeedDemandInputLinks(row({}), [
      plan(83, '2026-04-01'), plan(86, '2026-04-02'), plan(90, '2026-04-02'), plan(91, null, null),
    ], t, context).map(link => link.label);
    expect(labels).toEqual([
      'Beetfläche ergänzen\u00a0· Beet 1\u00a0· 01.04.2026',
      'Beetfläche ergänzen\u00a0· Beet 1\u00a0· 02.04.2026\u00a0· Anbauplan #86',
      'Beetfläche ergänzen\u00a0· Beet 1\u00a0· 02.04.2026\u00a0· Anbauplan #90',
      'Beetfläche ergänzen\u00a0· Anbauplan #91',
    ]);
  });

  it('names the supplier of an offer input', () => {
    const offerRow = row({ supplier_options: [{ supplier_id: 10, supplier_name: 'Saatgut Nord', offer_id: 27 }] });
    expect(getSeedDemandInputLinks(offerRow, [
      { crop_id: 1, offer_id: 27, field: 'thousand_kernel_weight_g' },
    ], t, context)).toEqual([{
      label: 'TKG ergänzen\u00a0· Saatgut Nord',
      path: '/app/crops?cropId=1&offer=27',
      // Seed demand opens this offer in place; the path stays the Cultures deep link.
      offer: { cropId: 1, offerId: 27 },
    }]);
  });
});
