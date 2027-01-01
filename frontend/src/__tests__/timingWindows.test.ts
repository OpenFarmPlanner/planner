import i18n from '../i18n/config';
import type {
  Crop, CropTimingWindow, CultivationEnvironment, CultivationType, EffectiveCropGrowingMethod,
} from '../api/types';
import {
  annualHarvestYearSegments,
  applicableTimingWindows,
  canBeSownInMonth,
  computedHarvestYearSegments,
  emptyTimingWindow,
  formatTimingWindowEnvironmentGroup,
  formatTimingWindow,
  formatTimingWindows,
  methodTimingWindows,
  monthsCoveredByTimingWindows,
  resolveTimingWindow,
  timingWindowContains,
  timingWindowYearSegments,
  wrapsYearEnd,
} from '../crops/timingWindows';
// The cases the backend's farm/services/timing_windows.py is tested against, too.
import cases from '../../../tests/fixtures/timing_windows.json';
import { growingMethodWindowKinds } from '../crops/growingMethods';
import { formatRecommendedPeriod, getPlanEnvironment, getRecommendedPeriods } from '../planting-plans/recommendedPeriod';

type FixtureWindow = Omit<CropTimingWindow, 'kind'>;
const LANGUAGES = ['de', 'en', 'fr', 'es', 'it', 'pt', 'nl', 'sv'] as const;

const toWindow = (window: FixtureWindow): CropTimingWindow => ({ kind: 'direct_sowing', ...window } as CropTimingWindow);

describe('timing windows (shared fixture)', () => {
  it.each(LANGUAGES)('formats every window canonically in %s', (language) => {
    const t = i18n.getFixedT(language);
    for (const testCase of cases.format) {
      expect(formatTimingWindow(toWindow(testCase.window as FixtureWindow), t)).toBe(testCase.text[language]);
    }
    for (const testCase of cases.formatList) {
      expect(formatTimingWindows(testCase.windows.map((window) => toWindow(window as FixtureWindow)), t))
        .toBe(testCase.text[language]);
    }
  });

  it('resolves windows to the same date ranges as the backend', () => {
    for (const testCase of cases.resolve) {
      expect(resolveTimingWindow(toWindow(testCase.window as FixtureWindow), testCase.year)).toEqual(testCase.ranges);
    }
  });

  it('decides containment like the backend', () => {
    for (const testCase of cases.contains) {
      expect(timingWindowContains(toWindow(testCase.window as FixtureWindow), testCase.date)).toBe(testCase.expected);
    }
  });

  it('covers the same months as the backend', () => {
    for (const testCase of cases.months) {
      const windows = testCase.windows.map((window) => toWindow(window as FixtureWindow));
      expect(monthsCoveredByTimingWindows(windows, testCase.year)).toEqual(testCase.months);
    }
  });

  it('selects the windows of a growing environment like the backend', () => {
    for (const testCase of cases.applicable) {
      const windows = testCase.windows as CropTimingWindow[];
      expect(applicableTimingWindows(windows, testCase.environment as CultivationEnvironment | null))
        .toEqual(testCase.applicable.map((index) => windows[index]));
    }
  });

  it('keeps the window kinds of a growing method cultivation type like the backend', () => {
    for (const [cultivationType, kinds] of Object.entries(cases.methodWindowKinds)) {
      expect(growingMethodWindowKinds(cultivationType as CultivationType)).toEqual(kinds);
    }
  });

  it('lets a growing method replace the crop windows per kind', () => {
    for (const testCase of cases.method) {
      const sources = { crop: testCase.crop as CropTimingWindow[], method: testCase.method as CropTimingWindow[] };
      expect(methodTimingWindows(sources.crop, sources.method))
        .toEqual(testCase.expected.map(([source, index]) => sources[source as keyof typeof sources][index as number]));
    }
  });
});

describe('timing window containment around New Year', () => {
  const weeks = (startWeek: number, endWeek: number): CropTimingWindow => ({
    kind: 'planting', unit: 'iso_week', start_week: startWeek, end_week: endWeek,
  } as CropTimingWindow);

  it('resolves a week window in the ISO year of the date', () => {
    // 31 Dec 2025 is in week 1 of 2026.
    expect(timingWindowContains(weeks(1, 5), '2025-12-31')).toBe(true);
    expect(timingWindowContains(weeks(2, 5), '2025-12-31')).toBe(false);
  });
});

