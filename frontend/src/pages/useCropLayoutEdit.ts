import { useEffect, useRef, useState } from 'react';
import { isAxiosError } from 'axios';
import useEventCallback from '@mui/utils/useEventCallback';
import { plantingPlanAPI } from '../api/api';
import { explainGraphicSaveError, extractApiErrorCode } from '../api/errors';
import type {
  CropLayoutPlacementPreview, CropLayoutRecordedConflict, CropLayoutSpacingInput, GraphicPlacementScene, PlantLayout, PlantLayoutPart,
  PlantingPlan,
} from '../api/types';
import { formatCropDisplayName } from '../crops/cropDisplay';
import { cropLayoutCorrectionMessage } from '../planting-plans/cropLayoutCorrectionMessage';
import { proposeCropLayout } from '../planting-plans/cropLayoutPlacement';
import { useTranslation } from '../i18n';
import {
  generateRows, layoutExceedsBed, layoutIntersectsRect, layoutPartsOverlap, layoutRect, limitingRowClearance, MAX_LAYOUT_PARTS, partsBoundingBox,
  preferredRowDirection, rowFootprint, rowLayoutMargins,
  type GeneratedRows, type LayoutRect, type RowDirection,
} from '../planting-plans/plantLayouts';
import { withSpreadRows } from './cropLayoutRowCount';
import { schematicDirectionOfAngle, schematicRowAngle, turnSchematicRow } from './schematicRowDirection';
import type { PlantingPeriod } from './individualPlantGeneration';
import {
  emptyDraftHistory, recordDraftStep, redoDraftStep, undoDraftStep, type DraftHistory,
} from './draftHistory';
import { graphicConflictMessage, readGraphicConflict } from '../utils/graphicConflicts';
import { formatLocalizedNumber, getActiveFormattingLocale } from '../utils/numberLocalization';

/** A layout rectangle in metres in the bed frame; null while an input does not parse. */
interface CropLayoutDimensions {
  xM: number | null;
  yM: number | null;
  widthM: number | null;
  lengthM: number | null;
}

export interface CropLayoutValues extends CropLayoutDimensions {
  direction?: RowDirection;
  rowsDisabled?: true;
  /**
   * A fixed number of rows (#2662): they are spread across the rectangle and the row spacing follows.
   * Undefined keeps the row spacing fixed with an automatic count; null is an invalid entry.
   */
  requestedRows?: number | null;
  angleDeg?: number;
  /** Until explicitly chosen, the direction of new rows follows the longer side of the draft. */
  suggestDirection?: boolean;
  inRowSpacingM?: number | null;
  rowSpacingM?: number | null;
  /** Undefined keeps the automatic margin; null is an invalid entry. */
  marginM?: number | null;
  marginWidthM?: number | null;
  marginLengthM?: number | null;
  plantDiameterM?: number | null;
  plantLimit?: number | null;
}

export interface CropLayoutCreation {
  input: PlantingPlan;
  layout: PlantLayout;
  name: string;
  bed: { widthM: number; lengthM: number };
  spacing?: PlantingPlan['layout_spacing'];
  recommendedSpacing?: PlantingPlan['layout_recommended_spacing'];
  period?: PlantingPeriod | null;
  excluded?: readonly LayoutRect[];
  plantsPerSqm?: number | null;
  suggestDirection?: boolean;
}

export type CropLayoutConfirmation = CropLayoutPlacementPreview & { refreshed?: boolean };

/** The growing area a drawing session writes into (#2670). */
interface DrawnArea {
  areaKey: string;
  locationId: number;
  scene?: GraphicPlacementScene;
  bed: { widthM: number; lengthM: number };
  excluded?: readonly LayoutRect[];
}

/** One row or area released on the canvas, in the frame of its growing area. */
export interface DrawnLayout {
  areaKey: string;
  locationId: number;
  scene?: GraphicPlacementScene;
  layout: PlantLayout;
  /** The plan the first layout of this area creates. */
  creation: CropLayoutCreation;
}

/** Why a released layout was not taken over. */
export type DrawRejection = 'overlap' | 'partLimit' | 'unsaved' | 'loadFailed';

export interface DrawnLayoutHandlers {
  onCreated: (plan: PlantingPlan) => void;
  onSaved: (batchId: number | null, message: string, quiet?: boolean, canReapply?: boolean) => void;
  onRejected: (reason: DrawRejection) => void;
}

export interface CropLayoutEdit {
  plan: PlantingPlan & { id: number };
  name: string;
  locationId: number;
  bed: { widthM: number; lengthM: number };
  scene?: GraphicPlacementScene;
  original: CropLayoutValues;
  values: CropLayoutValues;
  placingExisting?: boolean;
  proposed?: boolean;
  creation?: CropLayoutCreation;
  /** Stable idempotency key for creating a drawn plan so retrying after a timeout never duplicates it (#2777). */
  creationRequestId?: string;
  /** A deliberate command, not a selection, moves the focus to the inputs. */
  focusInputs: boolean;
  /**
   * The other independently placed layouts of the same plan (#2299), in drawing order. `values`
   * is the selected one, at `activePart` among all; spacing, margins and diameter are shared.
   */
  siblings?: CropLayoutValues[];
  activePart?: number;
  /** The saved layouts of a plan saved as several, for change detection and Escape. */
  originalParts?: CropLayoutValues[];
  /** Undo and redo of the draft (#1780): one step per drag, resize, field's typed value or added layout. */
  history?: DraftHistory<CropLayoutDraftState>;
  /**
   * A selected saved layout edited in place (#2349): a finished gesture or a confirmed value is
   * saved at once and undone through the checked history, so the draft keeps no Save or steps.
   */
  direct?: boolean;
  /**
   * Row or area drawing (#2670): every drawn layout is saved on release, the first one creating the
   * plan. The edit follows the plan of one growing area through the drawing session; it has no draft
   * steps, Save or Cancel.
   */
  drawing?: { areaKey: string; excluded?: readonly LayoutRect[] };
}

/** An edit that saves its confirmed values at once instead of waiting for Save (#2349, #2670). */
const commitsDirectly = (edit: CropLayoutEdit | null | undefined) => Boolean(edit?.direct || edit?.drawing);

/** Everything one draft step restores: the layouts and which one is selected. */
export interface CropLayoutDraftState {
  values: CropLayoutValues;
  siblings?: CropLayoutValues[];
  activePart?: number;
}

/** The values that differ between the parts of one plan; every other value is shared (#2299). */
const PART_KEYS = ['xM', 'yM', 'widthM', 'lengthM', 'direction', 'angleDeg', 'suggestDirection', 'requestedRows', 'plantLimit'] as const;

function withSharedValues(part: CropLayoutValues, shared: CropLayoutValues): CropLayoutValues {
  const values: CropLayoutValues = { ...shared };
  for (const key of PART_KEYS) delete values[key];
  for (const key of PART_KEYS) if (part[key] !== undefined) Object.assign(values, { [key]: part[key] });
  return values;
}

/** All layouts of the draft in drawing order, each with the shared settings of the selected one. */
export function cropLayoutParts(edit: Pick<CropLayoutEdit, 'values' | 'siblings' | 'activePart'>): CropLayoutValues[] {
  const siblings = (edit.siblings ?? []).map(part => withSharedValues(part, edit.values));
  const index = edit.activePart ?? 0;
  return [...siblings.slice(0, index), edit.values, ...siblings.slice(index)];
}

