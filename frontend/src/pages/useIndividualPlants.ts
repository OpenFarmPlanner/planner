import { useEffect, useRef, useState } from 'react';
import {
  emptyDraftHistory, recordDraftStep, redoDraftStep, undoDraftStep, type DraftHistory,
} from './draftHistory';
import { isAxiosError } from 'axios';
import { plantingPlanAPI } from '../api/api';
import type {
  GraphicAppendChoice, IndividualMoveAssessment, IndividualMoveReassignment, IndividualMoveResponse, GraphicPlacementInput, GraphicPlacementScene, GraphicStemPoint, IndividualPlacementInput, PlantingPlan, PlanCultivationType, Season, StemCoordinates,
} from '../api/types';
import { formatDateToAPI } from '../utils/isoDate';
import type { PlantingClearance } from '../planting-plans/plantLayouts';
import { readGraphicConflict, type GraphicConflict } from '../utils/graphicConflicts';
import {
  canRemoveIndividualStem, individualRemovalBlock, matchesPlacementParent, placementParentFields, planPlacementParent,
  type IndividualRemovalMode, type PlacementParent,
} from './individualPlantGeometry';
import { individualPositionLimit, MAX_INDIVIDUAL_POSITIONS } from './individualPlantGeneration';
import type { Rect } from './graphicalLayoutUtils';
import type { PlantingTool } from './individualPlantTools';

/** A drawn planting area (#2117): its plants share the rectangle, in the draft parent's metres. */
export interface DraftArea { id: string; rect: Rect }
export type PointToAdd = StemCoordinates & { graphic?: GraphicStemPoint; area?: DraftArea };
export type DraftStem = PointToAdd & { id?: string; key: string };
export type IndividualPlacementAction = 'edit' | 'add' | 'remove';
export type IndividualStemSelection = readonly { planId: number; stemIds: readonly string[] }[];

interface Draft {
  planId?: number;
  expectedUpdatedAt?: string;
  parent: PlacementParent;
  crop: number | null;
  date: string;
  cultivation: PlanCultivationType | '';
  canopy: number | string | null | undefined;
  invalidCanopy?: boolean;
  count?: number | null;
  allowCountOnly: boolean;
  requestId: string;
  stems: DraftStem[];
  /** A stale saved version requires an explicit reload or discard. */
  conflict?: GraphicConflict;
  /** Undo and redo of placements, moves and removals in this draft (#1780). */
  history?: DraftHistory<DraftStem[]>;
}

/** The draft with `stems` as one recorded step. */
const withStems = (draft: Draft, stems: DraftStem[]): Draft => ({
  ...draft, stems, history: recordDraftStep(draft.history ?? emptyDraftHistory(), draft.stems),
});

const collisionErrors = {

  individual_geometry_changed: 'geometryChanged', individual_geometry_unknown: 'geometryUnknown',
  individual_parent_ambiguous: 'parentAmbiguous', individual_outside_location: 'outsideLocation',
  individual_parent_unavailable: 'parentUnavailable', individual_split_protected: 'splitProtected',
  individual_count_exhausted: 'countExhausted', individual_position_limit: 'positionLimit',
  individual_removal_last_plant: 'removalLastPlant', individual_removal_protected: 'removalProtected',
  individual_append_changed: 'appendChanged', individual_request_changed: 'requestChanged',
  individual_placement_changed: 'placementUnavailable',
} as const;
type PlacementError = (typeof collisionErrors)[keyof typeof collisionErrors] | 'saveFailed';
type PlacementFailure = PlacementError | GraphicConflict;

function saveError(error: unknown): PlacementFailure {
  if (!isAxiosError(error)) return 'saveFailed';
  const status = error.response?.status;
  if (status === 400 && error.response?.data?.code === 'individual_position_limit') return 'positionLimit';
  if (status !== 409) return 'saveFailed';
  const conflict = readGraphicConflict(error);
  if (conflict) return conflict;
  const key = error.response?.data?.code as keyof typeof collisionErrors | undefined;
  return key && Object.hasOwn(collisionErrors, key) ? collisionErrors[key] : 'saveFailed';
}

export function validIndividualCanopy(canopy: Draft['canopy'], invalidInput = false) {
  return !invalidInput && (canopy == null || Number(canopy) >= 0.01 && Number(canopy) <= 99999.99);
}

