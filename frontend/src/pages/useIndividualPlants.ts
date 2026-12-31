import { useEffect, useRef, useState } from 'react';
import useEventCallback from '@mui/utils/useEventCallback';
import {
  emptyDraftHistory, recordDraftStep, redoDraftStep, undoDraftStep, type DraftHistory,
} from './draftHistory';
import { isAxiosError } from 'axios';
import { plantingPlanAPI } from '../api/api';
import { explainGraphicSaveError } from '../api/errors';
import type {
  GraphicAppendChoice, GraphicAppendGroup, IndividualMoveAssessment, IndividualMoveReassignment, IndividualMoveResponse, GraphicPlacementInput, GraphicPlacementScene, GraphicStemPoint, IndividualPlacementInput, IndividualPlacementParent, PlantingPlan, PlanCultivationType, Season, StemCoordinates,
} from '../api/types';
import { useMetreGrid } from '../hooks/useMetreGrid';
import { formatDateToAPI } from '../utils/isoDate';
import { METRIC_GRID, type MetreGrid } from '../utils/metreGrid';
import type { PlantingClearance } from '../planting-plans/plantLayouts';
import { readGraphicConflict, type GraphicConflict } from '../utils/graphicConflicts';
import {
  canRemoveIndividualStem, individualRemovalBlock, matchesPlacementParent, placementParentFields, planPlacementParent,
  type IndividualRemovalMode, type PlacementParent,
} from './individualPlantGeometry';
import { individualPositionLimit, MAX_INDIVIDUAL_POSITIONS } from './individualPlantGeneration';
import type { Rect } from './graphicalLayoutUtils';
import type { PlantingTool } from './individualPlantTools';
import { placementParentKey } from './useGraphicAppendPreview';

/** A drawn planting area (#2117): its plants share the rectangle, in the draft parent's metres. */
export interface DraftArea { id: string; rect: Rect }
export type PointToAdd = StemCoordinates & { graphic?: GraphicStemPoint; area?: DraftArea };
export type DraftStem = PointToAdd & {
  id?: string; key: string;
  /** The placement that added it; the plants of one row or area are saved together (#2716). */
  batch?: string;
};
/** A plant of the draft that is not saved yet. */
export const isUnsavedStem = (stem: DraftStem) => Boolean(stem.graphic && !stem.id);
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
  /**
   * Plants are saved as soon as they are placed (#2716). The draft then only holds what is not saved yet
   * next to the positions of its plan; Undo and Redo are the workspace's.
   */
  direct?: boolean;
  /** Where a session without a plan returns to when its first plant is taken back. */
  sessionParent?: PlacementParent;
  /** The plan this session writes into per growing area (`placementParentKey`): later plants join it. */
  areaPlans?: Record<string, number>;
  /**
   * Plans this direct session wrote to that Undo removed (#2771): if Redo brings one back while
   * the session keeps the same tool, crop, date and cultivation, the session follows it again.
   */
  undoneAreaPlans?: Record<string, number>;
  /**
   * Growing areas whose plan this session joined: its plants add to the plan's count instead of filling pending
   * ones, so the draft shows no exact count there.
   */
  addedAreas?: string[];
  /** The answer to which of several matching plans a growing area joins; null starts a new plan. */
  areaChoices?: Record<string, number | null>;
}