describe('timing window helpers', () => {
  const decade = (startMonth: number, startDecade: 'early' | 'mid' | 'late', endMonth: number, endDecade: 'early' | 'mid' | 'late'): CropTimingWindow => ({
    kind: 'planting',
    unit: 'decade',
    start_month: startMonth,
    start_decade: startDecade,
    end_month: endMonth,
    end_decade: endDecade,
    start_week: null,
    end_week: null,
  });

  it('detects a window across the year end, but not an incomplete one', () => {
    expect(wrapsYearEnd(decade(11, 'early', 2, 'late'))).toBe(true);
    expect(wrapsYearEnd(decade(3, 'mid', 3, 'early'))).toBe(true);
    expect(wrapsYearEnd(decade(3, 'early', 3, 'early'))).toBe(false);
    expect(wrapsYearEnd({ ...decade(11, 'early', 2, 'late'), end_month: null })).toBe(false);
  });

  it('splits a window across the year end into its January and December part for the year bar', () => {
    const segments = timingWindowYearSegments([decade(11, 'early', 2, 'late')], 2026);
    expect(segments).toHaveLength(2);
    expect(segments[0].start).toBe(0);
    expect(segments[1].end).toBeCloseTo(1, 5);
    expect(segments[1].start).toBeCloseTo(304 / 365, 5);
  });

  it('formats nothing for an incomplete window', () => {
    expect(formatTimingWindow({ ...decade(3, 'early', 4, 'late'), end_decade: null }, i18n.getFixedT('de'))).toBe('');
  });
});

describe('computedHarvestYearSegments', () => {
  const YEAR = 2026;
  const DAYS = 365;
  const at = (isoDate: string): number => (Date.parse(isoDate) - Date.UTC(YEAR, 0, 1)) / (DAYS * 86_400_000);
  const after = (isoDate: string): number => at(isoDate) + 1 / DAYS;
  const expectSegments = (actual: Array<{ start: number; end: number }>, expected: Array<[number, number]>): void => {
    expect(actual).toHaveLength(expected.length);
    actual.forEach((segment, index) => {
      expect(segment.start).toBeCloseTo(expected[index][0], 9);
      expect(segment.end).toBeCloseTo(expected[index][1], 9);
    });
  };
  const decade = (kind: CropTimingWindow['kind'], startMonth: number, endMonth: number): CropTimingWindow => ({
    kind,
    unit: 'decade',
    start_month: startMonth,
    start_decade: 'early',
    end_month: endMonth,
    end_decade: 'late',
    start_week: null,
    end_week: null,
  });

  it('shifts a Direktsaat window by the growth duration and adds the harvest duration', () => {
    // 1 Mar + 60 = 30 Apr; 31 Mar + 60 + 14 = 13 Jun.
    expectSegments(computedHarvestYearSegments([decade('direct_sowing', 3, 3)], {
      growthDurationDays: { direct_sowing: 60, pre_cultivation: 60 }, harvestDurationDays: 14, propagationDurationDays: null,
    }, YEAR), [[at('2026-04-30'), after('2026-06-13')]]);
  });

  it('shows only the harvest start without a harvest duration', () => {
    expectSegments(computedHarvestYearSegments([decade('planting', 5, 5)], {
      growthDurationDays: { direct_sowing: 30, pre_cultivation: 30 }, harvestDurationDays: null, propagationDurationDays: null,
    }, YEAR), [[at('2026-05-31'), after('2026-06-30')]]);
  });

  it('uses Anzucht windows plus the propagation duration only without Pflanzung windows', () => {
    const durations = { growthDurationDays: { direct_sowing: 60, pre_cultivation: 60 }, harvestDurationDays: 0, propagationDurationDays: 30 };
    // 1 Feb + 90 = 2 May; 28 Feb + 90 = 29 May.
    expectSegments(computedHarvestYearSegments([decade('pre_cultivation', 2, 2)], durations, YEAR), [[at('2026-05-02'), after('2026-05-29')]]);
    expectSegments(computedHarvestYearSegments([decade('pre_cultivation', 2, 2), decade('planting', 5, 5)], durations, YEAR), [[at('2026-06-30'), after('2026-07-30')]]);
  });

  it('has no lane without a growth duration', () => {
    expect(computedHarvestYearSegments([decade('direct_sowing', 3, 4)], {
      growthDurationDays: { direct_sowing: null, pre_cultivation: null }, harvestDurationDays: 14, propagationDurationDays: null,
    }, YEAR)).toEqual([]);
  });

  it('shows a harvest reaching into this year from last autumn\'s sowing', () => {
    // Sown 1-31 Oct 2025, + 120 days = 29 Jan to 28 Feb 2026.
    const segments = computedHarvestYearSegments([decade('direct_sowing', 10, 10)], {
      growthDurationDays: { direct_sowing: 120, pre_cultivation: 120 }, harvestDurationDays: 0, propagationDurationDays: null,
    }, YEAR);
    expectSegments(segments.slice(0, 1), [[at('2026-01-29'), after('2026-02-28')]]);
  });
});