export function readyForPlacement(draft: Draft, season: Season) {
  return validIndividualCanopy(draft.canopy, draft.invalidCanopy) && Boolean(draft.planId || (draft.crop && draft.cultivation
    && draft.date >= season.start_date && draft.date <= season.end_date));
}

/**
 * Settings of the row and area tools (#2117). Spacing overrides the crop's effective spacing while
 * set; undefined follows the crop, null is an entry that does not parse.
 */
export interface PlantingToolSettings {
  plantSpacing?: number | null;
  rowSpacing?: number | null;
  along: 'length' | 'width';
  /** Edge margins; undefined keeps the automatic clearance from spacing and diameter (#2140). */
  marginWidth?: number | null;
  marginLength?: number | null;
  limit?: number | null;
}

export interface ToolNotice {
  problem: string;
  max: number;
  free: number;
  cap: number;
  clearance?: PlantingClearance;
  bound?: string;
  other?: string;
}

export const DEFAULT_TOOL_SETTINGS: PlantingToolSettings = {
  along: 'length',
};

interface Editor {
  open: boolean;
  parent: PlacementParent | null;
  planId: number | null;
  selectedKey: string | null;
  draft: Draft | null;
  placing: PlantingTool | null;
  tool: PlantingToolSettings;
  /** Why the last row or area added nothing, e.g. a full grid or missing spacing. */
  toolNotice: ToolNotice | null;
  saving: boolean;
  positionSave: boolean;
  error: PlacementError | null;
}

const initialEditor: Editor = {
  open: false, parent: null, planId: null, selectedKey: null,
  draft: null, placing: null, tool: DEFAULT_TOOL_SETTINGS, toolNotice: null, saving: false, positionSave: false, error: null,
};

type PlanResult = { scope: string; plans: PlantingPlan[]; failed: boolean };
const NO_PLANS: PlantingPlan[] = [];

function latestPlan(known: PlantingPlan | undefined, incoming: PlantingPlan) {
  return known?.updated_at && incoming.updated_at && known.updated_at > incoming.updated_at ? known : incoming;
}

function placementDraft(parent: PlacementParent, season: Season, plan?: PlantingPlan, allowCountOnly = false): Draft {
  const today = formatDateToAPI(new Date());
  const defaultDate = today < season.start_date ? season.start_date : today > season.end_date ? season.end_date : today;
  return {
    planId: plan?.id, expectedUpdatedAt: plan?.updated_at, parent,
    crop: plan?.crop ?? null, date: plan?.planting_date ?? defaultDate,
    cultivation: plan?.cultivation_type ?? '', canopy: plan?.estimated_canopy_diameter_m,
    count: plan?.individual_count, allowCountOnly,
    requestId: crypto.randomUUID(),
    stems: plan?.individual_positions?.map(stem => ({ ...stem, key: stem.id })) ?? [],
  };
}

function matchesSavedPlacement(draft: Draft, plan: PlantingPlan | undefined) {
  const positions = plan?.individual_positions ?? [];
  const savedParent = plan && planPlacementParent(plan);
  if (!plan || !savedParent || !draft.expectedUpdatedAt || draft.expectedUpdatedAt !== plan.updated_at
    || !matchesPlacementParent(draft.parent, savedParent) || draft.stems.length !== positions.length
    || draft.count !== plan.individual_count || Number(draft.canopy ?? 0) !== Number(plan.estimated_canopy_diameter_m ?? 0)
    || draft.crop !== plan.crop || draft.date !== plan.planting_date || draft.cultivation !== plan.cultivation_type) return false;
  const saved = new Map(positions.map(stem => [stem.id, stem]));
  return draft.stems.every(stem => {
    const position = stem.id ? saved.get(stem.id) : undefined;
    return position && !stem.graphic && stem.x_m === position.x_m && stem.y_m === position.y_m;
  });
}

export function newGraphicPlacementInput(draft: Draft, scene: GraphicPlacementScene): GraphicPlacementInput {
  return {
    request_id: draft.requestId, scene,
    points: draft.stems.flatMap(stem => stem.graphic ? [stem.graphic] : []),
    crop: draft.crop ?? undefined, planting_date: draft.date, cultivation_type: draft.cultivation,
    estimated_canopy_diameter_m: draft.canopy,
    ...(draft.count == null ? {} : { individual_count: draft.count, pending_parent: draft.parent }),
  };
}

