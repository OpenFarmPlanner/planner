import { useEffect, useMemo, useState } from 'react';
import { plantingPlanAPI } from '../../../api/api';
import type { GrowingAreaPlanSummary } from '../../../api/types';
import { GEOMETRY_CHANGE_COMMITTED_EVENT } from '../geometryChange/geometryChangeBridge';
import { GROWING_AREA_UNDONE_EVENT } from './useHierarchyData';

const EMPTY_PLANS: readonly GrowingAreaPlanSummary[] = [];
const RELOAD_EVENTS = [GEOMETRY_CHANGE_COMMITTED_EVENT, GROWING_AREA_UNDONE_EVENT];

/** Only read the selected project's season while its list is visible. */
export function useGrowingAreaPlans(projectId: number | null, seasonId?: number) {
  const [revision, setRevision] = useState(0);
  const scope = useMemo(() => projectId && seasonId ? { projectId, seasonId } : null, [projectId, seasonId]);
  const [result, setResult] = useState<{
    scope: NonNullable<typeof scope>; plans: GrowingAreaPlanSummary[] | null; failed: boolean;
  } | null>(null);

  useEffect(() => {
    const reload = () => setRevision(previous => previous + 1);
    RELOAD_EVENTS.forEach(name => window.addEventListener(name, reload));
    return () => RELOAD_EVENTS.forEach(name => window.removeEventListener(name, reload));
  }, []);

  useEffect(() => {
    if (!scope) return;
    const request = new AbortController();
    const { signal } = request;
    void plantingPlanAPI.listGrowingAreaPlans(signal).then(({ results }) => {
      if (!signal.aborted) setResult({ scope, plans: results, failed: false });
    }).catch(() => {
      // A failed reload keeps the plans that are already shown.
      if (!signal.aborted) setResult(previous => ({
        scope, plans: previous?.scope === scope ? previous.plans : null, failed: true,
      }));
    });
    return () => request.abort();
  }, [scope, revision]);

  const current = result?.scope === scope ? result : null;
  const refresh = () => {
    // Without plans to keep, a retry shows the loading state again.
    setResult(previous => previous?.plans ? previous : null);
    setRevision(previous => previous + 1);
  };
  return { plans: current?.plans ?? EMPTY_PLANS, loading: scope !== null && current === null,
    failed: current?.failed ?? false, refresh };
}