describe('growing environments', () => {
  const crop = { sowing_months: [2, 3, 4, 5], sowing_months_by_environment: { open_field: [4, 5], polytunnel: [2, 3] } };

  it('filters by sowing month in any or in one environment', () => {
    expect(canBeSownInMonth(crop, '2')).toBe(true);
    expect(canBeSownInMonth(crop, '2', 'polytunnel')).toBe(true);
    expect(canBeSownInMonth(crop, '2', 'open_field')).toBe(false);
    expect(canBeSownInMonth(crop, '4', 'open_field')).toBe(true);
    // A crop the backend returned no environment months for matches no environment.
    expect(canBeSownInMonth(crop, '4', 'greenhouse')).toBe(false);
    expect(canBeSownInMonth(crop, '', 'greenhouse')).toBe(true);
  });

  it('names an environment once for its windows', () => {
    const t = i18n.getFixedT('de');
    const windows: CropTimingWindow[] = [
      { kind: 'direct_sowing', unit: 'decade', start_month: 2, start_decade: 'early', end_month: 3, end_decade: 'late', start_week: null, end_week: null, environment: 'polytunnel' },
      { kind: 'direct_sowing', unit: 'iso_week', start_month: null, start_decade: null, end_month: null, end_decade: null, start_week: 40, end_week: 42, environment: 'polytunnel' },
    ];
    expect(formatTimingWindowEnvironmentGroup('polytunnel', windows, t)).toBe('Folientunnel: Februar bis März; KW 40 bis 42');
    expect(formatTimingWindowEnvironmentGroup(null, windows, t)).toBe('Februar bis März; KW 40 bis 42');
    expect(formatTimingWindowEnvironmentGroup('polytunnel', windows, i18n.getFixedT('fr')))
      .toBe('Tunnel\u202f: février à mars; semaines 40 à 42');
  });
});

describe('annualHarvestYearSegments (#3121)', () => {
  const YEAR = 2026;
  const DAYS = 365;
  const at = (isoDate: string): number => (Date.parse(isoDate) - Date.UTC(YEAR, 0, 1)) / (DAYS * 86_400_000);
  const after = (isoDate: string): number => at(isoDate) + 1 / DAYS;
  const expectSegments = (actual: Array<{ start: number; end: number }>, expected: Array<[number, number]>): void => {
    expect(actual).toHaveLength(expected.length);
    actual.forEach((segment, index) => {
      expect(segment.start).toBeCloseTo(expected[index][0], 9);
      expect(segment.end).toBeCloseTo(expected[index][1], 9);
    });
  };

  it('returns one segment within the year and two across the year end', () => {
    expectSegments(annualHarvestYearSegments('07-15/09-30', YEAR), [[at('2026-07-15'), after('2026-09-30')]]);
    expectSegments(annualHarvestYearSegments('11-01/02-28', YEAR), [
      [0, after('2026-02-28')],
      [at('2026-11-01'), 1],
    ]);
  });

  it('clamps February 29 to February 28 in non-leap years and keeps it in leap years', () => {
    expectSegments(annualHarvestYearSegments('12-15/02-29', 2026), [
      [0, after('2026-02-28')],
      [at('2026-12-15'), 1],
    ]);
    const leapYearStart = Date.UTC(2024, 0, 1);
    const leapYearLength = Date.UTC(2025, 0, 1) - leapYearStart;
    const leapFeb29End = (Date.UTC(2024, 1, 29) + 86_400_000 - leapYearStart) / leapYearLength;
    const leapDec15Start = (Date.UTC(2024, 11, 15) - leapYearStart) / leapYearLength;
    expectSegments(annualHarvestYearSegments('12-15/02-29', 2024), [
      [0, leapFeb29End],
      [leapDec15Start, 1],
    ]);
  });

  it('handles single-day windows and ignores empty or malformed values', () => {
    expectSegments(annualHarvestYearSegments('06-15/06-15', YEAR), [[at('2026-06-15'), after('2026-06-15')]]);
    expect(annualHarvestYearSegments('', YEAR)).toEqual([]);
    expect(annualHarvestYearSegments(null, YEAR)).toEqual([]);
    expect(annualHarvestYearSegments('09-01/', YEAR)).toEqual([]);
    expect(annualHarvestYearSegments('/10-15', YEAR)).toEqual([]);
    expect(annualHarvestYearSegments('13-01/02-01', YEAR)).toEqual([]);
    expect(annualHarvestYearSegments('02-30/03-01', YEAR)).toEqual([]);
  });
});

