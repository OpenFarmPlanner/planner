import { beforeEach, describe, expect, it, vi } from 'vitest';
import { seasonAPI } from '../api/api';
import type { Season, SeasonCreationOptions } from '../api/types';
import { findPlannedStartSeason } from '../planting-plans/plannedStartSeason';

vi.mock('../api/api', () => ({ seasonAPI: { creationOptions: vi.fn() } }));

const existing = { id: 3, label: '2027', start_date: '2027-01-01', end_date: '2027-12-31' } as Season;
const due = { start_date: '2028-01-01', end_date: '2028-12-31' };
const options = (data: Partial<SeasonCreationOptions>) => (
  vi.mocked(seasonAPI.creationOptions).mockResolvedValue(
    { data: { due_period: due, transition: null, ...data } } as Awaited<ReturnType<typeof seasonAPI.creationOptions>>,
  )
);

describe('the season offered for a planned start (#3322)', () => {
  beforeEach(() => vi.resetAllMocks());

  it('takes an existing season, its boundaries included', async () => {
    await expect(findPlannedStartSeason('2027-12-31', [existing])).resolves.toMatchObject({ id: 3, label: '2027' });
    expect(seasonAPI.creationOptions).not.toHaveBeenCalled();
  });

  it('offers to create the next season when the date falls into it', async () => {
    options({});

    await expect(findPlannedStartSeason('2028-01-01', [existing])).resolves.toEqual({
      id: null, label: '2028', startDate: '2028-01-01', endDate: '2028-12-31',
    });
  });

  it.each([
    ['a date beyond the next season', '2029-01-01', {}],
    ['a gap or overlap to decide first', '2028-04-01', { transition: {} as SeasonCreationOptions['transition'] }],
    ['a deleted season to restore', '2028-04-01', {
      restored_seasons: { adopt: {}, transition: null, manual: null } as SeasonCreationOptions['restored_seasons'],
    }],
    ['a first season still to set up', '2028-04-01', { first_season: true }],
    ['no period to create', '2028-04-01', { due_period: null }],
  ])('offers nothing for %s', async (_case, date, data) => {
    options(data);

    await expect(findPlannedStartSeason(date, [existing])).resolves.toBeNull();
  });

  it('offers nothing when the creation options cannot be loaded', async () => {
    vi.mocked(seasonAPI.creationOptions).mockRejectedValue(new Error('offline'));

    await expect(findPlannedStartSeason('2028-04-01', [existing])).resolves.toBeNull();
  });
});