/** A fixed row count follows the edit (#2662); the layouts of a multi-part plan share one row spacing and keep it. */
const withSettledRows = (edit: CropLayoutEdit, before: CropLayoutValues, values: CropLayoutValues) => (
  isMultiPartCropLayout(edit) ? values : withSpreadRows(before, values));

const draftState = (edit: CropLayoutEdit): CropLayoutDraftState => (
  { values: edit.values, siblings: edit.siblings, activePart: edit.activePart });

/** Select one of the given layouts; the others become its siblings. */
function selectedState(parts: readonly CropLayoutValues[], index: number): CropLayoutDraftState {
  const activePart = Math.max(0, Math.min(parts.length - 1, index));
  const siblings = parts.filter((_, position) => position !== activePart);
  return { values: parts[activePart], siblings: siblings.length ? siblings : undefined, activePart: siblings.length ? activePart : undefined };
}

/** The saved layouts with the same one selected, or the saved values of a single layout. */
function savedSelection(edit: CropLayoutEdit): CropLayoutDraftState {
  return edit.originalParts ? selectedState(edit.originalParts, edit.activePart ?? 0)
    : { values: edit.original, siblings: undefined, activePart: undefined };
}

/** The edit showing a freshly loaded plan, keeping the selected layout; null without a layout. */
function reloadedEdit(current: CropLayoutEdit, plan: PlantingPlan & { id: number }): CropLayoutEdit | null {
  const state = layoutDraftState(plan, current.activePart ?? 0);
  return state && {
    ...current, plan, siblings: undefined, activePart: undefined, originalParts: undefined, ...state,
    original: state.originalParts?.[0] ?? state.values, history: undefined, proposed: false,
  };
}

/**
 * Whether a direct edit already shows `plan` or a newer version of it. An automatic arrangement
 * (#2671) changes with the other plantings without a new plan version, so it must match too.
 */
export function showsPlanVersion(edit: CropLayoutEdit, plan: PlantingPlan, proposed: boolean): boolean {
  const shown = edit.plan.updated_at ?? '';
  const latest = plan.updated_at ?? '';
  if (shown !== latest) return shown > latest;
  return Boolean(edit.proposed) === proposed
    && (!proposed || JSON.stringify(edit.plan.layout) === JSON.stringify(plan.layout));
}

/** Whether the draft has, or was saved with, more than one layout. */
export function isMultiPartCropLayout(edit: CropLayoutEdit): boolean {
  return Boolean(edit.siblings?.length || edit.originalParts);
}

const sameValues = (a: CropLayoutValues, b: CropLayoutValues) => (
  a.xM === b.xM && a.yM === b.yM && a.widthM === b.widthM && a.lengthM === b.lengthM && a.direction === b.direction
  && a.rowsDisabled === b.rowsDisabled && a.requestedRows === b.requestedRows && a.angleDeg === b.angleDeg && a.suggestDirection === b.suggestDirection
  && a.inRowSpacingM === b.inRowSpacingM && a.rowSpacingM === b.rowSpacingM && a.marginM === b.marginM
  && a.marginWidthM === b.marginWidthM && a.marginLengthM === b.marginLengthM
  && a.plantDiameterM === b.plantDiameterM && a.plantLimit === b.plantLimit
);

const sameParts = (a: readonly CropLayoutValues[], b: readonly CropLayoutValues[]) => (
  a.length === b.length && a.every((part, index) => sameValues(part, b[index])));

const sameState = (a: CropLayoutDraftState, b: CropLayoutDraftState) => (
  (a.activePart ?? 0) === (b.activePart ?? 0) && sameParts(cropLayoutParts(a), cropLayoutParts(b)));

/** Values typed in a direct edit (#2349) since `since` stay a draft on the reloaded saved state. */
function withTypedValues(reloaded: CropLayoutEdit, current: CropLayoutEdit, since?: CropLayoutDraftState): CropLayoutEdit {
  return since && commitsDirectly(current) && !sameState(draftState(current), since)
    ? { ...reloaded, values: current.values, siblings: current.siblings, activePart: current.activePart } : reloaded;
}

export function cropLayoutChanged(edit: CropLayoutEdit): boolean {
  if (isMultiPartCropLayout(edit)) return !sameParts(cropLayoutParts(edit), edit.originalParts ?? [edit.original]);
  if (edit.values.rowsDisabled && edit.plan.layout?.kind === 'area') {
    // Switching an area draft back keeps its row inputs for the next opt-in,
    // but does not create an allocation change.
    return (['xM', 'yM', 'widthM', 'lengthM'] as const).some(key => edit.values[key] !== edit.original[key]);
  }
  return !sameValues(edit.values, edit.original);
}

export function cropLayoutDirection(values: CropLayoutValues): RowDirection | null {
  return values.angleDeg === undefined ? values.direction ?? null : schematicDirectionOfAngle(values.angleDeg);
}

function withSuggestedDirection(values: CropLayoutValues): CropLayoutValues {
  const { suggestDirection, lengthM, widthM } = values;
  if (!suggestDirection || !lengthM || !widthM || lengthM < 0 || widthM < 0) return values;
  return { ...values, direction: preferredRowDirection(lengthM, widthM) };
}

/** The complete rectangle of the values, or null while one is missing. */
export function cropLayoutRect(values: CropLayoutValues) {
  const { xM, yM, widthM, lengthM } = values;
  return xM === null || yM === null || widthM === null || lengthM === null ? null
    : { x: xM, y: yM, width: widthM, height: lengthM };
}

export function invalidCropLayoutOptions(values: CropLayoutValues): boolean {
  return values.marginM === null || values.marginWidthM === null || values.marginLengthM === null
    || values.plantDiameterM === null || values.plantLimit === null || values.requestedRows === null;
}

function hasCropLayoutRowOptions(values: CropLayoutValues): boolean {
  return values.plantLimit !== undefined || values.marginWidthM !== undefined || values.marginLengthM !== undefined;
}

function generateDraftRows(values: CropLayoutValues, direction: RowDirection, plantLimit?: number) {
  const spacing = cropLayoutSpacing(values);
  const rect = cropLayoutRect(values);
  if (!spacing || !rect) return null;
  return generateRows({
    widthM: rect.width, lengthM: rect.height, direction,
    inRowSpacingM: spacing.in_row_m, rowSpacingM: spacing.row_m,
    marginM: values.marginM, marginWidthM: values.marginWidthM ?? undefined,
    marginLengthM: values.marginLengthM ?? undefined, plantDiameterM: values.plantDiameterM ?? undefined,
    singleRow: values.angleDeg !== undefined, plantLimit,
  });
}

/** Canvas and checked save use the same rectangle and optional layout settings. */
export function cropLayoutFromEdit(edit: CropLayoutEdit): PlantLayout | null {
  if (!isMultiPartCropLayout(edit)) return partLayout(edit, edit.values);
  const parts = cropLayoutParts(edit).map(values => partLayout(edit, values));
  if (parts.some(part => part === null)) return null;
  const placed = parts as PlantLayout[];
  if (placed.length === 1) return placed[0];
  return {
    kind: 'rows', procedural: true, direction: 'along_length', ...partsBoundingBox(placed),
    ...(edit.values.plantDiameterM != null && { plant_diameter_m: edit.values.plantDiameterM }),
    parts: placed.map(storedPart),
  };
}

