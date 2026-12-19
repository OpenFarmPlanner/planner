import axios from 'axios';

/**
 * The existing season that contains a new recorded-only plan's field start (#2371),
 * or the first season when that start lies before it (#2700).
 */
export interface RecordedStartSeason {
  id: string;
  label: string;
  beforeFirstSeason?: boolean;
}

export const RECORDED_START_IN_OTHER_SEASON = 'recorded_start_in_other_season';

/** The season the server offers when it refuses to put a recorded-only plan elsewhere silently. */
export function recordedStartSeason(error: unknown): RecordedStartSeason | null {
  if (!axios.isAxiosError(error) || error.response?.status !== 409) return null;
  const data = error.response.data as {
    code?: unknown; season?: Partial<RecordedStartSeason>; before_first_season?: unknown;
  } | undefined;
  if (data?.code !== RECORDED_START_IN_OTHER_SEASON) return null;
  const { id, label } = data.season ?? {};
  if (typeof id !== 'string' || typeof label !== 'string') return null;
  return data.before_first_season === true ? { id, label, beforeFirstSeason: true } : { id, label };
}

/** The user went back to the row instead of choosing a season; the row stays in edit mode. */
export class RecordedStartSeasonCanceled extends Error {
  constructor() {
    super('Recorded start season choice canceled');
    this.name = 'RecordedStartSeasonCanceled';
  }
}

export const isRecordedStartSeasonCanceled = (error: unknown): boolean => error instanceof RecordedStartSeasonCanceled;