describe('recommended period at a planned date (#3209)', () => {
  const t = i18n.getFixedT('en');
  const window = (
    kind: CropTimingWindow['kind'], startMonth: number, endMonth: number,
    environment: CultivationEnvironment | null = null,
  ): CropTimingWindow => ({
    ...emptyTimingWindow(kind, 'decade', environment),
    start_month: startMonth, start_decade: 'early', end_month: endMonth, end_decade: 'late',
  });
  const crop = (overrides: Partial<Crop>): Crop => ({ name: 'Lettuce', ...overrides }) as Crop;
  const effective = (...windows: CropTimingWindow[]) => windows.map((entry) => ({ ...entry, inherited: false }));
  const texts = (periods: ReturnType<typeof getRecommendedPeriods>) => ({
    sowing: formatRecommendedPeriod(periods.sowing, t),
    planting: formatRecommendedPeriod(periods.planting, t),
  });

  it('reads the environment from the plan area and gives none for an area that is not loaded', () => {
    const beds = new Map([[1, { field: 10 }]]);
    const fields = new Map([[10, { cultivation_environment: 'polytunnel' as const }]]);

    expect(getPlanEnvironment({ bedId: 1 }, beds, fields)).toBe('polytunnel');
    expect(getPlanEnvironment({ parcelId: 10 }, beds, fields)).toBe('polytunnel');
    expect(getPlanEnvironment({ bedId: null, parcelId: null }, beds, fields)).toBeNull();
    // A removed bed: the server still checks against its parcel.
    expect(getPlanEnvironment({ bedId: 2 }, beds, fields)).toBeUndefined();
  });

  it.each(cases.planDates)('uses the kinds the planning check uses: $name', (testCase) => {
    const windows = testCase.windowKinds.map((kind) => window(kind as CropTimingWindow['kind'], 3, 5));
    const periods = getRecommendedPeriods(
      { cultivation_type: testCase.cultivation_type as CultivationType },
      crop({
        effective_timing_windows: effective(...windows),
        cultivation_types: testCase.crop_cultivation_types as CultivationType[],
      }),
      null,
    );
    expect(periods.sowing[0]?.kind ?? null).toBe(testCase.sowing);
    expect(periods.planting[0]?.kind ?? null).toBe(testCase.planting);
  });

  it('lists several windows on one line and names their growing environment', () => {
    const lettuce = crop({ effective_timing_windows: effective(
      window('direct_sowing', 4, 5),
      window('direct_sowing', 2, 3, 'polytunnel'),
      window('direct_sowing', 9, 10, 'polytunnel'),
    ) });
    const plan = { cultivation_type: 'direct_sowing' } as const;

    expect(texts(getRecommendedPeriods(plan, lettuce, 'polytunnel')).sowing)
      .toBe('Recommended: Polytunnel: February to March; September to October');
    expect(texts(getRecommendedPeriods(plan, lettuce, 'open_field')).sowing).toBe('Recommended: April to May');
    expect(texts(getRecommendedPeriods(plan, lettuce, null)).planting).toBe('Recommended: April to May');
  });

  it("prefers the growing method's windows, per kind, over the inherited ones", () => {
    const variety = crop({
      timing_windows: [],
      effective_timing_windows: [window('pre_cultivation', 2, 3), window('planting', 5, 6)]
        .map((entry) => ({ ...entry, inherited: true })),
      effective_growing_methods: [{
        id: 7, name: 'Early', cultivation_type: 'pre_cultivation', timing_windows: [window('planting', 4, 4)],
      } as EffectiveCropGrowingMethod],
    });

    expect(texts(getRecommendedPeriods({ cultivation_type: 'pre_cultivation' }, variety, null)))
      .toEqual({ sowing: 'Recommended: February to March', planting: 'Recommended: May to June' });
    expect(texts(getRecommendedPeriods({ cultivation_type: 'pre_cultivation', growing_method: '7' }, variety, null)))
      .toEqual({ sowing: 'Recommended: February to March', planting: 'Recommended: April' });
  });

  it('gives no text without a window or without a crop', () => {
    const empty = { sowing: undefined, planting: undefined };
    expect(texts(getRecommendedPeriods({ cultivation_type: 'direct_sowing' }, crop({}), null))).toEqual(empty);
    expect(texts(getRecommendedPeriods({ cultivation_type: 'direct_sowing' }, undefined, null))).toEqual(empty);
  });
});