export function useIndividualPlants(
  location: number | null, season: Season | undefined, canEdit: boolean, requestedPlan?: number, requestedEdit = false,
  onReassigned?: (reassignment: IndividualMoveReassignment) => void,
) {
  const scope = location && season?.id ? `${location}:${season.id}` : '';
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<PlanResult | null>(null);
  const [state, setState] = useState({ scope, editor: initialEditor });
  const nextStemId = useRef(0);
  const revealedPlan = useRef<string | null>(null);
  const loadGeneration = useRef(0);
  const scopeGeneration = useRef(0);
  const mutationGeneration = useRef(0);
  const saving = useRef(false);
  const [movingPlans, setMovingPlans] = useState<ReadonlySet<number>>(new Set());
  const [moveFailure, setMoveFailure] = useState<{
    scope: string; error: PlacementFailure; action: 'move' | 'remove';
  } | null>(null);
  // A move whose records cannot follow a split stops and names them (#2126).
  const [blockedMove, setBlockedMove] = useState<{ scope: string; assessment: IndividualMoveAssessment } | null>(null);
  const blockedFailure = (error: unknown) => {
    if (!isAxiosError(error) || error.response?.status !== 409) return false;
    const assessment: IndividualMoveAssessment | undefined = error.response.data?.assessment;
    if (!assessment) return false;
    setBlockedMove({ scope, assessment });
    return true;
  };
  const closeBlockedMove = () => setBlockedMove(null);
  const showMoveError = (error: PlacementFailure | null, action: 'move' | 'remove' = 'move') =>
    setMoveFailure(error && { scope, error, action });
  if (state.scope !== scope) {
    setState({ scope, editor: initialEditor });
    setBlockedMove(null);
  }
  const editor = state.scope === scope ? state.editor : initialEditor;
  const current = result?.scope === scope ? result : null;
  const plans = current?.plans ?? NO_PLANS;

  useEffect(() => { scopeGeneration.current += 1; }, [scope]);
  useEffect(() => {
    if (!location || !scope || !season) return;
    const abort = new AbortController();
    const mutationAtStart = mutationGeneration.current;
    void plantingPlanAPI.listIndividualAtLocation(location, abort.signal).then(({ results }) => {
      if (abort.signal.aborted) return;
      // A pre-write list can still include replaced positions or miss a newly created plan.
      if (mutationAtStart !== mutationGeneration.current) {
        setAttempt(value => value + 1);
        return;
      }
      loadGeneration.current += 1;
      setResult(value => {
        const previous = new Map((value?.scope === scope ? value.plans : []).map(plan => [plan.id, plan]));
        const plans = results.map(plan => latestPlan(previous.get(plan.id), plan));
        return { scope, plans, failed: false };
      });
      const requestKey = requestedPlan ? `${scope}:${requestedPlan}:${requestedEdit}` : null;
      const requested = requestKey && requestKey !== revealedPlan.current
        ? results.find(plan => plan.id === requestedPlan) : undefined;
      const parent = requested ? planPlacementParent(requested) : null;
      const planId = requested?.id;
      if (planId === undefined || !parent) return;
      revealedPlan.current = requestKey;
      setState(value => value.scope === scope ? {
        scope, editor: {
          ...initialEditor, open: true, planId, parent,
          selectedKey: requested?.individual_positions?.[0]?.id ?? null,
          draft: requestedEdit && canEdit ? placementDraft(parent, season, requested) : null,
        },
      } : value);
    }).catch(() => {
      if (!abort.signal.aborted) setResult(value => ({
        scope, plans: value?.scope === scope ? value.plans : [], failed: true,
      }));
    });
    return () => abort.abort();
  }, [location, scope, attempt, requestedPlan, requestedEdit, canEdit, season]);

  const update = (changes: Partial<Editor> | ((source: Editor) => Partial<Editor>)) => {
    setState(value => {
      if (value.scope !== scope) return value;
      const next = typeof changes === 'function' ? changes(value.editor) : changes;
      return { scope, editor: { ...value.editor, ...next } };
    });
  };

  const updateDraft = (changes: Partial<Draft>) => update(value => ({
    draft: value.draft ? { ...value.draft, ...changes } : null, error: null,
  }));

  const mergeConfirmedPlans = (saved: readonly PlantingPlan[], generation: number, mutation = false,
    retired: readonly number[] = []) => {
    if (scopeGeneration.current !== generation) return false;
    if (mutation) mutationGeneration.current += 1;
    setResult(value => {
      if (value?.scope !== scope) return value;
      const byId = new Map(value.plans.map(plan => [plan.id, plan]));
      for (const id of retired) byId.delete(id);
      for (const plan of saved) byId.set(plan.id, latestPlan(byId.get(plan.id), plan));
      return { ...value, plans: [...byId.values()] };
    });
    return true;
  };
  const applyConfirmedGroupPlans = (saved: readonly PlantingPlan[], retired: readonly number[]) => {
    const individual = saved.filter(plan => plan.parcel != null || plan.site != null || plan.placement_mode === 'individual_bed');
    return mergeConfirmedPlans(individual, scopeGeneration.current, true, retired);
  };
  const mergeMoveResponse = (data: IndividualMoveResponse, generation: number) => {
    if (!mergeConfirmedPlans(data.plans, generation, true, data.retired_plans)) return false;
    const reassignment = data.reassignment;
    if (reassignment && (reassignment.split || reassignment.merged || reassignment.harvest_shares)) {
      onReassigned?.(reassignment);
    }
    return true;
  };

  const select = (planId: number | null, parent: PlacementParent | null, selectedKey: string | null = null) => {
    update(value => value.draft
      ? ((value.draft.planId ?? null) === planId ? { selectedKey } : {})
      : { open: true, planId, parent, selectedKey });
  };

  const startDraft = (parent: PlacementParent, plan?: PlantingPlan, selection?: {
    action: IndividualPlacementAction; stemId: string;
  }, allowCountOnly = false) => {
    // A pending removal changes this plan version, so wait before opening a draft.
    if (!canEdit || !season || saving.current || (plan?.id && movingPlans.has(plan.id))) return;
    const draft = placementDraft(parent, season, plan, allowCountOnly);
    const action = selection?.action;
    const requestedStem = selection && draft.stems.find(stem => stem.key === selection.stemId);
    if (selection && (!requestedStem || !plan?.updated_at)) return;
    if (action === 'add' && draft.stems.length >= individualPositionLimit(draft.count)) return;
    if (action === 'remove') {
      if (!canRemoveIndividualStem(draft.stems.length, draft.count)) return;
      draft.stems = draft.stems.filter(stem => stem.key !== selection?.stemId);
    }
    update(value => {
      if (selection && value.draft) return {};
      return {
        open: true, error: null, parent, planId: plan?.id ?? null, tool: DEFAULT_TOOL_SETTINGS, toolNotice: null,
        placing: (!plan && !allowCountOnly) || action === 'add' ? 'add' : null,
        selectedKey: (action === 'remove' ? draft.stems[0] : requestedStem || draft.stems[0])?.key ?? null,
        draft,
      };
    });
  };

  const addStems = (points: readonly PointToAdd[]) => {
    const added = points.map(point => ({ ...point, key: `new-${nextStemId.current++}` }));
    update(value => {
      if (!value.draft || !added.length) return {};
      const nextCount = value.draft.stems.length + added.length;
      if (nextCount > MAX_INDIVIDUAL_POSITIONS) return { error: 'positionLimit' };
      if (nextCount > individualPositionLimit(value.draft.count)) return { error: 'countExhausted' };
      return {
        draft: withStems(value.draft, [...value.draft.stems, ...added]),
        selectedKey: added[added.length - 1].key, error: null,
      };
    });
  };
  const addStem = (point: PointToAdd) => addStems([point]);
  /** Replaces the plants of a resized or moved area as one step. */
  const replaceStems = (removed: ReadonlySet<string>, points: readonly PointToAdd[]) => {
    const added = points.map(point => ({ ...point, key: `new-${nextStemId.current++}` }));
    update(value => {
      if (!value.draft) return {};
      const kept = value.draft.stems.filter(stem => !removed.has(stem.key));
      const nextCount = kept.length + added.length;
      if (nextCount > MAX_INDIVIDUAL_POSITIONS) return { error: 'positionLimit' };
      if (nextCount > individualPositionLimit(value.draft.count)) return { error: 'countExhausted' };
      return {
        draft: withStems(value.draft, [...kept, ...added]),
        selectedKey: added[added.length - 1]?.key ?? kept[0]?.key ?? null, error: null,
      };
    });
  };

  const changeStem = (stemKey: string, point: PointToAdd | null) => update(value => {
    if (!value.draft) return {};
    if (!point && value.draft.planId && !canRemoveIndividualStem(value.draft.stems.length, value.draft.count)) return {};
    const stems = point
      ? value.draft.stems.map(stem => stem.key === stemKey ? { ...stem, ...point } : stem)
      : value.draft.stems.filter(stem => stem.key !== stemKey);
    return {
      draft: withStems(value.draft, stems), error: null,
      selectedKey: point ? stemKey : stems[0]?.key ?? null,
    };
  });

  /** Moves several draft stems in one step, so one keypress is one change (#1779). */
  const changeStems = (changes: ReadonlyMap<string, PointToAdd>) => update(value => {
    if (!value.draft) return {};
    const stems = value.draft.stems.map(stem => {
      const point = changes.get(stem.key);
      return point ? { ...stem, ...point } : stem;
    });
    return { draft: withStems(value.draft, stems), error: null };
  });

  /** Undoes or redoes one placement, move or removal of the draft. */
  const stepStems = (direction: 'undo' | 'redo') => update(value => {
    if (!value.draft) return {};
    const history = value.draft.history ?? emptyDraftHistory<DraftStem[]>();
    const result = direction === 'undo' ? undoDraftStep(history, value.draft.stems) : redoDraftStep(history, value.draft.stems);
    if (!result) return {};
    const selectedKey = result.value.some(stem => stem.key === value.selectedKey)
      ? value.selectedKey : result.value[0]?.key ?? null;
    return { draft: { ...value.draft, stems: result.value, history: result.history }, error: null, selectedKey };
  });

  const save = async (scene?: GraphicPlacementScene, appendChoices?: GraphicAppendChoice[],
  ): Promise<number | null | undefined> => {
    const draft = editor.draft;
    if (!canEdit || !draft || draft.conflict || saving.current) return;
    const generation = scopeGeneration.current;
    const updateSavingDraft = (changes: Partial<Editor>) => update(value => (
      value.draft?.requestId === draft.requestId ? changes : {}
    ));
    saving.current = true;
    showMoveError(null);
    update({ saving: true, error: null, placing: null });
    const positions = draft.stems.flatMap(({ graphic, id }) => graphic ? [{ ...graphic, id }] : []);
    const data: IndividualPlacementInput = {
      individual_positions: draft.stems.filter(stem => !stem.graphic).map(({ id, x_m, y_m }) => ({ id, x_m, y_m })),
      ...(draft.canopy === undefined ? {} : { estimated_canopy_diameter_m: draft.canopy }),
      ...(draft.count === undefined ? {} : { individual_count: draft.count }),
    };
    try {
      const saveLegacy = async () => draft.planId && draft.expectedUpdatedAt
        ? (await plantingPlanAPI.saveIndividualPlacement(draft.planId, draft.expectedUpdatedAt, data)).data
        : (await plantingPlanAPI.createIndividual({ ...data, ...placementParentFields(draft.parent),
          crop: draft.crop, planting_date: draft.date, cultivation_type: draft.cultivation })).data;
      if (positions.length && !scene) {
        updateSavingDraft({ error: 'geometryChanged', saving: false });
        return;
      }
      const placement = scene && positions.length ? (await plantingPlanAPI.saveGraphicPlacement(
        draft.planId ? {
          request_id: draft.requestId, scene, points: positions,
          estimated_canopy_diameter_m: draft.canopy, plan: draft.planId,
          placement_updated_at: draft.expectedUpdatedAt, existing_positions: data.individual_positions,
          individual_count: draft.count,
        } : { ...newGraphicPlacementInput(draft, scene), append_choices: appendChoices },
      )).data : { plans: [await saveLegacy()] };
      const saved = placement.plans;
      if (!mergeMoveResponse(placement, generation)) return;
      const plan = saved.find(item => item.id === draft.planId) ?? saved[0];
      updateSavingDraft({
        draft: null, open: false, saving: false, planId: plan?.id ?? null,
        parent: plan ? planPlacementParent(plan) : null,
        selectedKey: plan?.individual_positions?.[0]?.id ?? null,
      });
      return placement.undo_batch_id;
    } catch (error) {
      if (scopeGeneration.current === generation) {
        if (blockedFailure(error)) {
          updateSavingDraft({ saving: false });
          return;
        }
        const failure = saveError(error);
        if (typeof failure === 'string') updateSavingDraft({ saving: false, error: failure });
        else update(value => value.draft?.requestId === draft.requestId
          ? { draft: { ...value.draft, conflict: failure }, saving: false, error: null } : {});
      }
    } finally {
      saving.current = false;
    }
  };

  const moveSavedStems = (plan: PlantingPlan, stems: readonly string[], delta: { dx_m: number; dy_m: number },
    points?: (GraphicStemPoint & { id: string })[], scene?: GraphicPlacementScene): Promise<number | null> | null => {
    const known = plans.find(item => item.id === plan.id);
    if (plan.id === undefined || !plan.updated_at || known?.updated_at !== plan.updated_at
      || !stems.length || !stems.every(stem => known.individual_positions?.some(position => position.id === stem))
      || !canEdit || saving.current || (editor.draft && !(points && matchesSavedPlacement(editor.draft, known)))
      || movingPlans.has(plan.id) || (points && (!scene || stems.length !== points.length))) return null;
    if (!points && !delta.dx_m && !delta.dy_m) return null;
    const generation = scopeGeneration.current;
    const expected = { placement_updated_at: plan.updated_at };
    const planId = plan.id;
    saving.current = true;
    update({ saving: true });
    showMoveError(null);
    return (async () => {
      try {
        if (points && scene) {
          const { data } = await plantingPlanAPI.moveIndividualStem(planId, { ...expected, points, scene });
          if (!mergeMoveResponse(data, generation)) return null;
          if (editor.draft) update({ ...initialEditor });
          return data.undo_batch_id ?? null;
        }
        const { data } = await plantingPlanAPI.translateIndividualStems(planId, {
          ...expected, stems: [...stems], ...delta, ...(scene && { scene }),
        });
        return mergeConfirmedPlans([data.plan], generation, true) ? data.batch_id : null;
      } catch (error) {
        if (scopeGeneration.current === generation) {
          if (blockedFailure(error)) return null;
          showMoveError(saveError(error));
          if (isAxiosError(error) && error.response?.status === 409) {
            try {
              const { data: latest } = await plantingPlanAPI.get(planId);
              mergeConfirmedPlans([latest], generation);
            } catch { /* Keep the last confirmed positions while the move error is shown. */ }
          }
        }
        return null;
      } finally {
        saving.current = false;
        if (scopeGeneration.current === generation) update({ saving: false });
      }
    })();
  };

  const purePositionEdit = Boolean(editor.draft && !editor.draft.conflict && matchesSavedPlacement(editor.draft,
    plans.find(plan => plan.id === editor.draft?.planId)));
  const translate = (changes: ReadonlyMap<string, PointToAdd>, delta: { dx_m: number; dy_m: number },
    scene?: GraphicPlacementScene) => {
    const draft = editor.draft;
    if (!draft?.planId || !draft.expectedUpdatedAt || !purePositionEdit || !canEdit || saving.current) return null;
    const ids = draft.stems.flatMap(stem => stem.id && changes.has(stem.key) ? [stem.id] : []);
    if (!ids.length || ids.length !== changes.size || [...changes.values()].some(point => point.graphic)) return null;
    if (!delta.dx_m && !delta.dy_m) return Promise.resolve(null);
    const generation = scopeGeneration.current;
    const planId = draft.planId;
    const updateSameDraft = (changes: Partial<Editor>) => update(value => (
      value.draft?.requestId === draft.requestId ? changes : {}
    ));
    const preview = draft.stems.map(stem => ({ ...stem, ...changes.get(stem.key) }));
    saving.current = true;
    showMoveError(null);
    updateSameDraft({ saving: true, positionSave: true, error: null, draft: { ...draft, stems: preview } });
    return (async () => {
      try {
        const { data } = await plantingPlanAPI.translateIndividualStems(planId, {
          placement_updated_at: draft.expectedUpdatedAt!, stems: ids, ...delta, ...(scene && { scene }),
        });
        const plan = data.plan;
        if (!mergeConfirmedPlans([plan], generation, true)) return null;
        updateSameDraft({ saving: false, positionSave: false, draft: { ...draft, expectedUpdatedAt: plan.updated_at,
          stems: plan.individual_positions?.map(stem => ({ ...stem, key: stem.id })) ?? [], history: undefined } });
        return data.batch_id;
      } catch (error) {
        if (scopeGeneration.current !== generation) return null;
        const reason = saveError(error);
        if (typeof reason === 'object') showMoveError(reason);
        updateSameDraft({ draft, error: typeof reason === 'string' ? reason : null });
        await refreshSavedStemDraft();
        updateSameDraft({ saving: false, positionSave: false });
        return null;
      } finally {
        saving.current = false;
      }
    })();
  };
  const refreshSavedStemDraft = async () => {
    const draft = editor.draft;
    if (!draft?.planId || !season || !purePositionEdit) return;
    const generation = loadGeneration.current;
    const initialScope = scopeGeneration.current;
    try {
      const { data } = await plantingPlanAPI.get(draft.planId);
      const savedParent = planPlacementParent(data);
      if (!mergeConfirmedPlans([data], initialScope)) return;
      update(value => {
        if (value.draft !== draft || loadGeneration.current !== generation) return {};
        if (!savedParent || !matchesPlacementParent(draft.parent, savedParent)) return { draft: null, placing: null };
        return { draft: { ...placementDraft(savedParent, season, data), requestId: draft.requestId } };
      });
    } catch { /* The edit can still show its last confirmed positions and action error. */ }
  };

  // Removes selected saved plants, or only their positions, across plans in one validated
  // batch (#1727): every plan is checked first, and a single blocked plan saves nothing.
  const removeSavedStems = async (selection: IndividualStemSelection, mode: IndividualRemovalMode) => {
    const targets = selection.flatMap(({ planId, stemIds }) => {
      const plan = plans.find(item => item.id === planId);
      return plan ? [{ plan, stemIds }] : [];
    });
    if (!canEdit || saving.current || editor.draft || !targets.length || targets.length !== selection.length) return null;
    if (targets.some(({ plan, stemIds }) => !plan.updated_at || movingPlans.has(plan.id!)
      || individualRemovalBlock(plan, stemIds.length, mode))) return null;
    const ids = targets.map(({ plan }) => plan.id!);
    const generation = scopeGeneration.current;
    setMoveFailure(null);
    setMovingPlans(value => new Set([...value, ...ids]));
    try {
      const { data } = await plantingPlanAPI.removeIndividualStems({
        request_id: crypto.randomUUID(), mode,
        plans: targets.map(({ plan, stemIds }) => ({
          plan: plan.id!, placement_updated_at: plan.updated_at!, stems: [...stemIds],
        })),
      });
      return mergeConfirmedPlans(data.plans, generation, true) ? data.batch_id : null;
    } catch (error) {
      if (scopeGeneration.current !== generation) return null;
      showMoveError(saveError(error), 'remove');
      if (isAxiosError(error) && error.response?.status === 409) setAttempt(value => value + 1);
      return null;
    } finally {
      setMovingPlans(value => {
        const next = new Set(value);
        for (const id of ids) next.delete(id);
        return next;
      });
    }
  };

  return {
    blockedMove: blockedMove?.scope === scope ? blockedMove.assessment : null,
    closeBlockedMove, plans, editor, canEdit, update, translate, purePositionEdit, refreshSavedStemDraft, removeSavedStems, updateDraft, select, startDraft, addStem, addStems, replaceStems, changeStem, changeStems, save,
    undoStems: () => stepStems('undo'), redoStems: () => stepStems('redo'),
    canUndoStems: Boolean(editor.draft?.history?.past.length), canRedoStems: Boolean(editor.draft?.history?.future.length),
    movingPlans, moveSavedStems, applyConfirmedGroupPlans, showMoveError, moveError: moveFailure?.scope === scope ? moveFailure.error : null,
    moveErrorAction: moveFailure?.scope === scope ? moveFailure.action : undefined,
    loading: Boolean(scope) && !current, failed: current?.failed ?? false,
    refresh: () => setAttempt(value => value + 1),
  };
}

export type IndividualPlantsController = ReturnType<typeof useIndividualPlants>;
