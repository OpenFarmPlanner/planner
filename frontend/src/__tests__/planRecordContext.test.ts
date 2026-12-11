import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Season } from '../api/types';
import {
  buildCropLossPlanContext,
  buildPlanAreaHierarchyLabel,
  getPlanHarvestUnavailableReason,
  hasPersistedPlanId,
  resolvePlanHarvestInitialDate,
  resolvePlanLossInitialDate,
  type PlanRecordSource,
} from '../planting-plans/planRecordContext';

const season2026: Season = {
  id: 26,
  start_date: '2026-01-01',
  end_date: '2026-12-31',
  label: '2026',
};

const season2024: Season = {
  id: 24,
  start_date: '2024-01-01',
  end_date: '2024-12-31',
  label: '2024',
};

const crossYearSeason: Season = {
  id: 2526,
  start_date: '2025-10-01',
  end_date: '2026-09-30',
  label: '25/26',
};

const basePlan = (overrides: Partial<PlanRecordSource> = {}): PlanRecordSource => ({
  id: 10,
  crop: 3,
  crop_name: 'Karotte',
  crop_variety: 'Nantes',
  bed: 5,
  bed_name: 'Beet 1',
  field_name: 'Feld Nord',
  location_name: 'Hof A',
  season: 26,
  carried_over: false,
  planting_date: '2026-04-10',
  harvest_date: '2026-06-20',
  harvest_end_date: '2026-07-15',
  occupancy_end_date: '2026-07-15',
  ...overrides,
});

