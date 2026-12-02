export interface TaskDependency {
  id: number;
  season: number | null;
}

export function taskDependencyPath({ id, season }: TaskDependency): string {
  const search = new URLSearchParams({ taskId: String(id), taskSeason: season === null ? 'none' : String(season) });
  return `/app/dashboard?${search}`;
}

export function taskDependencyFromSearch(search: string): TaskDependency | null {
  const params = new URLSearchParams(search);
  const id = positiveId(params.get('taskId'));
  const rawSeason = params.get('taskSeason');
  const season = positiveId(rawSeason);
  if (id === null || (season === null && rawSeason !== 'none')) return null;
  return { id, season };
}

function positiveId(value: string | null): number | null {
  if (!value || !/^\d+$/.test(value)) return null;
  const id = Number(value);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}
