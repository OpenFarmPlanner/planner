import { describe, expect, it, vi } from 'vitest';
import i18n from '../i18n';
import { createHierarchyColumns } from '../components/hierarchy/HierarchyColumns';
import { createSiteConditionColumns } from '../components/hierarchy/SiteConditionColumns';
import { createParcelRotationColumn } from '../components/hierarchy/rotation/parcelRotationColumn';
import { resolveHierarchyCellLockReason } from '../components/hierarchy/utils/hierarchyLockedCells';
import type { HierarchyRow } from '../components/hierarchy/utils/types';
import {
  CULTIVATION_ENVIRONMENT_COLUMN_FIELD,
  INLINE_SITE_CONDITION_FIELDS,
} from '../components/hierarchy/utils/siteConditions';
import { resolvePlantingPlanCellLock } from '../planting-plans/plantingPlanLockedCells';
import type { Crop } from '../api/types';

const t = i18n.t.bind(i18n);

const SUPPORTED_LANGUAGES = ['de', 'en', 'fr', 'es', 'it', 'pt', 'nl', 'sv'] as const;

const isHierarchyEditable = (row: HierarchyRow, field: string, canEdit: boolean): boolean => {
  if (!canEdit || row.type === 'plantingPlan') return false;
  if (field === CULTIVATION_ENVIRONMENT_COLUMN_FIELD) return row.type === 'field' && !row.isNew;
  if ((INLINE_SITE_CONDITION_FIELDS as readonly string[]).includes(field)) return !row.isNew;
  return field === 'name' || field === 'length_m' || field === 'width_m';
};