/** The plan's other layouts, as neighbours of the selected one (#2299). */
export function cropLayoutSiblings(edit: CropLayoutEdit): PlantLayout[] {
  return (edit.siblings ?? []).flatMap(values => partLayout(edit, withSharedValues(values, edit.values)) ?? []);
}

/** The selected layout alone, as its handles move and snap it. */
export function activeCropLayout(edit: CropLayoutEdit): PlantLayout | null {
  return partLayout(edit, edit.values);
}

function storedPart(layout: PlantLayout): PlantLayoutPart {
  const part = { ...layout };
  delete part.procedural;
  delete part.parts;
  return part;
}

/** One layout of the draft, as the canvas draws it and the server checks it. */
function partLayout(edit: CropLayoutEdit, values: CropLayoutValues): PlantLayout | null {
  const { original, plan } = edit;
  const rect = cropLayoutRect(values);
  if (!plan.layout || !rect) return null;
  const saved = { ...plan.layout };
  delete saved.parts;
  const base: PlantLayout = plan.layout.parts?.length
    ? { ...saved, plant_limit: undefined, ...plan.layout.parts[0], procedural: plan.layout.procedural } : saved;
  if (values.rowsDisabled) return { kind: 'area', x_m: rect.x, y_m: rect.y, width_m: rect.width, length_m: rect.height };
  const changedSpacing = values.inRowSpacingM !== original.inRowSpacingM || values.rowSpacingM !== original.rowSpacingM;
  const addsRows = base.procedural && cropLayoutSpacing(values)
    && (edit.creation || edit.drawing || changedSpacing || hasCropLayoutRowOptions(values));
  const kind = addsRows || values.direction ? 'rows' : base.kind;
  const direction = values.direction ?? preferredRowDirection(rect.height, rect.width);
  const capacity = values.requestedRows ? generateDraftRows(values, direction) : null;
  const plantLimit = values.requestedRows && capacity
    ? values.requestedRows * capacity.plantsPerRow : values.plantLimit;
  return {
    ...base, kind, x_m: rect.x, y_m: rect.y, width_m: rect.width, length_m: rect.height,
    plant_diameter_m: values.plantDiameterM ?? undefined,
    ...(kind === 'rows' && {
      direction,
      angle_deg: values.angleDeg,
      margin_m: values.marginM ?? null,
      margin_width_m: values.marginWidthM ?? undefined,
      margin_length_m: values.marginLengthM ?? undefined,
      plant_limit: plantLimit ?? undefined,
    }),
  };
}

/** The generated rows of a rows layout at the edited size, or null for an area layout. */
export function cropLayoutRows(edit: CropLayoutEdit) {
  return partRows(edit, edit.values);
}

function partRows(edit: CropLayoutEdit, values: CropLayoutValues) {
  const layout = partLayout(edit, values);
  if (layout?.kind !== 'rows' || invalidCropLayoutOptions(values)) return null;
  return generateDraftRows(values, layout.direction ?? 'along_length', layout.plant_limit);
}

export interface CropLayoutPartSummary {
  kind: 'row' | 'area';
  /** Row length, or the area's width and length, in metres. */
  lengthM: number | null;
  widthM: number | null;
  rows: GeneratedRows | null;
}

/** Each layout of the draft for the inspector list, and the plan's totals (#2299). */
export function cropLayoutPartSummaries(edit: CropLayoutEdit): {
  parts: CropLayoutPartSummary[];
  rowCount: number | null;
  plantCount: number | null;
} {
  const parts = cropLayoutParts(edit).map(values => ({
    kind: values.angleDeg !== undefined ? 'row' as const : 'area' as const,
    lengthM: values.lengthM, widthM: values.widthM, rows: partRows(edit, values),
  }));
  const complete = parts.every(part => part.rows);
  return {
    parts,
    rowCount: complete ? parts.reduce((sum, part) => sum + part.rows!.rowCount, 0) : null,
    plantCount: complete ? parts.reduce((sum, part) => sum + part.rows!.plantCount, 0) : null,
  };
}

export function cropLayoutSpacing({ inRowSpacingM, rowSpacingM, angleDeg, widthM }: CropLayoutValues) {
  // Older single rows may have lost their inherited pitch. Keep the saved footprint while repairing it.
  const pitch = rowSpacingM ?? (angleDeg !== undefined && inRowSpacingM && widthM
    ? Math.min(inRowSpacingM, widthM) : null);
  return inRowSpacingM && pitch ? { in_row_m: inRowSpacingM, row_m: pitch } : null;
}

/**
 * Editing a placed crop layout in Graphic (#1582): selecting it shows its
 * values above the canvas and writes nothing; Save sends the moved or resized
 * rectangle, Remove placement keeps the plan with its area and rows.
 */
type SavedCropLayout = (batchId: number | null, message: string, quiet?: boolean, canReapply?: boolean) => void;
export type CropLayoutGestureKind = 'move' | 'resize';
const NEW_CROP_LAYOUT_ID = -1;

/** The draft state of a saved plan, one value set per layout, with `part` selected. */
function layoutDraftState(plan: PlantingPlan, part = 0): (CropLayoutDraftState & { originalParts?: CropLayoutValues[] }) | null {
  const parts = plan.layout?.parts;
  if (!parts?.length) {
    const values = layoutValues(plan);
    return values && { values };
  }
  const layout = { ...plan.layout! };
  delete layout.parts;
  const values = parts.map(item => layoutValues({ ...plan, layout: { ...layout, plant_limit: undefined, ...item } }));
  if (values.some(item => item === null)) return null;
  const originalParts = values as CropLayoutValues[];
  return { ...selectedState(originalParts, part), originalParts };
}

function layoutValues(plan: PlantingPlan): CropLayoutValues | null {
  if (!plan.layout) return null;
  const rect = layoutRect(plan.layout);
  const singleRow = plan.layout.angle_deg !== undefined;
  const inherited = plan.layout_recommended_spacing;
  const original: CropLayoutValues = {
    xM: rect.x, yM: rect.y, widthM: rect.width, lengthM: rect.height,
    marginWidthM: plan.layout.margin_width_m === undefined ? undefined : Number(plan.layout.margin_width_m),
    marginLengthM: plan.layout.margin_length_m === undefined ? undefined : Number(plan.layout.margin_length_m),
    plantDiameterM: plan.layout.plant_diameter_m === undefined ? undefined : Number(plan.layout.plant_diameter_m),
    plantLimit: plan.layout.plant_limit,
    ...(plan.layout.kind === 'rows' && {
      direction: plan.layout.direction ?? 'along_length',
      angleDeg: plan.layout.angle_deg === undefined ? undefined : Number(plan.layout.angle_deg),
      inRowSpacingM: plan.layout_spacing?.in_row_m ?? (singleRow ? Number(plan.in_row_spacing_m ?? inherited?.in_row_m) || null : null),
      rowSpacingM: plan.layout_spacing?.row_m ?? (singleRow ? Number(plan.row_spacing_m ?? inherited?.row_m) || undefined : null),
      marginM: plan.layout.margin_m == null ? undefined : Number(plan.layout.margin_m),
    }),
    ...(plan.layout.kind === 'area' && plan.layout.procedural && {
      inRowSpacingM: plan.layout_recommended_spacing?.in_row_m ?? undefined,
      rowSpacingM: plan.layout_recommended_spacing?.row_m ?? undefined,
    }),
  };
  if (plan.bed && !plan.layout.procedural && original.angleDeg === undefined && original.plantLimit && plan.row_count) {
    const capacity = generateDraftRows(original, original.direction ?? 'along_length');
    if (capacity && original.plantLimit === plan.row_count * capacity.plantsPerRow) original.requestedRows = plan.row_count;
  }
  return original;
}