describe('planRecordContext', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-08-15T12:00:00Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('recognizes persisted plans vs unsaved drafts', () => {
    expect(hasPersistedPlanId(basePlan({ id: 10, isNew: false }))).toBe(true);
    expect(hasPersistedPlanId(basePlan({ id: 10, isNew: true }))).toBe(false);
    expect(hasPersistedPlanId(basePlan({ id: -1 }))).toBe(false);
    expect(hasPersistedPlanId(basePlan({ id: undefined }))).toBe(false);
  });

  it('evaluates harvest eligibility for annuals, overwintering annuals, continuing perennials, and edge cases', () => {
    expect(getPlanHarvestUnavailableReason(basePlan({ isNew: true }), season2026, true)).toBe('saveFirst');
    expect(getPlanHarvestUnavailableReason(basePlan({ crop: null }), season2026, false)).toBe('missingCrop');
    expect(getPlanHarvestUnavailableReason(basePlan(), season2026, false)).toBe('missingCrop');

    // Ordinary annual without a bed in its own season remains eligible
    expect(getPlanHarvestUnavailableReason(basePlan({ bed: null, parcel: null, site: null }), season2026, true)).toBeNull();

    // Overwintering annual carried over from 2025 into 2026 with occupancy
    const overwintering = basePlan({
      season: 25,
      carried_over: true,
      origin_season_label: '2025',
      planting_date: '2025-10-10',
      harvest_date: '2026-04-15',
      occupancy_end_date: '2026-05-20',
    });
    expect(getPlanHarvestUnavailableReason(overwintering, season2026, true)).toBeNull();

    // Carried-over plan without growing area or outside season occupancy is ineligible
    expect(getPlanHarvestUnavailableReason({ ...overwintering, bed: null }, season2026, true)).toBe('unavailableInSeason');
    expect(getPlanHarvestUnavailableReason({ ...overwintering, occupancy_end_date: '2025-12-15' }, season2026, true)).toBe('unavailableInSeason');

    // Continuing perennial with seasonal harvest occupancy in active season
    const perennial = basePlan({
      season: 24,
      carried_over: true,
      origin_season_label: '2024',
      planting_date: '2024-04-01',
      occupancy_end_date: '2029-12-31',
      seasonal_harvest: {
        eligible: true,
        occupancy_start_date: '2024-04-01',
        periods: [{ start_date: '2026-06-10', end_date: '2026-07-30' }],
      },
    });
    expect(getPlanHarvestUnavailableReason(perennial, season2026, true)).toBeNull();
  });

  it('resolves season-aware initial dates for active, historical, custom cross-year, and carried-over plans', () => {
    // Active season: today (2026-08-15)
    expect(resolvePlanHarvestInitialDate(basePlan(), season2026)).toBe('2026-08-15');
    expect(resolvePlanLossInitialDate(basePlan(), season2026)).toBe('2026-08-15');

    // Historical season: planned harvest / planting date inside season, else season end
    expect(resolvePlanHarvestInitialDate(basePlan({ season: 24, planting_date: '2024-04-10', harvest_date: '2024-06-20' }), season2024)).toBe('2024-06-20');
    expect(resolvePlanLossInitialDate(basePlan({ season: 24, planting_date: '2024-04-10' }), season2024)).toBe('2024-04-10');
    expect(resolvePlanLossInitialDate(basePlan({ season: 24, planting_date: null }), season2024)).toBe('2024-12-31');

    // Custom cross-calendar-year season (2025-10-01 to 2026-09-30): today is inside it
    expect(resolvePlanHarvestInitialDate(basePlan({ season: 2526 }), crossYearSeason)).toBe('2026-08-15');

    // Overwintering annual whose occupancy ended in May 2026 while today is Aug 2026 -> clamped to occupancy end
    const overwintering = basePlan({
      season: 25,
      carried_over: true,
      planting_date: '2025-10-10',
      harvest_date: '2026-04-15',
      occupancy_end_date: '2026-05-20',
    });
    expect(resolvePlanHarvestInitialDate(overwintering, season2026)).toBe('2026-05-20');
    // Loss date stays in the viewed active season (today)
    expect(resolvePlanLossInitialDate(overwintering, season2026)).toBe('2026-08-15');

    // Continuing perennial in historical/future season uses seasonal harvest start
    vi.setSystemTime(new Date('2027-03-01T12:00:00Z'));
    const perennial = basePlan({
      season: 24,
      carried_over: true,
      planting_date: '2024-04-01',
      occupancy_end_date: '2029-12-31',
      seasonal_harvest: {
        eligible: true,
        occupancy_start_date: '2024-04-01',
        periods: [{ start_date: '2026-06-10', end_date: '2026-07-30' }],
      },
    });
    expect(resolvePlanHarvestInitialDate(perennial, season2026)).toBe('2026-06-10');
    expect(resolvePlanLossInitialDate(perennial, season2026)).toBe('2026-12-31');
  });

  it('builds compact, unambiguous area hierarchy and crop-loss context labels', () => {
    expect(buildPlanAreaHierarchyLabel(basePlan())).toBe('Feld Nord | Beet 1');
    expect(buildPlanAreaHierarchyLabel(basePlan(), { includeLocation: true })).toBe('Hof A | Feld Nord | Beet 1');
    expect(buildPlanAreaHierarchyLabel(basePlan({ bed_name: null, field_name: null, parcel_name: 'Obstgarten' }))).toBe('Obstgarten');
    expect(buildPlanAreaHierarchyLabel(basePlan({ bed_name: null, field_name: null, location_name: null, site_name: 'Nordhang' }))).toBe('Nordhang');

    expect(buildCropLossPlanContext(basePlan({ origin_season_label: '2025' }), {
      fallbackCropLabel: 'Anbauplan 10',
      locale: 'de-DE',
    })).toEqual({
      cropLabel: 'Karotte (Nantes)',
      details: 'Feld Nord | Beet 1 · 2025 · 10.4.2026',
    });

    expect(buildCropLossPlanContext(basePlan({ crop: null, crop_name: '', crop_variety: '' }), {
      fallbackCropLabel: 'Anbauplan 10',
      seasonLabel: '2026',
      locale: 'de-DE',
    })).toEqual({
      cropLabel: 'Anbauplan 10',
      details: 'Feld Nord | Beet 1 · 2026 · 10.4.2026',
    });
  });
});

describe('getPlanHarvestUnavailableReason without growing-area requirement', () => {
  it('keeps carried-over plans without an area eligible when the area is not required', () => {
    const plan = { id: 1, crop: 1, bed: null, parcel: null, site: null, carried_over: true,
      planting_date: '2025-09-01', occupancy_end_date: '2026-05-01' } as never;
    const season = { id: 1, start_date: '2026-01-01', end_date: '2026-12-31' } as never;
    expect(getPlanHarvestUnavailableReason(plan, season, true)).toBe('unavailableInSeason');
    expect(getPlanHarvestUnavailableReason(plan, season, true, { requireGrowingArea: false })).toBeNull();
  });
});
