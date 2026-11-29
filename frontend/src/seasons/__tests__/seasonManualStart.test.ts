import { defaultManualSeasonStart, isValidStartYear, manualSeasonStartDate } from '../seasonManualStart';

describe('manual season start (#1728)', () => {
  it('starts month-first on a seamless first of month', () => {
    const start = defaultManualSeasonStart('2026-10-01');
    expect(start).toEqual({ year: '2026', month: 10, exact: false, exactDate: '2026-10-01' });
    expect(manualSeasonStartDate(start)).toBe('2026-10-01');
  });

  it('keeps a seamless start inside a month exact instead of rounding it', () => {
    const start = defaultManualSeasonStart('2026-09-15');
    expect(start).toEqual({ year: '2026', month: 10, exact: true, exactDate: '2026-09-15' });
    expect(manualSeasonStartDate(start)).toBe('2026-09-15');
    expect(manualSeasonStartDate({ ...start, exact: false })).toBe('2026-10-01');
    expect(defaultManualSeasonStart('2026-12-20')).toMatchObject({ year: '2027', month: 1, exact: true });
  });

  it('has no date while the year is incomplete', () => {
    expect(isValidStartYear('202')).toBe(true);
    expect(isValidStartYear('')).toBe(false);
    expect(isValidStartYear('9999')).toBe(false);
    expect(manualSeasonStartDate({ year: '', month: 3, exact: false, exactDate: '' })).toBe('');
    expect(manualSeasonStartDate(null)).toBe('');
  });
});
