import { seasonAPI } from '../api/api';
import type { Season } from '../api/types';
import { computeSeasonLabel } from '../seasons/formatSeasonDate';

/** The season outside the selected one that takes a planned start (#3322). */
export interface PlannedStartSeason {
  /** Null while that season does not exist yet. */
  id: number | null;
  label: string;
  startDate: string;
  endDate: string;
}

type Period = Pick<Season, 'start_date' | 'end_date'>;

/** The existing season that contains `date`, else the next one if it can be created and does. */
export async function findPlannedStartSeason(date: string, seasons: readonly Season[]): Promise<PlannedStartSeason | null> {
  const contains = (period: Period) => period.start_date <= date && date <= period.end_date;
  const existing = seasons.find(contains);
  if (existing) {
    return { id: existing.id, label: existing.label, startDate: existing.start_date, endDate: existing.end_date };
  }
  try {
    const { data } = await seasonAPI.creationOptions();
    const period = data.due_period;
    // A gap, an overlap or a deleted season to restore needs the decisions of the season switcher.
    if (!period || data.first_season || data.transition || data.restored_seasons?.adopt || !contains(period)) {
      return null;
    }
    return {
      id: null, label: computeSeasonLabel(period.start_date, period.end_date),
      startDate: period.start_date, endDate: period.end_date,
    };
  } catch {
    // Without an offer the refused save shows its own message.
    return null;
  }
}