/** Several plans match a first plant of a growing area: the grower chooses once (#2716). */
export interface AppendQuestion {
  parent: IndividualPlacementParent;
  group: GraphicAppendGroup;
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
type PlacementError = (typeof collisionErrors)[keyof typeof collisionErrors] | 'locationSizeMissing' | 'saveFailed';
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

const RETRYABLE_INDIVIDUAL_ERRORS: ReadonlySet<PlacementError> = new Set([
  'geometryChanged',
  'appendChanged',
]);

/** Maps an individual-plant error key and optional raw failure via the shared Graphic save-error helper (#2777). */
export function explainIndividualPlantError(
  error: PlacementError,
  cause: unknown,
  t: (key: string, options?: Record<string, unknown>) => string,
): { message: string; retryable: boolean } {
  if (error !== 'saveFailed') {
    return {
      message: t(`fields:individualPlants.${error}`),
      retryable: RETRYABLE_INDIVIDUAL_ERRORS.has(error),
    };
  }
  const explained = explainGraphicSaveError(cause, t, {
    fallback: t('fields:individualPlants.saveFailed'),
    unconfirmedFallback: t('fields:individualPlants.saveUnconfirmed'),
    operation: 'plan_save',
  });
  return { message: explained.message, retryable: explained.retryable };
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
  /** Raw error for `saveFailed`, mapped through the shared Graphic save-error helper (#2777). */
  errorCause?: unknown;
  /** The pending question of a direct session; its plants wait unsaved until it is answered. */
  question: AppendQuestion | null;
}

const initialEditor: Editor = {
  open: false, parent: null, planId: null, selectedKey: null,
  draft: null, placing: null, tool: DEFAULT_TOOL_SETTINGS, toolNotice: null, saving: false, positionSave: false, error: null, errorCause: undefined,
  question: null,
};

type PlanResult = { scope: string; plans: PlantingPlan[]; failed: boolean };
const NO_PLANS: PlantingPlan[] = [];
const CANOPY_SAVE_DELAY_MS = 500;

const sameCanopy = (plan: PlantingPlan, canopy: Draft['canopy']) => (
  plan.estimated_canopy_diameter_m == null || canopy == null
    ? plan.estimated_canopy_diameter_m == null && canopy == null
    : Number(plan.estimated_canopy_diameter_m) === Number(canopy));

function latestPlan(known: PlantingPlan | undefined, incoming: PlantingPlan) {
  return known?.updated_at && incoming.updated_at && known.updated_at > incoming.updated_at ? known : incoming;
}

function placementDraft(parent: PlacementParent, season: Season, plan?: PlantingPlan, allowCountOnly = false): Draft {
  const today = formatDateToAPI(new Date());
  const defaultDate = today < season.start_date ? season.start_date : today > season.end_date ? season.end_date : today;
  return {
    planId: plan?.id, expectedUpdatedAt: plan?.updated_at, parent,
    crop: plan?.crop ?? null, date: plan ? (plan.planting_date ?? '') : defaultDate,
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
    || (!draft.direct && draft.count !== plan.individual_count) || Number(draft.canopy ?? 0) !== Number(plan.estimated_canopy_diameter_m ?? 0)
    || draft.crop !== plan.crop || draft.date !== (plan.planting_date ?? '') || draft.cultivation !== plan.cultivation_type) return false;
  const saved = new Map(positions.map(stem => [stem.id, stem]));
  return draft.stems.every(stem => {
    const position = stem.id ? saved.get(stem.id) : undefined;
    return position && !stem.graphic && stem.x_m === position.x_m && stem.y_m === position.y_m;
  });
}

export function newGraphicPlacementInput(
  draft: Draft, scene: GraphicPlacementScene, grid: MetreGrid = METRIC_GRID,
): GraphicPlacementInput {
  return {
    ...grid.request,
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
  onDirectWrite?: (batchId: number | null) => void,
) {
  const grid = useMetreGrid();
  const scope = location && season?.id ? `${location}:${season.id}` : '';
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<PlanResult | null>(null);
  const [state, setState] = useState({ scope, editor: initialEditor });
  const nextStemId = useRef(0);
  const revealedPlan = useRef<string | null>(null);
  const draftRefreshGeneration = useRef(0);
  const scopeGeneration = useRef(0);
  const mutationGeneration = useRef(0);
  const saving = useRef(false);
  const [movingPlans, setMovingPlans] = useState<ReadonlySet<number>>(new Set());
  const [moveFailure, setMoveFailure] = useState<{
    scope: string; error: PlacementFailure; action: 'move' | 'remove'; cause?: unknown;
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
  const showMoveError = (error: PlacementFailure | null, action: 'move' | 'remove' = 'move', cause?: unknown) =>
    setMoveFailure(error && { scope, error, action, cause });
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
      const merged = {
        ...value.editor,
        ...next,
        ...('error' in next && !('errorCause' in next) ? { errorCause: undefined } : {}),
      };
      if ('placing' in next && next.placing !== value.editor.placing && merged.draft?.undoneAreaPlans) {
        merged.draft = { ...merged.draft, undoneAreaPlans: undefined };
      }
      return { scope, editor: merged };
    });
  };