function drawingEditOf(plan: PlantingPlan & { id: number }, area: DrawnArea, creation?: CropLayoutCreation): CropLayoutEdit | null {
  const state = layoutDraftState(plan);
  if (!state) return null;
  if (creation?.suggestDirection) state.values.suggestDirection = true;
  return {
    plan, name: creation?.name ?? formatCropDisplayName(plan), locationId: area.locationId, bed: area.bed, scene: area.scene,
    original: state.originalParts?.[0] ?? state.values, ...state, focusInputs: false, creation,
    ...(creation && { creationRequestId: crypto.randomUUID() }),
    drawing: { areaKey: area.areaKey, excluded: area.excluded },
  };
}

const isNotFound = (failure: unknown) => isAxiosError(failure) && failure.response?.status === 404;

export function useCropLayoutEdit() {
  const { t } = useTranslation(['fields', 'plantingPlans', 'common']);
  const [edit, setEdit] = useState<CropLayoutEdit | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [errorRetryable, setErrorRetryable] = useState(true);
  const [recovery, setRecovery] = useState<'move' | 'draft' | null>(null);
  const [confirmation, setConfirmation] = useState<CropLayoutConfirmation | null>(null);

  const clearError = () => {
    setError(null);
    setErrorRetryable(true);
  };

  // The retry id matches the first payload only; edited values need a fresh id, or every retry conflicts.
  const renewChangedRequestId = (failure: unknown): boolean => {
    if (extractApiErrorCode(failure) !== 'layout_request_changed') return false;
    setEdit(current => current?.creation ? { ...current, creationRequestId: crypto.randomUUID() } : current);
    return true;
  };

  // A typed value is one step until its input loses the focus; a gesture is one step from start to end.
  const typing = useRef(false);
  const gesture = useRef<{ planId: number; kind: CropLayoutGestureKind; before: CropLayoutValues;
    values: CropLayoutValues; automatic: boolean } | null>(null);
  const pendingWrite = useRef(false);
  const editGeneration = useRef(0);
  const commitRequest = useRef<SavedCropLayout | null>(null);
  const [commitTick, setCommitTick] = useState(0);
  // Drawing (#2670): the plan of each growing area drawn into, the layouts waiting for their turn, and
  // the handlers of the session. Writes are serialized, so a layout released while the plan is still
  // being created joins it and never creates a second one. Plans removed by Undo stay remembered in
  // `undoneDrawings` until the session ends or writes again so Redo reopens their header (#2771).
  const drawnPlans = useRef(new Map<string, { planId: number; area: DrawnArea }>());
  const undoneDrawings = useRef<{ planId: number; area: DrawnArea }[]>([]);
  const drawQueue = useRef<{ item: DrawnLayout; handlers: DrawnLayoutHandlers }[]>([]);
  const drawHandlers = useRef<DrawnLayoutHandlers | null>(null);
  const opening = useRef(false);
  const [queued, setQueued] = useState(0);

  /** `part` selects one layout of a plan saved as several (#2299). */
  const start = (plan: PlantingPlan & { id: number }, bed: { widthM: number; lengthM: number },
    locationId: number, focusInputs = false, placingExisting = false, creation?: CropLayoutCreation,
    scene?: GraphicPlacementScene, proposed = false, part = 0) => {
    if (placingExisting) plan = { ...plan, layout: proposeCropLayout(plan, bed) };
    if (!plan.layout) return;
    if (edit?.plan.id === plan.id) {
      if (isMultiPartCropLayout(edit) && part !== (edit.activePart ?? 0)) selectPart(part);
      if (focusInputs) setEdit(current => current && { ...current, focusInputs });
      return;
    }
    const state = layoutDraftState(plan, part);
    if (!state) return;
    const original = state.originalParts?.[0] ?? state.values;
    if (creation?.suggestDirection) state.values.suggestDirection = true;
    editGeneration.current += 1;
    typing.current = false;
    clearError();
    setRecovery(null);
    setConfirmation(null);
    setEdit({ plan, name: creation?.name ?? formatCropDisplayName(plan), locationId, bed, scene, original, ...state,
      focusInputs, placingExisting, proposed, creation, ...(creation && { creationRequestId: crypto.randomUUID() }) });
  };
  /**
   * Shows a selected layout's handles and values for direct editing (#2349); writes nothing. A
   * `proposed` layout is an automatic arrangement (#2671): its first confirmed change saves it as the plan's layout.
   */
  const startDirect = (plan: PlantingPlan & { id: number }, bed: { widthM: number; lengthM: number },
    locationId: number, scene?: GraphicPlacementScene, focusInputs = false, proposed = false) => {
    const state = plan.layout && layoutDraftState(plan);
    if (!state || pendingWrite.current) return;
    editGeneration.current += 1;
    typing.current = false;
    gesture.current = null;
    commitRequest.current = null;
    clearError();
    setRecovery(null);
    setConfirmation(null);
    setEdit({ plan, name: formatCropDisplayName(plan), locationId, bed, scene, original: state.originalParts?.[0] ?? state.values,
      ...state, focusInputs, direct: true, proposed });
  };
  const startCreation = (creation: CropLayoutCreation, locationId: number) => {
    const { input, layout, spacing, recommendedSpacing, bed } = creation;
    start({ ...input, id: NEW_CROP_LAYOUT_ID, layout, layout_spacing: spacing, layout_recommended_spacing: recommendedSpacing },
      bed, locationId, true, false, creation);
  };
  const openEdit = (next: CropLayoutEdit) => {
    editGeneration.current += 1;
    typing.current = false;
    gesture.current = null;
    commitRequest.current = null;
    clearError();
    setRecovery(null);
    setConfirmation(null);
    setEdit(next);
  };
  const withState = (current: CropLayoutEdit, before: CropLayoutDraftState, next: CropLayoutDraftState): CropLayoutEdit => {
    const updated = { ...current, values: next.values, siblings: next.siblings, activePart: next.activePart };
    return commitsDirectly(current) || sameState(before, next) ? updated
      : { ...updated, history: recordDraftStep(current.history ?? emptyDraftHistory(), before) };
  };
  const withStep = (current: CropLayoutEdit, before: CropLayoutValues, values: CropLayoutValues): CropLayoutEdit => (
    withState(current, { ...draftState(current), values: before }, { ...draftState(current), values }));
  /** Another layout drawn in the same session (#2299) joins the draft with its shared settings, selected. */
  const addPart = (layout: PlantLayout) => {
    typing.current = false;
    setEdit(current => {
      if (!current) return current;
      const drawn = layoutValues({ ...current.plan, layout: { ...layout, procedural: current.plan.layout?.procedural } });
      if (!drawn) return current;
      const parts = [...cropLayoutParts(current), withSharedValues(drawn, current.values)];
      return withState(current, draftState(current), selectedState(parts, parts.length - 1));
    });
  };
  /** Selecting a layout is not a draft step. */
  function selectPart(index: number) {
    typing.current = false;
    setEdit(current => current && { ...current, ...selectedState(cropLayoutParts(current), index) });
  }
  const removePart = (index: number) => {
    typing.current = false;
    setEdit(current => {
      if (!current) return current;
      const parts = cropLayoutParts(current);
      if (parts.length < 2) return current;
      const active = current.activePart ?? 0;
      const remaining = parts.filter((_, position) => position !== index);
      return withState(current, draftState(current), selectedState(remaining, active > index ? active - 1 : active));
    });
  };
  /** A value typed in the toolbar. */
  const change = (values: CropLayoutValues, { asEntered = false } = {}) => {
    const startsStep = !typing.current;
    typing.current = true;
    const suggested = withSuggestedDirection(values);
    setEdit(current => {
      if (!current) return current;
      const settled = asEntered ? suggested : withSettledRows(current, current.values, suggested);
      return startsStep ? withStep(current, current.values, settled) : { ...current, values: settled };
    });
  };
  const changeDirection = (direction: RowDirection | ((previous: RowDirection) => RowDirection)) => {
    typing.current = false;
    setEdit(current => {
      if (!current || cropLayoutFromEdit(current)?.kind !== 'rows') return current;
      const { values, bed } = current;
      const previous = cropLayoutDirection(values);
      const chosen = typeof direction === 'function'
        ? direction(previous ?? preferredRowDirection(bed.lengthM, bed.widthM)) : direction;
      if (values.angleDeg === undefined) {
        return withStep(current, values, withSettledRows(current, values, { ...values, suggestDirection: undefined, direction: chosen }));
      }
      const rect = cropLayoutRect(values);
      if (previous === chosen || !rect) return current;
      const angleDeg = schematicRowAngle(chosen);
      return withStep(current, values, {
        ...values, ...turnSchematicRow(rect, values.angleDeg, angleDeg, bed), angleDeg,
      });
    });
  };
  const endTyping = () => { typing.current = false; };
  const beginGesture = (kind: CropLayoutGestureKind = 'resize') => {
    if (!edit || pendingWrite.current || confirmation || recovery === 'draft') return false;
    typing.current = false;
    gesture.current = { planId: edit.plan.id, kind, before: edit.values, values: edit.values,
      automatic: kind === 'move' && !edit.placingExisting && !edit.creation && !cropLayoutChanged(edit) };
    return true;
  };
  const changeByGesture = (dimensions: CropLayoutDimensions) => {
    const active = gesture.current;
    if (!active) return;
    const change = active.kind === 'move' ? { xM: dimensions.xM, yM: dimensions.yM } : dimensions;
    const resized = withSuggestedDirection({ ...active.values, ...change });
    active.values = edit ? withSettledRows(edit, active.values, resized) : resized;
    setEdit(current => current?.plan.id === active.planId ? { ...current, values: active.values } : current);
  };
  const cancelGesture = () => {
    const active = gesture.current;
    if (!active) return false;
    gesture.current = null;
    setEdit(current => current?.plan.id === active.planId ? { ...current, values: active.before } : current);
    return true;
  };
  const nudge = (dx: number, dy: number) => {
    const active = gesture.current;
    if (!active || !edit) return false;
    const rect = cropLayoutRect(active.values);
    if (!rect) return false;
    const round = (value: number) => Math.round(value * 100) / 100;
    const bounds = rowFootprint(rect, active.values.angleDeg).bounds;
    changeByGesture({
      xM: Math.max(0, Math.min(Math.floor((edit.bed.widthM - bounds.width) * 100 + 1e-8) / 100, round(rect.x + dx))),
      yM: Math.max(0, Math.min(Math.floor((edit.bed.lengthM - bounds.height) * 100 + 1e-8) / 100, round(rect.y + dy))),
      widthM: rect.width, lengthM: rect.height,
    });
    return true;
  };
  const step = (direction: 'undo' | 'redo') => {
    typing.current = false;
    setEdit(current => {
      if (!current) return current;
      const history = current.history ?? emptyDraftHistory<CropLayoutDraftState>();
      const state = draftState(current);
      const result = direction === 'undo' ? undoDraftStep(history, state) : redoDraftStep(history, state);
      return result ? {
        ...current, values: result.value.values, siblings: result.value.siblings, activePart: result.value.activePart,
        history: result.history,
      } : current;
    });
  };
  const close = () => {
    editGeneration.current += 1;
    typing.current = false;
    gesture.current = null;
    commitRequest.current = null;
    setEdit(null);
    clearError();
    setRecovery(null);
    setConfirmation(null);
  };
  /**
   * Escape first drops unsaved values and their history, then closes. A new plan's drawn layouts
   * (#2299) are never discarded by Escape; Cancel discards them.
   */
  const escape = () => {
    if (pendingWrite.current || cancelGesture()) return;
    typing.current = false;
    if (edit?.creation || edit?.drawing) return;
    if (edit && cropLayoutChanged(edit)) setEdit({ ...edit, ...savedSelection(edit), history: undefined });
    else close();
  };
  const partProblem = (current: CropLayoutEdit, values: CropLayoutValues) => {
    if (!values.rowsDisabled && invalidCropLayoutOptions(values)) return t('fields:individualPlants.tools.invalidOptions');
    const rect = cropLayoutRect(values);
    if (!rect || rect.width <= 0 || rect.height <= 0) return null;
    const bounds = rowFootprint(rect, values.angleDeg).bounds;
    if (rect.x < 0 || rect.y < 0 || layoutExceedsBed(bounds, { width: current.bed.widthM, height: current.bed.lengthM })) {
      if (current.plan.layout?.procedural) return t('fields:individualPlants.generation.layoutOutside');
      return t('fields:graphical.cropLayout.outside');
    }
    if ((current.creation?.excluded ?? current.drawing?.excluded)?.some(child => layoutIntersectsRect(rect, child, values.angleDeg))) {
      return t('fields:individualPlants.generation.layoutChildArea');
    }
    if (values.rowsDisabled) return null;
    const spacing = cropLayoutSpacing(values);
    if ((values.direction || hasCropLayoutRowOptions(values)
      || values.inRowSpacingM === null || values.rowSpacingM === null) && !spacing) {
      return values.angleDeg !== undefined ? t('fields:individualPlants.tools.positiveSpacing')
        : t('plantingPlans:placement.needsSpacing');
    }
    const rows = partRows(current, values);
    if (rows?.rowCount && values.requestedRows && values.requestedRows > rows.rowCount) {
      return t('fields:graphical.cropLayout.rowCountDoesNotFit');
    }
    if (!rows || rows.rowCount) return null;
    const layout = partLayout(current, values);
    const clearance = layout && spacing && limitingRowClearance(rect, rowLayoutMargins(
      rect, layout.direction ?? 'along_length', spacing,
      { ...values, plantDiameterM: values.plantDiameterM ?? undefined },
    ));
    if (clearance) {
      const number = (value: number) => formatLocalizedNumber(value, getActiveFormattingLocale(), { maximumFractionDigits: 3 });
      return t(`fields:individualPlants.diagnostics.noFit.${clearance.axis}`, {
        extent: number(clearance.extent), required: number(clearance.required),
      });
    }
    return t(current.plan.layout?.procedural ? 'fields:individualPlants.generation.noFit' : 'plantingPlans:placement.noFit');
  };
  // The selected layout reports first; every other layout of the plan must be valid too (#2299).
  const problemOf = (edit: CropLayoutEdit) => {
    const own = partProblem(edit, edit.values);
    if (own || !edit.siblings?.length) return own;
    const parts = cropLayoutParts(edit);
    for (const [index, values] of parts.entries()) {
      const issue = partProblem(edit, values);
      if (issue) {
        const name = t(values.angleDeg !== undefined ? 'fields:graphical.cropLayout.parts.rowName'
          : 'fields:graphical.cropLayout.parts.areaName', { position: index + 1 });
        return t('fields:graphical.cropLayout.parts.problem', { name, problem: issue });
      }
    }
    const layouts = parts.map(values => partLayout(edit, values));
    if (layouts.every(layout => layout !== null) && layoutPartsOverlap(layouts as PlantLayout[])) {
      return t('fields:graphical.cropLayout.parts.overlap');
    }
    return null;
  };
  const problem = edit ? problemOf(edit) : null;

  const create = async (layout: PlantLayout, onCreated: (plan: PlantingPlan) => void) => {
    if (!edit?.creation || pendingWrite.current) return;
    const { inRowSpacingM, rowSpacingM } = edit.values;
    pendingWrite.current = true;
    setSaving(true);
    clearError();
    try {
      const { data } = await plantingPlanAPI.create({
        ...edit.creation.input, layout,
        ...(edit.creationRequestId && { request_id: edit.creationRequestId }),
        ...(inRowSpacingM && inRowSpacingM !== edit.creation.recommendedSpacing?.in_row_m && { in_row_spacing_m: inRowSpacingM }),
        ...(rowSpacingM && rowSpacingM !== edit.creation.recommendedSpacing?.row_m && { row_spacing_m: rowSpacingM }),
      });
      close();
      onCreated(data);
    } catch (failure) {
      const explained = explainGraphicSaveError(failure, t, {
        fallback: t('fields:graphical.cropLayout.saveError'),
        unconfirmedFallback: t('fields:graphical.cropLayout.saveUnconfirmed'),
        operation: 'plan_save',
      });
      setError(explained.message);
      setErrorRetryable(explained.retryable || renewChangedRequestId(failure));
    } finally {
      pendingWrite.current = false;
      setSaving(false);
    }
  };

  /** `typedSince`: a direct edit's state when the reload started; values typed after it stay a draft. */
  const refreshSaved = async (
    id = edit?.plan.id,
    typedSince?: CropLayoutDraftState,
    direction?: 'undo' | 'redo',
  ) => {
    const generation = editGeneration.current;
    // Redo can restore a plan that Undo deleted from this drawing session (#2771): reopen it so
    // the sidebar header shows the crop name and Done again.
    if (direction === 'redo' && (!edit || edit.drawing) && undoneDrawings.current.length > 0
      && !pendingWrite.current && !opening.current) {
      for (const candidate of [...undoneDrawings.current].reverse()) {
        try {
          const { data } = await plantingPlanAPI.get(candidate.planId);
          if (editGeneration.current !== generation) return false;
          const next = drawingEditOf({ ...data, id: candidate.planId }, candidate.area);
          if (next) {
            undoneDrawings.current = undoneDrawings.current.filter(item => item.planId !== candidate.planId);
            drawnPlans.current.set(candidate.area.areaKey, candidate);
            openEdit(next);
            return true;
          }
        } catch {
          // Still deleted (e.g. an earlier step was redone first).
        }
      }
    }
    if (id === undefined) return false;
    const version = edit?.plan.id === id ? edit.plan.updated_at : undefined;
    try {
      const { data } = await plantingPlanAPI.get(id);
      if (editGeneration.current !== generation || (version && version > (data.updated_at ?? ''))) return false;
      const loaded = Boolean(layoutDraftState(data));
      if (loaded) setEdit(current => current?.plan.id === id
        && (current.plan.updated_at ?? '') <= (data.updated_at ?? '')
        ? withTypedValues(reloadedEdit(current, { ...data, id }) ?? current, current, typedSince) : current);
      return loaded;
    } catch (failure) {
      // Undoing the plan's creation removes it; remember it for Redo and fall back to any other
      // still-saved area of this drawing session before returning to Add plants (#2670, #2771).
      if (isNotFound(failure) && editGeneration.current === generation && edit?.drawing && edit.plan.id === id) {
        const removed = drawnPlans.current.get(edit.drawing.areaKey) ?? {
          planId: id,
          area: {
            areaKey: edit.drawing.areaKey, locationId: edit.locationId,
            scene: edit.scene, bed: edit.bed, excluded: edit.drawing.excluded,
          },
        };
        drawnPlans.current.delete(edit.drawing.areaKey);
        undoneDrawings.current = [
          ...undoneDrawings.current.filter(item => item.planId !== removed.planId),
          removed,
        ];
        for (const candidate of [...drawnPlans.current.values()].reverse()) {
          try {
            const { data } = await plantingPlanAPI.get(candidate.planId);
            if (editGeneration.current !== generation) return false;
            const next = drawingEditOf({ ...data, id: candidate.planId }, candidate.area);
            if (next) {
              openEdit(next);
              return true;
            }
          } catch (inner) {
            if (isNotFound(inner)) drawnPlans.current.delete(candidate.area.areaKey);
          }
        }
        if (editGeneration.current === generation) close();
      }
      /* Otherwise the edit can still show its last confirmed position and save error. */
    }
    return false;
  };

  const reloadConflict = async () => {
    if (pendingWrite.current) return;
    const generation = editGeneration.current;
    pendingWrite.current = true;
    setSaving(true);
    try {
      const loaded = await refreshSaved();
      if (editGeneration.current !== generation) return;
      if (loaded) {
        setError(null);
        setRecovery(null);
      } else setError(t('fields:graphicConflict.reloadFailed'));
    } finally {
      pendingWrite.current = false;
      setSaving(false);
    }
  };

  const write = async (currentEdit: CropLayoutEdit, layout: PlantLayout,
    confirm: boolean, onSaved: SavedCropLayout, automatic = false) => {
    if (!currentEdit.plan.updated_at || pendingWrite.current || recovery === 'draft') return;
    const { id, updated_at } = currentEdit.plan;
    const generation = editGeneration.current;
    // An automatic move and a direct edit (#2349) stay selected and recover the saved values on failure.
    const inPlace = automatic || commitsDirectly(currentEdit);
    const spacing: CropLayoutSpacingInput = {};
    const { inRowSpacingM } = currentEdit.values;
    const rowSpacingM = cropLayoutSpacing(currentEdit.values)?.row_m;
    const recommended = currentEdit.plan.layout_recommended_spacing;
    if (layout.kind === 'rows' && inRowSpacingM && inRowSpacingM !== currentEdit.original.inRowSpacingM) {
      spacing.in_row_spacing_m = inRowSpacingM === recommended?.in_row_m ? null : inRowSpacingM;
    }
    if (layout.kind === 'rows' && rowSpacingM && rowSpacingM !== currentEdit.original.rowSpacingM) {
      spacing.row_spacing_m = rowSpacingM === recommended?.row_m ? null : rowSpacingM;
    }
    pendingWrite.current = true;
    setSaving(true);
    clearError();
    setRecovery(null);
    try {
      const preview = confirm && confirmation
        ? confirmation : (await plantingPlanAPI.previewCropLayoutPlacement(id, layout, updated_at, spacing, currentEdit.scene)).data;
      if (editGeneration.current !== generation) return;
      // The inspector already showed the changed values (#2348); only recorded work needs a decision.
      if (preview.recorded_work && !confirm) {
        setConfirmation(preview);
        return;
      }
      const result = await plantingPlanAPI.saveCropLayoutPlacement(
        id, layout, preview.expected_updated_at ?? updated_at, preview.after, spacing, preview.confirmation_token, currentEdit.scene,
      );
      if (editGeneration.current === generation) {
        setConfirmation(null);
        if (currentEdit.drawing) undoneDrawings.current = [];
        if (inPlace) {
          setEdit(current => {
            if (current?.plan.id !== id) return current;
            const reloaded = { ...(reloadedEdit(current, { ...result.data, id }) ?? current), proposed: false };
            return withTypedValues(reloaded, current, draftState(currentEdit));
          });
        } else close();
      }
      const quiet = inPlace || Boolean(layout.procedural || currentEdit.plan.parcel || currentEdit.plan.site);
      onSaved(result.data.undo_batch_id, t('fields:graphical.cropLayout.saved', { name: currentEdit.name }), quiet, currentEdit.plan.bed != null);
    } catch (failure) {
      if (editGeneration.current !== generation) return;
      const response = isAxiosError<{
        code: string;
        preview?: CropLayoutPlacementPreview;
        record?: CropLayoutRecordedConflict;
      }>(failure) ? failure.response?.data : undefined;
      if (response?.code === 'layout_work_changed' && response.preview && !automatic) {
        setConfirmation({ ...response.preview, refreshed: true });
        return;
      }
      const conflict = readGraphicConflict(failure);
      if (response?.code === 'layout_allocation_conflict' && response.record) {
        setError(cropLayoutCorrectionMessage(response.record, t));
        setErrorRetryable(false);
      } else if (conflict) {
        setError(graphicConflictMessage(t, conflict, inPlace ? 'move' : 'layoutDraft'));
        setErrorRetryable(true);
      } else {
        const explained = explainGraphicSaveError(failure, t, {
          fallback: t('fields:graphical.cropLayout.saveError'),
          unconfirmedFallback: t('fields:graphical.cropLayout.saveUnconfirmed'),
          operation: 'plan_save',
        });
        setError(explained.message);
        setErrorRetryable(explained.retryable);
      }
      setConfirmation(null);
      if (conflict) {
        setRecovery(inPlace ? 'move' : 'draft');
      }
      // A drawn layout stays visible as unsaved, with Retry and Discard (#2670).
      if (inPlace && !currentEdit.drawing) {
        setEdit(current => current?.plan.id === id ? { ...current, ...savedSelection(current) } : current);
        await refreshSaved(id, savedSelection(currentEdit));
      }
    } finally {
      pendingWrite.current = false;
      setSaving(false);
      if (commitRequest.current) setCommitTick(tick => tick + 1);
      setQueued(drawQueue.current.length);
    }
  };
  const save = (onSaved: SavedCropLayout, confirm = false, onCreated?: (plan: PlantingPlan) => void) => {
    const layout = edit && cropLayoutFromEdit(edit);
    if (!edit || !layout || problem) return Promise.resolve();
    return onCreated && edit.creation ? create(layout, onCreated) : write(edit, layout, confirm, onSaved);
  };

  /** Saves the direct edit's confirmed values (#2349) after the change that confirmed them has rendered. */
  const commit = (onSaved: SavedCropLayout) => {
    typing.current = false;
    commitRequest.current = onSaved;
    setCommitTick(tick => tick + 1);
  };
  const endGesture = (onSaved?: SavedCropLayout, cancelled = false) => {
    if (cancelled) { cancelGesture(); return; }
    const active = gesture.current;
    gesture.current = null;
    if (!active || edit?.plan.id !== active.planId || sameValues(active.before, active.values)) return;
    const next = commitsDirectly(edit) ? { ...edit, values: active.values }
      : withStep({ ...edit, values: active.before }, active.before, active.values);
    setEdit(next);
    const layout = edit.plan.layout;
    if (onSaved && active.automatic && layout && active.values.xM !== null && active.values.yM !== null) {
      // Moving one layout of several changes the plan's bounding box, so the whole set is sent (#2299).
      const moved = isMultiPartCropLayout(next) ? cropLayoutFromEdit(next)
        : { ...layout, x_m: active.values.xM, y_m: active.values.yM };
      if (moved) void write(next, moved, false, onSaved, true);
    } else if (onSaved && commitsDirectly(next)) {
      // A finished resize is one checked edit (#2349); an invalid one stays visible with its problem.
      commit(onSaved);
    }
  };
  const runCommit = useEventCallback(() => {
    // A value confirmed while another one is saved waits for that write, then is saved on the newer state.
    if (pendingWrite.current) return;
    const onSaved = commitRequest.current;
    commitRequest.current = null;
    // Values waiting for their recorded-work decision are not sent again when the focus moves to it.
    if (!onSaved || confirmation || !edit || !commitsDirectly(edit) || problemOf(edit)) return;
    // A drawn plan that was not created yet is created again (#2670).
    if (edit.creation) {
      void postDrawn(edit);
      return;
    }
    if (!cropLayoutChanged(edit)) return;
    const layout = cropLayoutFromEdit(edit);
    if (layout) void write(edit, layout, false, onSaved);
  });
  useEffect(() => {
    if (commitTick) runCommit();
  }, [commitTick, runCommit]);
  /** A declined decision keeps a draft open, but restores a direct edit's saved values (#2349). */
  const dismissConfirmation = () => {
    setConfirmation(null);
    if (commitsDirectly(edit)) setEdit(current => current && { ...current, ...savedSelection(current) });
  };

  /** Creates the plan of a drawn area with every layout drawn so far; also retries a failed creation. */
  const postDrawn = async (current: CropLayoutEdit) => {
    const { creation, drawing } = current;
    const layout = cropLayoutFromEdit(current);
    if (!creation || !drawing || !layout || pendingWrite.current) return;
    const { inRowSpacingM, rowSpacingM } = current.values;
    const generation = editGeneration.current;
    const since = draftState(current);
    pendingWrite.current = true;
    setSaving(true);
    clearError();
    try {
      const { data } = await plantingPlanAPI.create({
        ...creation.input, layout,
        ...(current.creationRequestId && { request_id: current.creationRequestId }),
        ...(inRowSpacingM && inRowSpacingM !== creation.recommendedSpacing?.in_row_m && { in_row_spacing_m: inRowSpacingM }),
        ...(rowSpacingM && rowSpacingM !== creation.recommendedSpacing?.row_m && { row_spacing_m: rowSpacingM }),
      });
      if (data.id === undefined) throw new Error('The created plan has no id.');
      drawnPlans.current.set(drawing.areaKey, {
        planId: data.id,
        area: {
          areaKey: drawing.areaKey, locationId: current.locationId,
          scene: current.scene, bed: current.bed, excluded: drawing.excluded,
        },
      });
      undoneDrawings.current = [];
      if (editGeneration.current === generation) {
        setEdit(latest => {
          const reloaded = latest?.creation && latest.drawing?.areaKey === drawing.areaKey
            ? reloadedEdit(latest, { ...data, id: data.id! }) : null;
          return reloaded ? withTypedValues({ ...reloaded, creation: undefined, creationRequestId: undefined }, latest!, since) : latest;
        });
      }
      drawHandlers.current?.onCreated(data);
      // Layouts released while the plan was created are saved as its next step.
      if (drawHandlers.current) commit(drawHandlers.current.onSaved);
    } catch (failure) {
      if (editGeneration.current === generation) {
        const explained = explainGraphicSaveError(failure, t, {
          fallback: t('fields:graphical.cropLayout.saveError'),
          unconfirmedFallback: t('fields:graphical.cropLayout.saveUnconfirmed'),
          operation: 'plan_save',
        });
        setError(explained.message);
        setErrorRetryable(explained.retryable || renewChangedRequestId(failure));
      }
    } finally {
      pendingWrite.current = false;
      setSaving(false);
      if (commitRequest.current) setCommitTick(tick => tick + 1);
      setQueued(drawQueue.current.length);
    }
  };
  const rejectQueued = (reason: DrawRejection) => {
    const entries = drawQueue.current;
    drawQueue.current = [];
    setQueued(0);
    entries.forEach(entry => entry.handlers.onRejected(reason));
  };
  const appendDrawn = (current: CropLayoutEdit, { item, handlers }: { item: DrawnLayout; handlers: DrawnLayoutHandlers }) => {
    const parts = cropLayoutParts(current);
    if (error && (current.creation || cropLayoutChanged(current))) handlers.onRejected('unsaved');
    else if (parts.length >= MAX_LAYOUT_PARTS) handlers.onRejected('partLimit');
    else if (layoutPartsOverlap([...parts.flatMap(values => partLayout(current, values) ?? []), item.layout])) {
      handlers.onRejected('overlap');
    } else {
      addPart(item.layout);
      if (!current.creation) commit(handlers.onSaved);
    }
  };
  const openDrawn = async (entry: { item: DrawnLayout; handlers: DrawnLayoutHandlers }) => {
    const { item } = entry;
    const area: DrawnArea = { areaKey: item.areaKey, locationId: item.locationId, scene: item.scene,
      bed: item.creation.bed, excluded: item.creation.excluded };
    const known = drawnPlans.current.get(item.areaKey)?.planId;
    opening.current = true;
    try {
      if (known !== undefined) {
        // The plan is loaded fresh: rows of another session or an undo may have changed it.
        try {
          const { data } = await plantingPlanAPI.get(known);
          const next = drawingEditOf({ ...data, id: known }, area);
          if (next) {
            drawnPlans.current.set(item.areaKey, { planId: known, area });
            openEdit(next);
            return;
          }
        } catch (failure) {
          if (!isNotFound(failure)) {
            drawQueue.current.shift();
            entry.handlers.onRejected('loadFailed');
            return;
          }
        }
        drawnPlans.current.delete(item.areaKey);
      }
      drawQueue.current.shift();
      const { creation } = item;
      const next = drawingEditOf({ ...creation.input, id: NEW_CROP_LAYOUT_ID, layout: creation.layout,
        layout_spacing: creation.spacing, layout_recommended_spacing: creation.recommendedSpacing }, area, creation);
      if (next) {
        openEdit(next);
        void postDrawn(next);
      }
    } finally {
      opening.current = false;
      setQueued(drawQueue.current.length);
    }
  };
  const processDrawQueue = useEventCallback(() => {
    const entry = drawQueue.current[0];
    if (!entry || opening.current) return;
    if (edit?.drawing?.areaKey === entry.item.areaKey) {
      drawQueue.current.shift();
      setQueued(drawQueue.current.length);
      appendDrawn(edit, entry);
      return;
    }
    // Another area waits until the open one is saved (#2670); an unsaved layout is never left behind.
    if (pendingWrite.current || commitRequest.current || confirmation) return;
    if (edit?.drawing && (edit.creation || cropLayoutChanged(edit))) {
      rejectQueued('unsaved');
      return;
    }
    void openDrawn(entry);
  });
  useEffect(() => { processDrawQueue(); });
  /** A row or area released on the canvas: saved at once, creating the area's plan or joining it. */
  const draw = (item: DrawnLayout, handlers: DrawnLayoutHandlers) => {
    drawHandlers.current = handlers;
    drawQueue.current.push({ item, handlers });
    setQueued(drawQueue.current.length);
  };
  /** Continues drawing into a saved plan (#2670). */
  const resumeDrawing = (plan: PlantingPlan & { id: number }, area: DrawnArea, handlers: DrawnLayoutHandlers) => {
    const next = drawingEditOf(plan, area);
    if (!next || pendingWrite.current || opening.current) return false;
    drawHandlers.current = handlers;
    drawnPlans.current.set(area.areaKey, { planId: plan.id, area });
    undoneDrawings.current = [];
    openEdit(next);
    return true;
  };
  const retryDrawn = async () => {
    const handlers = drawHandlers.current;
    if (!edit?.drawing || pendingWrite.current || !handlers) return;
    clearError();
    if (recovery && !edit.creation) {
      setRecovery(null);
      await refreshSaved(edit.plan.id, savedSelection(edit));
    }
    commit(handlers.onSaved);
  };
  const discardDrawn = () => {
    if (!edit?.drawing || pendingWrite.current) return;
    if (edit.creation) {
      close();
      return;
    }
    clearError();
    setRecovery(null);
    setEdit(current => current && { ...current, ...savedSelection(current), history: undefined });
    void refreshSaved(edit.plan.id);
  };
  /** Whether a drawn layout is not saved yet: being written, waiting, or failed. */
  const drawnUnsaved = Boolean(edit?.drawing && (edit.creation || cropLayoutChanged(edit))) || queued > 0 || saving;
  /** Ends the drawing session; its saved layouts stay. Refused while a layout is not saved. */
  const endDrawing = () => {
    if (drawnUnsaved || pendingWrite.current || commitRequest.current) return false;
    drawnPlans.current.clear();
    undoneDrawings.current = [];
    drawHandlers.current = null;
    if (edit?.drawing) close();
    return true;
  };

  return {
    edit, saving, error, errorRetryable, recovery, reloadConflict, problem, start, startDirect, commit, startCreation, change, changeDirection, endTyping, beginGesture, changeByGesture, endGesture, cancelGesture, nudge, close, escape, refreshSaved,
    addPart, selectPart, removePart,
    draw, resumeDrawing, retryDrawn, discardDrawn, endDrawing, drawnUnsaved,
    confirmation, dismissConfirmation,
    /** A write or a requested commit is under way: the selection waits before it replaces the edit. */
    isPending: () => pendingWrite.current || commitRequest.current !== null || drawQueue.current.length > 0 || opening.current,
    save, undo: () => step('undo'), redo: () => step('redo'),
    canUndo: Boolean(edit?.history?.past.length), canRedo: Boolean(edit?.history?.future.length),
  };
}
