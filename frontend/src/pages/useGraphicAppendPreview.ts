import { useEffect, useState } from 'react';
import { plantingPlanAPI } from '../api/api';
import type { GraphicAppendGroup, GraphicPlacementInput, IndividualPlacementParent } from '../api/types';

export const placementParentKey = (parent: IndividualPlacementParent) => `${parent.kind}:${parent.id}`;

type Result = { key: string; groups: GraphicAppendGroup[] | null };

export function useGraphicAppendPreview(input: GraphicPlacementInput | null) {
  const request = input ? JSON.stringify(input) : null;
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<Result | null>(null);
  const [decisions, setDecisions] = useState<Record<string, number | null>>({});
  const key = `${attempt}:${request ?? ''}`;

  useEffect(() => {
    if (!request) return;
    const abort = new AbortController();
    const timer = window.setTimeout(() => {
      const data: GraphicPlacementInput = JSON.parse(request);
      void plantingPlanAPI.previewGraphicPlacement(data, abort.signal).then(({ data }) => {
        if (!abort.signal.aborted) setResult({ key, groups: data.groups });
      }).catch(() => {
        if (!abort.signal.aborted) setResult({ key, groups: null });
      });
    }, 180);
    return () => {
      window.clearTimeout(timer);
      abort.abort();
    };
  }, [key, request]);

  const current = request && result?.key === key ? result : null;
  const groups = current?.groups;
  const decisionKey = (group: GraphicAppendGroup) =>
    `${input?.request_id}:${placementParentKey(group.parent)}:${group.match_token}`;
  const selected = (group: GraphicAppendGroup) => {
    const chosen = decisions[decisionKey(group)];
    if (chosen !== undefined) return chosen;
    return group.candidates.length === 1 ? group.candidates[0].plan : null;
  };
  return {
    groups,
    ready: !request || Boolean(groups),
    failed: Boolean(current && !groups),
    retry: () => setAttempt(value => value + 1),
    selected,
    choose: (group: GraphicAppendGroup, plan: number | null) => {
      setDecisions(value => ({ ...value, [decisionKey(group)]: plan }));
    },
    choices: groups?.map(group => ({
      parent: group.parent, match_token: group.match_token, plan: selected(group),
    })),
  };
}