  const updateDraft = (changes: Partial<Draft>) => update(value => {
    const changesPlan = 'crop' in changes || 'date' in changes || 'cultivation' in changes;
    const forgetChoices = Boolean(value.draft?.direct && changesPlan);
    return {
      draft: value.draft
        ? {
          ...value.draft, ...changes,
          ...(forgetChoices ? { areaChoices: undefined, undoneAreaPlans: undefined } : {}),
        } : null,
      error: null, ...(forgetChoices ? { question: null } : {}),
    };
  });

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
    // A new placement and adding plants to a saved plan save each plant at once (#2716).
    if ((!plan && !allowCountOnly) || action === 'add') {
      Object.assign(draft, {
        direct: true, sessionParent: parent,
        areaPlans: plan?.id === undefined ? {} : { [placementParentKey(parent)]: plan.id },
      });
    }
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
        open: true, error: null, question: null, parent, planId: plan?.id ?? null, tool: DEFAULT_TOOL_SETTINGS, toolNotice: null,
        placing: (!plan && !allowCountOnly) || action === 'add' ? 'add' : null,
        selectedKey: (action === 'remove' ? draft.stems[0] : requestedStem || draft.stems[0])?.key ?? null,
        draft,
      };
    });
  };

  const addStems = (points: readonly PointToAdd[]) => {
    // A direct session writes only location-wide points, which need a measured location (#3304).
    if (editor.draft?.direct && points.some(point => !point.graphic)) {
      update({ error: null, toolNotice: { problem: 'locationSizeMissing', max: 0, free: 0, cap: 0 } });
      return false;
    }
    const batch = `batch-${nextStemId.current}`;
    const added = points.map(point => ({ ...point, key: `new-${nextStemId.current++}`, batch }));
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
    return true;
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
    // Saved plants of a direct session change through their own checked writes.
    if (value.draft.direct && !value.draft.stems.some(stem => stem.key === stemKey && isUnsavedStem(stem))) return {};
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
    if (value.draft.direct && value.draft.stems.some(stem => changes.has(stem.key) && !isUnsavedStem(stem))) return {};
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


  // Direct sessions (#2716) write every placement as soon as it is placed. The scene and the latest plans
  // are read when a write starts, so plants placed meanwhile wait for their turn and join the same plan.
  const directScene = useRef<GraphicPlacementScene | undefined>(undefined);
  const plansRef = useRef(plans);
  const onDirectWriteRef = useRef(onDirectWrite);
  const requestIds = useRef(new Map<string, string>());
  useEffect(() => {
    plansRef.current = plans;
    onDirectWriteRef.current = onDirectWrite;
  });
  const provideScene = useEventCallback((scene: GraphicPlacementScene | undefined) => { directScene.current = scene; });

  const failDirect = (error: unknown, requestId: string, rejected: readonly string[] = []) => {
    if (blockedFailure(error)) {
      // The dialog names the blocker; the rejected plants are dropped so the effect does not resend them forever.
      update(value => ({
        saving: false,
        ...(value.draft?.requestId === requestId && {
          draft: { ...value.draft, stems: value.draft.stems.filter(stem => !rejected.includes(stem.key)) },
        }),
      }));
      return;
    }
    const failure = saveError(error);
    if (typeof failure === 'string') update({ saving: false, error: failure, errorCause: error });
    else update(value => value.draft?.requestId === requestId
      ? { draft: { ...value.draft, conflict: failure }, saving: false, error: null } : { saving: false });
  };

  /** Writes the next placement of the direct draft: one checked write for each plant or drawn row or area. */
  const writeDirect = async (draft: Draft) => {
    const first = draft.stems.find(isUnsavedStem);
    if (!first?.graphic || !canEdit || saving.current) return;
    const scene = directScene.current;
    if (!scene) {
      update({ error: 'geometryChanged' });
      return;
    }
    const key = placementParentKey(first.graphic.parent);
    const written = draft.stems.filter(stem => isUnsavedStem(stem) && stem.batch === first.batch
      && stem.graphic && placementParentKey(stem.graphic.parent) === key);
    const requestId = requestIds.current.get(first.key) ?? crypto.randomUUID();
    requestIds.current.set(first.key, requestId);
    const generation = scopeGeneration.current;
    saving.current = true;
    showMoveError(null);
    update({ saving: true, error: null });
    try {
      const points = written.map(stem => stem.graphic!);
      const target = draft.areaPlans?.[key];
      let input: GraphicPlacementInput;
      if (target === undefined) {
        const base: GraphicPlacementInput = {
          ...grid.request,
          request_id: requestId, scene, points, crop: draft.crop ?? undefined, planting_date: draft.date,
          cultivation_type: draft.cultivation, estimated_canopy_diameter_m: draft.canopy,
        };
        const { data: preview } = await plantingPlanAPI.previewGraphicPlacement(base);
        const group = preview.groups.find(item => placementParentKey(item.parent) === key);
        if (!group) {
          update({ saving: false, error: 'geometryChanged' });
          return;
        }
        const answer = draft.areaChoices?.[key];
        if (group.candidates.length > 1 && answer === undefined) {
          update({ saving: false, question: { parent: group.parent, group } });
          return;
        }
        const plan = answer !== undefined ? answer : group.candidates[0]?.plan ?? null;
        input = { ...base, append_choices: [{ parent: group.parent, plan, match_token: group.match_token }] };
      } else {
        const plan = plansRef.current.find(item => item.id === target);
        if (!plan?.updated_at) {
          update({ saving: false, error: 'placementUnavailable' });
          setAttempt(value => value + 1);
          return;
        }
        input = {
          ...grid.request,
          request_id: requestId, scene, points, plan: target, placement_updated_at: plan.updated_at,
          ...(draft.addedAreas?.includes(key) && plan.individual_count != null
            && { individual_count: plan.individual_count + points.length }),
        };
      }
      const { data: placement } = await plantingPlanAPI.saveGraphicPlacement(input);
      if (!mergeMoveResponse(placement, generation)) return;
      const saved = placement.plans[0];
      requestIds.current.delete(first.key);
      update(value => {
        const current = value.draft;
        if (!current || current.requestId !== draft.requestId) return { saving: false };
        const done = new Set(written.map(stem => stem.key));
        const remaining = current.stems.filter(stem => !done.has(stem.key));
        const areaPlans = { ...current.areaPlans, [key]: saved.id! };
        const addedAreas = target === undefined && !current.addedAreas?.includes(key)
          ? [...(current.addedAreas ?? []), key] : current.addedAreas;
        if (current.planId !== undefined && current.planId !== saved.id) {
          return {
            saving: false,
            draft: { ...current, stems: remaining, areaPlans, undoneAreaPlans: undefined, addedAreas },
          };
        }
        // The first plant of the session makes its plan the one the editor follows.
        const parent = planPlacementParent(saved) ?? current.parent;
        return {
          saving: false, parent, planId: saved.id ?? null, selectedKey: saved.individual_positions?.at(-1)?.id ?? null,
          draft: {
            ...current, planId: saved.id, expectedUpdatedAt: saved.updated_at, parent,
            count: addedAreas?.includes(key) ? undefined : saved.individual_count,
            areaPlans, undoneAreaPlans: undefined, addedAreas,
            stems: [...(saved.individual_positions ?? []).map(stem => ({ ...stem, key: stem.id })), ...remaining.filter(isUnsavedStem)],
          },
        };
      });
      onDirectWriteRef.current?.(placement.undo_batch_id ?? null);
    } catch (error) {
      if (scopeGeneration.current === generation) failDirect(error, draft.requestId, written.map(stem => stem.key));
    } finally {
      saving.current = false;
    }
  };

  /** Saves a changed plant diameter of a session plan like an edit of a saved plan. */
  const writeCanopy = async (draft: Draft, plan: PlantingPlan) => {
    if (saving.current || plan.id === undefined || !plan.updated_at) return;
    const generation = scopeGeneration.current;
    saving.current = true;
    update({ saving: true, error: null });
    try {
      const { data } = await plantingPlanAPI.saveIndividualPlacement(plan.id, plan.updated_at, {
        individual_positions: (plan.individual_positions ?? []).map(({ id, x_m, y_m }) => ({ id, x_m, y_m })),
        estimated_canopy_diameter_m: draft.canopy ?? null,
      });
      if (!mergeConfirmedPlans([data], generation, true)) return;
      update(value => value.draft?.requestId === draft.requestId
        ? { saving: false, draft: value.draft.planId === data.id
          ? { ...value.draft, expectedUpdatedAt: data.updated_at } : value.draft } : { saving: false });
    } catch (error) {
      if (scopeGeneration.current === generation) failDirect(error, draft.requestId);
    } finally {
      saving.current = false;
    }
  };

  const sessionPlans = (draft: Draft | null) => Object.values(draft?.areaPlans ?? {})
    .flatMap(id => plans.find(item => item.id === id) ?? []);
  const draftCanopy = editor.draft?.canopy;
  const canopyTarget = editor.draft?.direct && !editor.draft.invalidCanopy && validIndividualCanopy(draftCanopy)
    && !editor.draft.stems.some(isUnsavedStem)
    ? sessionPlans(editor.draft).find(plan => !sameCanopy(plan, draftCanopy)) : undefined;
  const runDirect = useEventCallback(() => {
    const draft = editor.draft;
    if (!draft?.direct || !canEdit || editor.saving || editor.error || editor.question || draft.conflict || saving.current) return;
    if (draft.stems.some(isUnsavedStem)) {
      void writeDirect(draft);
      return;
    }
    // The draft follows its plans: a plant taken back or changed elsewhere shows as saved (#2716),
    // and Redo restoring a removed session plan attaches the session to it again (#2771).
    if (!current) return;
    const plan = draft.planId === undefined ? undefined : plans.find(item => item.id === draft.planId);
    const areaEntries = Object.entries(draft.areaPlans ?? {});
    const known = areaEntries.filter(([, id]) => plans.some(item => item.id === id));
    const missing = areaEntries.filter(([, id]) => !plans.some(item => item.id === id));
    const undoneEntries = Object.entries(draft.undoneAreaPlans ?? {});
    const restored = undoneEntries.filter(([, id]) => plans.some(item => item.id === id));
    const lost = draft.planId !== undefined && !plan;
    const changed = Boolean(plan && plan.updated_at !== draft.expectedUpdatedAt);
    if (!lost && !changed && !missing.length && !restored.length) return;
    const areaPlans = Object.fromEntries([...known, ...restored]);
    const restoredKeys = new Set(restored.map(([key]) => key));
    const remainingUndone = [
      ...undoneEntries.filter(([key]) => !restoredKeys.has(key)),
      ...missing,
    ];
    const undoneAreaPlans = remainingUndone.length ? Object.fromEntries(remainingUndone) : undefined;
    const nextPlan = plan
      ?? (restored.length ? plans.find(item => item.id === restored[0][1]) : undefined)
      ?? (known.length ? plans.find(item => item.id === known[0][1]) : undefined);
    const stems = nextPlan?.individual_positions?.map(stem => ({ ...stem, key: stem.id })) ?? [];
    update(value => {
      if (!value.draft || value.draft.requestId !== draft.requestId) return {};
      if (!nextPlan) {
        const parent = value.draft.sessionParent ?? value.draft.parent;
        return {
          parent, planId: null, selectedKey: null,
          draft: {
            ...value.draft, planId: undefined, expectedUpdatedAt: undefined, parent, count: undefined,
            areaPlans, undoneAreaPlans, stems: [],
          },
        };
      }
      const parent = planPlacementParent(nextPlan) ?? value.draft.parent;
      const switchingPlan = value.draft.planId !== nextPlan.id;
      return {
        ...(switchingPlan && { parent, planId: nextPlan.id ?? null }),
        selectedKey: switchingPlan
          ? nextPlan.individual_positions?.at(-1)?.id ?? null
          : stems.some(stem => stem.key === value.selectedKey) ? value.selectedKey : null,
        draft: {
          ...value.draft,
          ...(switchingPlan && { planId: nextPlan.id, parent }),
          expectedUpdatedAt: nextPlan.updated_at,
          areaPlans,
          undoneAreaPlans,
          stems,
          count: value.draft.addedAreas?.includes(placementParentKey(parent)) ? undefined : nextPlan.individual_count,
        },
      };
    });
  });
  useEffect(() => { runDirect(); });
  const runCanopy = useEventCallback(() => {
    const draft = editor.draft;
    if (draft && canopyTarget && !editor.saving && !editor.error && !draft.conflict) void writeCanopy(draft, canopyTarget);
  });
  const canopyTargetId = canopyTarget?.id;
  const canopyTargetVersion = canopyTarget?.updated_at;
  useEffect(() => {
    if (canopyTargetId === undefined) return;
    const timer = window.setTimeout(runCanopy, CANOPY_SAVE_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [canopyTargetId, canopyTargetVersion, draftCanopy, editor.saving, editor.error, runCanopy]);

  /** Answers which of several matching plans the growing area of the first plant joins. */
  const answerQuestion = (plan: number | null) => update(value => value.question && value.draft ? {
    question: null, draft: { ...value.draft, areaChoices: {
      ...value.draft.areaChoices, [placementParentKey(value.question.parent)]: plan,
    } },
  } : {});
  /** Drops the plants and diameter that could not be saved and shows the saved state again. */
  const discardUnsaved = () => {
    update(value => {
      if (!value.draft) return {};
      const saved = sessionPlans(value.draft).find(plan => plan.id === value.draft?.planId);
      return {
        error: null, question: null,
        draft: {
          ...value.draft, stems: value.draft.stems.filter(stem => !isUnsavedStem(stem)), conflict: undefined,
          ...(saved && { canopy: saved.estimated_canopy_diameter_m, invalidCanopy: false }),
        },
      };
    });
    setAttempt(value => value + 1);
  };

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
          ...grid.request,
          request_id: draft.requestId, scene, points: positions,
          estimated_canopy_diameter_m: draft.canopy, plan: draft.planId,
          placement_updated_at: draft.expectedUpdatedAt, existing_positions: data.individual_positions,
          individual_count: draft.count,
        } : { ...newGraphicPlacementInput(draft, scene, grid), append_choices: appendChoices },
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
        if (typeof failure === 'string') updateSavingDraft({ saving: false, error: failure, errorCause: error });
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
          const { data } = await plantingPlanAPI.moveIndividualStem(planId, { ...expected, points, scene, ...grid.request });
          if (!mergeMoveResponse(data, generation)) return null;
          if (editor.draft && !editor.draft.direct) update({ ...initialEditor });
          return data.undo_batch_id ?? null;
        }
        const { data } = await plantingPlanAPI.translateIndividualStems(planId, {
          ...expected, stems: [...stems], ...delta, ...(scene && { scene }), ...grid.request,
        });
        return mergeConfirmedPlans([data.plan], generation, true) ? data.batch_id : null;
      } catch (error) {
        if (scopeGeneration.current === generation) {
          if (blockedFailure(error)) return null;
          showMoveError(saveError(error), 'move', error);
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
          placement_updated_at: draft.expectedUpdatedAt!, stems: ids, ...delta, ...(scene && { scene }), ...grid.request,
        });
        const plan = data.plan;
        if (!mergeConfirmedPlans([plan], generation, true)) return null;
        updateSameDraft({ saving: false, positionSave: false, draft: { ...draft, expectedUpdatedAt: plan.updated_at,
          stems: plan.individual_positions?.map(stem => ({ ...stem, key: stem.id })) ?? [], history: undefined } });
        return data.batch_id;
      } catch (error) {
        if (scopeGeneration.current !== generation) return null;
        const reason = saveError(error);
        if (typeof reason === 'object') showMoveError(reason, 'move', error);
        updateSameDraft({ draft, error: typeof reason === 'string' ? reason : null, errorCause: typeof reason === 'string' ? error : undefined });
        await refreshSavedStemDraft();
        updateSameDraft({ saving: false, positionSave: false });
        return null;
      } finally {
        saving.current = false;
      }
    })();
  };
  const refreshSavedStemDraft = async (direction?: 'undo' | 'redo') => {
    const draft = editor.draft;
    if (draft?.direct) {
      // A direct session keeps its draft: it follows the reloaded plans, also when Undo removed its plan (#2716)
      // or Redo restored it (#2771).
      const initialScope = scopeGeneration.current;
      const ids = [...new Set([
        ...(draft.planId === undefined ? [] : [draft.planId]),
        ...(direction === 'redo' ? Object.values(draft.undoneAreaPlans ?? {}) : []),
      ])];
      if (ids.length) {
        const settled = await Promise.allSettled(ids.map(id => plantingPlanAPI.get(id)));
        const loaded = settled.flatMap(item => item.status === 'fulfilled' ? [item.value.data] : []);
        if (loaded.length) {
          mergeConfirmedPlans(loaded, initialScope);
          if (settled.every(item => item.status === 'fulfilled')) return;
        }
      }
      setAttempt(value => value + 1);
      return;
    }
    if (!draft?.planId || !season || !purePositionEdit) return;
    const refreshId = ++draftRefreshGeneration.current;
    const initialScope = scopeGeneration.current;
    try {
      const { data } = await plantingPlanAPI.get(draft.planId);
      const savedParent = planPlacementParent(data);
      if (!mergeConfirmedPlans([data], initialScope, Boolean(direction))) return;
      update(value => {
        if (value.draft !== draft || draftRefreshGeneration.current !== refreshId) return {};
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
    const unsaved = editor.draft && !(editor.draft.direct && !editor.draft.stems.some(isUnsavedStem));
    if (!canEdit || saving.current || unsaved || !targets.length || targets.length !== selection.length) return null;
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
      showMoveError(saveError(error), 'remove', error);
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
    closeBlockedMove, plans, editor, canEdit, update, provideScene, answerQuestion, discardUnsaved,
    /** A placement or diameter of the direct session is waiting, being written, or needs an answer. */
    directUnsaved: Boolean(editor.draft?.direct && (editor.draft.stems.some(isUnsavedStem) || canopyTarget || editor.question
      || editor.draft.conflict || editor.error)), translate, purePositionEdit, refreshSavedStemDraft, removeSavedStems, updateDraft, select, startDraft, addStem, addStems, replaceStems, changeStem, changeStems, save,
    undoStems: () => stepStems('undo'), redoStems: () => stepStems('redo'),
    canUndoStems: Boolean(editor.draft?.history?.past.length), canRedoStems: Boolean(editor.draft?.history?.future.length),
    movingPlans, moveSavedStems, applyConfirmedGroupPlans, showMoveError, moveError: moveFailure?.scope === scope ? moveFailure.error : null,
    moveErrorAction: moveFailure?.scope === scope ? moveFailure.action : undefined,
    moveErrorCause: moveFailure?.scope === scope ? moveFailure.cause : undefined,
    loading: Boolean(scope) && !current, failed: current?.failed ?? false,
    refresh: () => setAttempt(value => value + 1),
  };
}

export type IndividualPlantsController = ReturnType<typeof useIndividualPlants>;