describe('locked-cell reason completeness', () => {
  it('explains every locked column and row state in Growing Areas without a generic fallback', () => {
    const noop = vi.fn();
    const columns = [
      ...createHierarchyColumns(noop, noop, noop, noop, noop, noop, noop, noop, noop, t),
      createParcelRotationColumn(t, new Map(), 'ready'),
      ...createSiteConditionColumns(t),
    ];

    const rows: HierarchyRow[] = [
      { id: 'location-1', type: 'location', name: 'Hof', level: 0, locationId: 1, isNew: false },
      { id: 'location-new', type: 'location', name: '', level: 0, locationId: -1, isNew: true },
      { id: 'field-1', type: 'field', name: 'Nord', level: 1, fieldId: 1, locationId: 1, isNew: false },
      { id: 'field-new', type: 'field', name: '', level: 1, fieldId: -1, locationId: 1, isNew: true },
      { id: 'bed-1', type: 'bed', name: 'Beet 1', level: 2, bedId: 1, field: 1, locationId: 1, isNew: false },
      { id: 'bed-new', type: 'bed', name: '', level: 2, bedId: -1, field: 1, locationId: 1, isNew: true },
      { id: 'plan-1', type: 'plantingPlan', name: 'Salat', level: 3, bedId: 1, field: 1, locationId: 1, isNew: false },
    ];

    for (const canEdit of [true, false]) {
      for (const row of rows) {
        for (const column of columns) {
          if (column.field === 'notes' && row.type !== 'plantingPlan') {
            expect(resolveHierarchyCellLockReason(row, column.field, canEdit, t)).toBeNull();
            continue;
          }
          const locked = !column.editable || !isHierarchyEditable(row, column.field, canEdit);
          const reason = resolveHierarchyCellLockReason(row, column.field, canEdit, t);
          if (locked) {
            expect(reason, `Missing reason for ${row.type} (isNew=${Boolean(row.isNew)}, canEdit=${canEdit}) field=${column.field}`).toBeTruthy();
            expect(typeof reason).toBe('string');
            expect(reason?.trim().length).toBeGreaterThan(0);
          } else {
            expect(reason, `Unexpected reason for editable ${row.type} field=${column.field}`).toBeNull();
          }
        }
      }
    }
  });

  it('explains every locked cell state in Planting Plans across all modes and keeps actual harvests editable', () => {
    const baseCrop: Crop = {
      id: 1,
      name: 'Tomate',
      cultivation_types: ['pre_cultivation'],
      propagation_duration_days: 0,
      growth_duration_pre_cultivation_days: 60,
      harvest_duration_days: 30,
    } as Crop;

    const resolve = (
      row: Parameters<typeof resolvePlantingPlanCellLock>[0]['row'],
      field: string,
      dateMode: 'planned' | 'actual' | 'combined' = 'planned',
      options: {
        hasPlanned?: boolean;
        hasActual?: boolean;
        plannedDatesCount?: number | null;
        bedMetresReason?: string | null;
        expectedHarvestReason?: string | null;
        crop?: Crop;
      } = {},
    ) => resolvePlantingPlanCellLock({
      row,
      field,
      t,
      dateMode,
      hasActiveSeason: true,
      crop: options.crop ?? baseCrop,
      hasPlannedHarvestDate: () => Boolean(options.hasPlanned),
      hasActualHarvestDate: () => Boolean(options.hasActual),
      getPlannedHarvestDatesCount: () => options.plannedDatesCount ?? null,
      getMissingHarvestReasonText: () => 'Missing duration reason',
      getBedMetresReadOnlyReason: () => options.bedMetresReason ?? null,
      getExpectedHarvestReasonText: () => options.expectedHarvestReason ?? null,
    });

    const summaryFields = ['planting_pattern', 'season_status', 'expected_harvest', 'actual_harvest', 'crop_loss_count', 'row_count'];
    for (const field of summaryFields) {
      const lock = resolve({ id: 1, crop: 1 }, field);
      expect(lock?.reason, `Missing reason for summary field ${field}`).toBeTruthy();
      expect(lock?.originSeasonAction).toBe(false);
    }

    // Rows (#3210): where they are set, or why there are none.
    const key = (name: string): string => t(`plantingPlans:lockedCellReasons.${name}`);
    const layout = { kind: 'rows', x_m: 0, y_m: 0, width_m: 1, length_m: 2 } as const;
    expect(resolve({ id: 1, row_count: 4 }, 'row_count')?.reason).toBe(key('rowsInDetails'));
    expect(resolve({ id: 1, row_count: 4, layout }, 'row_count')?.reason).toBe(key('rowsInGraphic'));
    expect(resolve({ id: 1, row_count: null }, 'row_count')?.reason).toBe(`${key('noRows')} ${key('rowsInDetails')}`);
    expect(resolve({ id: 1, layout: { ...layout, kind: 'area' } }, 'row_count')?.reason).toBe(key('noRows'));
    expect(resolve({ id: 1, placement_mode: 'individual_parcel', parcel: 1 }, 'row_count')?.reason).toBe(key('individualRows'));
    expect(resolve({ id: 1, carried_over: true, row_count: 4 }, 'row_count')?.originSeasonAction).toBe(true);
    expect(resolve({ id: 1, carried_over: true }, 'row_count')?.reason).toContain(key('noRows'));

    // Expected harvest: blocker reason wins over the general explanation (#3204).
    const generalExpectedReason = t('plantingPlans:lockedCellReasons.expectedHarvest');
    expect(resolve({
      id: 1,
      crop: 1,
      expected_harvest: { quantity: null, unit: null, kilograms: null, blockers: ['missing_yield_rate', 'missing_yield_unit'] },
    }, 'expected_harvest', 'planned', {
      expectedHarvestReason: 'Erwarteter Ertrag fehlt oder ist ungültig · Ertragseinheit fehlt',
    })).toEqual({
      reason: 'Erwarteter Ertrag fehlt oder ist ungültig · Ertragseinheit fehlt',
      originSeasonAction: false,
    });
    expect(resolve({
      id: 1,
      crop: 1,
      expected_harvest: { quantity: '40', unit: 'kg', kilograms: '40', blockers: [] },
    }, 'expected_harvest', 'planned', { expectedHarvestReason: null })).toEqual({
      reason: generalExpectedReason,
      originSeasonAction: false,
    });
    expect(resolve({ id: 1, crop: 1 }, 'expected_harvest', 'planned', { expectedHarvestReason: '' })).toEqual({
      reason: generalExpectedReason,
      originSeasonAction: false,
    });

    // Individual plants (new & saved)
    for (const isNew of [true, false]) {
      const row = { id: isNew ? -1 : 1, isNew, placement_mode: 'individual_parcel' as const, parcel: 10 };
      const area = resolve(row, 'area_m2');
      expect(area?.reason).toContain('Einzelpflanzen');
      expect(resolve(row, 'bed_metres')?.reason).toBeTruthy();
      if (isNew) {
        expect(resolve(row, 'bed')).toBeNull();
      } else {
        expect(resolve(row, 'bed')?.reason).toBeTruthy();
      }
      expect(resolve(row, 'plants_count')).toBeNull();
    }

    // Direct area placement drawn in Graphic
    const directRow = { id: 2, placement_mode: 'area' as const, parcel: 10, layout: { kind: 'area', x_m: 0, y_m: 0, width_m: 1, length_m: 2 } as const };
    for (const field of ['bed', 'area_m2', 'plants_count', 'bed_metres']) {
      const lock = resolve(directRow, field);
      expect(lock?.reason, `Missing reason for direct area field ${field}`).toBeTruthy();
      expect(lock?.reason).not.toBe('Pflanzmuster bearbeiten');
    }

    // A bed layout moves with its plan or asks before it is removed, so the bed stays editable (#3505).
    for (const kind of ['area', 'rows'] as const) {
      const bedPlaced = { id: 20, bed: 10, placement_mode: 'area' as const, layout: { kind, x_m: 0, y_m: 0, width_m: 1, length_m: 2 } };
      expect(resolve(bedPlaced, 'bed')).toBeNull();
    }

    // Continued plan (including overwintering annuals)
    const continued = {
      id: 3,
      season: 2025,
      carried_over: true,
      origin_season_label: '2025',
      harvest_actual_occurrences: [{ year: 2026, planned_start_date: '2026-05-01', planned_end_date: '2026-06-01', actual_start_date: null, actual_end_date: null }],
    };
    for (const field of ['crop', 'cultivation_type', 'planning_type', 'bed', 'area_m2', 'plants_count', 'bed_metres', 'sowing_date', 'planting_date']) {
      const lock = resolve(continued, field);
      expect(lock?.reason, `Missing reason for continued field ${field}`).toContain('2025');
      expect(lock?.originSeasonAction).toBe(true);
    }
    // Notes stay open (#2057) and actual harvest dates stay editable in Actual / Combined (#1463).
    expect(resolve(continued, 'notes')).toBeNull();
    expect(resolve(continued, 'harvest_date', 'actual')).toBeNull();
    expect(resolve(continued, 'harvest_end_date', 'combined')).toBeNull();

    // Actual-only harvest and plannedDates list cases in planned mode must explain themselves with real keys.
    const actualOnly = resolve({ id: 4, crop: 1, planting_date: null, harvest_date: null, actual_harvest_start_date: '2026-06-05' }, 'harvest_date', 'planned', { hasActual: true });
    expect(typeof actualOnly?.reason).toBe('string');
    expect(actualOnly?.reason.length).toBeGreaterThan(0);
    expect(actualOnly?.reason).not.toContain('plantingPlans:');
    const plannedListNonEmpty = resolve({ id: 4, crop: 1, planning_type: 'perennial', planting_date: '2026-04-01', harvest_date: null }, 'harvest_date', 'planned', { plannedDatesCount: 2 });
    expect(plannedListNonEmpty?.reason).toBe(t('plantingPlans:actualDates.readOnlyReasons.calculated'));
    expect(plannedListNonEmpty?.reason).not.toContain('plantingPlans:');
    const plannedListEmpty = resolve({ id: 4, crop: 1, planning_type: 'perennial', planting_date: '2026-04-01', harvest_date: null }, 'harvest_date', 'planned', { plannedDatesCount: 0 });
    expect(plannedListEmpty?.reason).toBe(t('plantingPlans:actualDates.readOnlyReasons.noHarvestOccurrence'));
    expect(plannedListEmpty?.reason).not.toContain('plantingPlans:');

    // The harvest start moves the planting date unless one of these holds (#3212).
    const planned = { id: 4, crop: 1, planting_date: '2026-04-01', harvest_date: '2026-05-31' };
    expect(resolve(planned, 'harvest_date')).toBeNull();
    // A fixed date is explained and can be calculated again where it is locked (#3371).
    expect(resolve({ ...planned, harvest_date_is_explicit: true }, 'harvest_date')).toEqual({
      reason: 'Fest eingetragen. Der Erntebeginn wandert nicht mit, wenn du die Pflanzung verschiebst.',
      originSeasonAction: false,
      releaseField: 'harvest_date',
    });
    const fixedEnd = { ...planned, harvest_end_date: '2026-06-30', harvest_end_date_is_explicit: true };
    expect(resolve(fixedEnd, 'harvest_end_date')).toEqual({
      reason: 'Fest eingetragen. Das Ernteende wandert nicht mit, wenn du die Pflanzung verschiebst.',
      originSeasonAction: false,
      releaseField: 'harvest_end_date',
    });
    expect(resolve(fixedEnd, 'harvest_date')).toBeNull();
    // A carried-over plan is changed in its originating season only.
    const carriedFixed = resolve({ ...fixedEnd, carried_over: true }, 'harvest_end_date');
    expect(carriedFixed?.reason).toContain('Fest eingetragen.');
    expect(carriedFixed?.releaseField).toBeUndefined();
    // A copy that is not saved yet does not keep the fixed date of its source.
    expect(resolve({ ...fixedEnd, isNew: true }, 'harvest_end_date')?.releaseField).toBeUndefined();
    for (const recorded of ['actual_propagation_start_date', 'actual_sowing_date', 'actual_transplanting_date']) {
      expect(resolve({ ...planned, [recorded]: '2026-04-02' }, 'harvest_date')?.reason)
        .toBe('Der Erntebeginn lässt sich nicht mehr verschieben, weil Anzucht, Aussaat oder Pflanzung schon erfasst ist.');
    }
    expect(resolve({ ...planned, crop: 0, isNew: true }, 'harvest_date')?.reason).toBe('Wähle zuerst eine Kultur.');
    expect(resolve(planned, 'harvest_end_date')?.reason).toBeTruthy();

    // Explicit rows, bed metres missing width, purchased transplant, missing propagation duration.
    expect(resolve({ id: 5, plant_count_method: 'rows', row_count: 3, row_length_m: '5.00' }, 'plants_count')?.reason).toBeTruthy();
    expect(resolve({ id: 6 }, 'bed_metres', 'planned', { bedMetresReason: 'No width' })?.reason).toBe('No width');
    expect(resolve({ id: 7, crop: 1, cultivation_type: 'purchased_transplant' }, 'sowing_date')?.reason).toBeTruthy();
    expect(resolve({ id: 8, crop: 1, cultivation_type: 'pre_cultivation' }, 'sowing_date')?.reason).toBeTruthy();
  });

  it('has all locked-cell reason strings populated in all 8 supported languages', async () => {
    const requestedKeys = new Set<string>();
    const spyT = ((key: string) => {
      requestedKeys.add(key);
      return key;
    }) as typeof t;
    const baseCrop: Crop = {
      id: 1,
      name: 'Tomate',
      cultivation_types: ['pre_cultivation'],
      propagation_duration_days: 0,
      growth_duration_pre_cultivation_days: 60,
      harvest_duration_days: 30,
    } as Crop;
    const callPlan = (
      row: Parameters<typeof resolvePlantingPlanCellLock>[0]['row'],
      field: string,
      dateMode: 'planned' | 'actual' | 'combined' = 'planned',
      extras: { hasActual?: boolean; plannedDatesCount?: number | null } = {},
    ) => resolvePlantingPlanCellLock({
      row,
      field,
      t: spyT,
      dateMode,
      hasActiveSeason: true,
      crop: baseCrop,
      hasPlannedHarvestDate: () => false,
      hasActualHarvestDate: () => Boolean(extras.hasActual),
      getPlannedHarvestDatesCount: () => extras.plannedDatesCount ?? null,
      getMissingHarvestReasonText: () => 'Missing duration reason',
      getBedMetresReadOnlyReason: () => null,
      getExpectedHarvestReasonText: () => null,
    });
    for (const field of ['planting_pattern', 'season_status', 'expected_harvest', 'actual_harvest', 'crop_loss_count', 'row_count']) {
      callPlan({ id: 1, crop: 1 }, field);
    }
    callPlan({ id: 2, carried_over: true, origin_season_label: '2025' }, 'crop');
    callPlan({ id: 2, carried_over: true, origin_season_label: '2025', actual_transplanting_date: '2024-05-01', season: 1 }, 'crop');
    callPlan({ id: 2, carried_over: true }, 'crop');
    callPlan({ id: 3, placement_mode: 'area', parcel: 1, layout: { kind: 'area', x_m: 0, y_m: 0, width_m: 1, length_m: 2 } }, 'bed');
    callPlan({ id: 3, placement_mode: 'area', parcel: 1, layout: { kind: 'area', x_m: 0, y_m: 0, width_m: 1, length_m: 2 } }, 'area_m2');
    callPlan({ id: 30, placement_mode: 'area', bed: 1, layout: { kind: 'rows', x_m: 0, y_m: 0, width_m: 1, length_m: 2 } }, 'bed');
    callPlan({ id: 4, placement_mode: 'individual_parcel', parcel: 1 }, 'area_m2');
    callPlan({ id: 4, placement_mode: 'individual_parcel', parcel: 1 }, 'bed_metres');
    callPlan({ id: 4, placement_mode: 'individual_parcel', parcel: 1 }, 'bed');
    callPlan({ id: 5, plant_count_method: 'rows', row_count: 3, row_length_m: '5.00' }, 'plants_count');
    callPlan({ id: 6, crop: 1, cultivation_type: 'purchased_transplant' }, 'sowing_date');
    callPlan({ id: 7, crop: 1, cultivation_type: 'pre_cultivation' }, 'sowing_date');
    callPlan({ id: 8, crop: 1, actual_harvest_start_date: '2026-06-05' }, 'harvest_date', 'planned', { hasActual: true });
    callPlan({ id: 9, crop: 1, planning_type: 'perennial' }, 'harvest_date', 'planned', { plannedDatesCount: 2 });
    callPlan({ id: 10, crop: 1, planning_type: 'perennial' }, 'harvest_date', 'planned', { plannedDatesCount: 0 });
    callPlan({ id: 14, crop: 1, harvest_date_is_explicit: true, harvest_date: '2026-06-05' }, 'harvest_date');
    callPlan({ id: 15, crop: 1, planting_date: '2026-04-01', actual_transplanting_date: '2026-04-02' }, 'harvest_date');
    callPlan({ id: 16, crop: 0, isNew: true }, 'harvest_date');
    callPlan({ id: 11, carried_over: true, origin_season_label: '2025' }, 'planting_date', 'planned');
    callPlan({ id: 12, carried_over: true }, 'harvest_date', 'actual');
    callPlan({ id: 13, isNew: true }, 'harvest_date', 'actual');
    for (const row of [
      { id: 'plan-1', type: 'plantingPlan', name: 'Salat', level: 3, bedId: 1, field: 1, locationId: 1, isNew: false },
      { id: 'location-1', type: 'location', name: 'Hof', level: 0, locationId: 1, isNew: false },
      { id: 'field-1', type: 'field', name: 'Nord', level: 1, fieldId: 1, locationId: 1, isNew: false },
      { id: 'field-new', type: 'field', name: '', level: 1, fieldId: -1, locationId: 1, isNew: true },
      { id: 'bed-1', type: 'bed', name: 'Beet 1', level: 2, bedId: 1, field: 1, locationId: 1, isNew: false },
    ] as HierarchyRow[]) {
      resolveHierarchyCellLockReason(row, 'area_sqm', true, spyT);
      resolveHierarchyCellLockReason(row, 'plannedPlantCount', true, spyT);
      resolveHierarchyCellLockReason(row, 'rotation_group', true, spyT);
      resolveHierarchyCellLockReason(row, CULTIVATION_ENVIRONMENT_COLUMN_FIELD, true, spyT);
      resolveHierarchyCellLockReason(row, INLINE_SITE_CONDITION_FIELDS[0], true, spyT);
      resolveHierarchyCellLockReason(row, 'name', false, spyT);
    }

    const lookupPath = (bundle: Record<string, unknown>, dottedKey: string): unknown => dottedKey
      .split('.')
      .reduce<unknown>((cur, part) => (cur && typeof cur === 'object' ? (cur as Record<string, unknown>)[part] : undefined), bundle);

    for (const lang of SUPPORTED_LANGUAGES) {
      const bundles: Record<string, Record<string, unknown>> = {
        plantingPlans: (await import(`../i18n/locales/${lang}/plantingPlans.json`)).default,
        hierarchy: (await import(`../i18n/locales/${lang}/hierarchy.json`)).default,
        fields: (await import(`../i18n/locales/${lang}/fields.json`)).default,
      };
      const plansBundle = bundles.plantingPlans as {
        lockedCellReasons: Record<string, string>;
        carriedOver: Record<string, string>;
        actualDates: { readOnlyReasons: Record<string, string> };
      };
      const hierarchyBundle = bundles.hierarchy as { lockedCellReasons: Record<string, string> };

      for (const fullKey of requestedKeys) {
        const [ns, key] = fullKey.split(':');
        const resolved = lookupPath(bundles[ns] ?? {}, key ?? '');
        expect(typeof resolved, `Missing key ${fullKey} in ${lang}`).toBe('string');
        expect((resolved as string).trim().length, `Empty key ${fullKey} in ${lang}`).toBeGreaterThan(0);
      }

      for (const [key, value] of Object.entries(plansBundle.lockedCellReasons)) {
        expect(typeof value, `${lang} plantingPlans.lockedCellReasons.${key}`).toBe('string');
        expect((value as string).trim().length, `${lang} plantingPlans.lockedCellReasons.${key}`).toBeGreaterThan(0);
      }
      expect(plansBundle.carriedOver.editInOriginSeason).toContain('{{season}}');
      expect(plansBundle.carriedOver.editInOriginSeasonOther).toContain('{{season}}');
      expect(plansBundle.carriedOver.editInOriginSeasonUnknown.trim().length).toBeGreaterThan(0);
      expect(plansBundle.actualDates.readOnlyReasons.noPlannedHarvestActualOnly).toContain('{{actual}}');
      expect(plansBundle.actualDates.readOnlyReasons.noPlannedHarvestActualOnly).toContain('{{combined}}');

      for (const [key, value] of Object.entries(hierarchyBundle.lockedCellReasons)) {
        expect(typeof value, `${lang} hierarchy.lockedCellReasons.${key}`).toBe('string');
        expect((value as string).trim().length, `${lang} hierarchy.lockedCellReasons.${key}`).toBeGreaterThan(0);
      }
    }
  });

  it('covers every editable: false column declared in PlantingPlans.tsx', async () => {
    const { readFileSync } = await import('node:fs');
    const { resolve } = await import('node:path');
    const source = readFileSync(resolve(process.cwd(), 'src/pages/PlantingPlans.tsx'), 'utf8');
    const dialogFieldsMatch = source.match(/const PLANTING_PLAN_DIALOG_EDIT_FIELDS\s*=\s*\[([^\]]+)\]/);
    const dialogFields = new Set(
      (dialogFieldsMatch?.[1] ?? '')
        .split(',')
        .map((token) => token.trim().replace(/['"]/g, ''))
        .filter(Boolean),
    );
    const columnsStart = source.indexOf('field: "cultivation_type"');
    const columnsEnd = source.indexOf('field: "notes"', columnsStart);
    expect(columnsStart).toBeGreaterThan(-1);
    expect(columnsEnd).toBeGreaterThan(columnsStart);
    const columnsSource = source.slice(columnsStart, columnsEnd);
    const fieldBlocks = columnsSource.split(/\n\s*\{\s*\n\s*(?:\/\/[^\n]*\n\s*)*field:\s*/).slice(1);
    const lockedFields: string[] = [];
    for (const block of fieldBlocks) {
      const nameMatch = block.match(/^['"]([^'"]+)['"]/);
      const field = nameMatch?.[1];
      if (!field || dialogFields.has(field)) continue;
      if (/editable:\s*false\b/.test(block)) {
        lockedFields.push(field);
      }
    }
    expect(lockedFields.length).toBeGreaterThan(0);
    for (const field of lockedFields) {
      const lock = resolvePlantingPlanCellLock({
        row: { id: 1, crop: 1 },
        field,
        t,
        dateMode: 'planned',
        hasActiveSeason: true,
        hasPlannedHarvestDate: () => true,
        hasActualHarvestDate: () => false,
        getPlannedHarvestDatesCount: () => null,
        getMissingHarvestReasonText: () => 'Missing duration reason',
        getBedMetresReadOnlyReason: () => null,
        getExpectedHarvestReasonText: () => null,
      });
      expect(lock?.reason, `Missing locked-cell reason for Planting Plans column "${field}"`).toBeTruthy();
    }
  });

  it.each([
    ['metric', 'plantingPlans:lockedCellReasons.individualBedMetres'],
    ['us_customary', 'plantingPlans:lockedCellReasons.individualBedFeet'],
  ] as const)('names the bed length column of a %s project (#3231)', (unitSystem, key) => {
    const lock = resolvePlantingPlanCellLock({
      row: { id: 1, crop: 1, bed: 1, placement_mode: 'individual_bed' },
      field: 'bed_metres',
      t: ((name: string) => name) as never,
      dateMode: 'planned',
      hasActiveSeason: true,
      unitSystem,
      hasPlannedHarvestDate: () => true,
      hasActualHarvestDate: () => false,
      getPlannedHarvestDatesCount: () => null,
      getMissingHarvestReasonText: () => '',
      getBedMetresReadOnlyReason: () => null,
      getExpectedHarvestReasonText: () => null,
    });
    expect(lock?.reason).toBe(key);
  });
});
