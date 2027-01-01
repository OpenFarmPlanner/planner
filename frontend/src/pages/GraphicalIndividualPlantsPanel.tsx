import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import {
  Alert, Box, Button, Checkbox, Divider, FormControlLabel, IconButton, InputAdornment, MenuItem, Stack, TextField,
  ToggleButton, ToggleButtonGroup, Typography,
} from '@mui/material';
import AdsClickIcon from '@mui/icons-material/AdsClick';
import GridOnIcon from '@mui/icons-material/GridOn';
import LinearScaleIcon from '@mui/icons-material/LinearScale';
import RestartAltIcon from '@mui/icons-material/RestartAlt';
import CloseIcon from '@mui/icons-material/Close';
import DeleteOutlineIcon from '@mui/icons-material/DeleteOutlineOutlined';
import UndoIcon from '@mui/icons-material/Undo';
import { getGraphicalPortalContainer } from './useGraphicalStageSize';
import { GraphicalPlantingEditor } from './GraphicalPlantingEditor';
import { GraphicalPlantingSpacingNotice } from './GraphicalPlantingSpacingNotice';
import { GraphicalMetricField } from './GraphicalMetricField';
import { GraphicalRowDirectionField } from './GraphicalRowDirectionField';
import type { Rect } from './graphicalLayoutUtils';
import type { PlantingTool } from './individualPlantTools';
import { GraphicalPlacementSpacing, GraphicalPlacementOptions } from './GraphicalPlacementOptions';
import { DraftHistoryButtons } from './GraphicalContextToolbar';
import { Link } from 'react-router';
import type { Bed, Field, Location, PlantingPlan, PlanCultivationType, Season, StemCoordinates } from '../api/types';
import { AppTooltip } from '../components/AppTooltip';
import { Disclosure } from '../components/Disclosure';
import { LocalizedDecimalField } from '../components/inputs/LocalizedDecimalField';
import { MeasurementField } from '../components/inputs/MeasurementField';
import LoadRetryButton from '../components/LoadRetryButton';
import { SiteSuitabilityHints } from '../components/planting-plans/rotation/SiteSuitabilityHints';
import { formatCropDisplayName } from '../crops/cropDisplay';
import { useMeasurements } from '../hooks/useMeasurements';
import { useMetreDisplay } from '../hooks/useMetreDisplay';
import { useMetreGrid } from '../hooks/useMetreGrid';
import { useTranslation } from '../i18n';
import { useSubmitFieldErrors } from '../hooks/useSubmitFieldErrors';
import { findFirstInvalidControl, focusFirstInvalidField } from '../utils/formValidation';
import { plantingPlanDetailPath } from '../planting-plans/plantingPlanDetailRoutes';
import type { GraphicPlacementContext, GraphicPlacementResolution } from './graphicalPlantPlacement';
import type { Position } from './graphicalLayoutUtils';
import { formatLocalizedNumber, resolveLocaleFromLanguage } from '../utils/numberLocalization';
import { formatCalendarDate } from '../utils/dateFormat';
import { canRemoveIndividualStem, matchesPlacementParent, parcelMeters, planPlacementParent, type PlacementDimensions, type PlacementParent } from './individualPlantGeometry';
import { getAllowedCultivationTypesForCrop, individualCropDefaults } from './plantingPlansUtils';
import {
  individualCanopyDefault, individualCropSpacings, individualPlacementPeriod,
  individualPositionLimit, plantingPeriodsMayOverlap,
} from './individualPlantGeneration';
import { isDirectSowingPlan } from './planSowingDate';
import { individualSpacingDiagnostics, individualSpacingRecommendation, positiveMetres } from './plantingSpacingDiagnostics';
import { explainIndividualPlantError, isUnsavedStem, newGraphicPlacementInput, readyForPlacement, validIndividualCanopy, type IndividualPlantsController, type PlantingToolSettings } from './useIndividualPlants';
import { graphicConflictMessage } from '../utils/graphicConflicts';
import { placementParentKey, useGraphicAppendPreview } from './useGraphicAppendPreview';
import type { usePlacementCrops } from './usePlacementCrops';
import { smallestCanopyText } from './graphicalMeasurementTexts';
import { toolNoticeMessage } from './toolNoticeMessage';

const cultivationLabels = {
  direct_sowing: 'directSowing', pre_cultivation: 'preCultivation', purchased_transplant: 'purchasedTransplant',
} as const;

function placementPlanLabel(plan: PlantingPlan) {
  const date = plan.planting_date || plan.operational_start_date;
  return [plan.crop_display_name || plan.crop_name, plan.crop_variety,
    date && formatCalendarDate(date)].filter(Boolean).join(' · ');
}

function CoordinateHelp({ field }: { field: PlacementDimensions }) {
  const { t } = useTranslation('fields');
  const extents = useMetreDisplay('extent');
  const dimensions = parcelMeters(field);
  if (!dimensions) return null;
  const number = (value: number) => extents.number(value, { maximumFractionDigits: 2 });
  return <Disclosure label={t('individualPlants.coordinateHelp')}>
    <Typography variant="caption" color="text.secondary">
      {t('individualPlants.coordinateRanges', { width: number(dimensions.width), length: number(dimensions.height), unit: extents.unit })}
    </Typography>
  </Disclosure>;
}

function AddPlantCoordinates({ field, onAdd }: { field: PlacementDimensions; onAdd: (point: StemCoordinates) => void }) {
  const { t } = useTranslation('fields');
  const extents = useMetreDisplay('extent');
  const grid = useMetreGrid();
  const [x, setX] = useState<number | null>(null);
  const [y, setY] = useState<number | null>(null);
  const dimensions = parcelMeters(field);
  // The far edge as it is shown stands for the edge itself.
  const atEdge = (value: number, max: number) => {
    const point = grid.trimPoint(value);
    return grid.decimals > 2 && extents.toDisplay(point) === extents.toDisplay(max) ? max : point;
  };
  const axisError = (value: number | null, max = 0) => value !== null && value >= 0 && atEdge(value, max) <= max ? ''
    : t('individualPlants.coordinateError', {
      max: extents.number(max, { maximumFractionDigits: 2 }), unit: extents.unit,
    });
  const fields = useSubmitFieldErrors({ x: axisError(x, dimensions?.width), y: axisError(y, dimensions?.height) });
  const axisProps = (axis: 'x' | 'y') => ({
    inputRef: fields.inputRefFor(axis),
    error: Boolean(fields.messageFor(axis)),
    helperText: fields.messageFor(axis) || undefined,
  });
  return <Stack spacing={1}>
    <Stack direction="row" spacing={1}>
      <MeasurementField kind="length" {...axisProps('x')} fullWidth size="small" label={t('individualPlants.x', { unit: extents.unit })} value={x}
        onValueChange={setX} onInvalidValue={() => setX(null)} />
      <MeasurementField kind="length" {...axisProps('y')} fullWidth size="small" label={t('individualPlants.y', { unit: extents.unit })} value={y}
        onValueChange={setY} onInvalidValue={() => setY(null)} />
    </Stack>
    <Button variant="outlined" onClick={() => {
      if (!fields.validate() || x === null || y === null) return;
      fields.reset();
      onAdd({ x_m: atEdge(x, dimensions?.width ?? 0), y_m: atEdge(y, dimensions?.height ?? 0) });
    }}>{t('individualPlants.addCoordinates')}</Button>
  </Stack>;
}

/** Exact metrics for a previously filled area use the existing checked refill. */
function AreaDimensionsEditor({ rect, bounds, disabled, onCommit, onValidityChange }: {
  rect: Rect;
  bounds: NonNullable<ReturnType<typeof parcelMeters>>;
  disabled: boolean;
  onCommit: (rect: Rect) => void;
  onValidityChange: (field: keyof Rect, valid: boolean) => void;
}) {
  const { t } = useTranslation('fields');
  const { unit } = useMetreDisplay('extent');
  const axis = (key: keyof Rect, label: string, min: number, max: number) =>
    <GraphicalMetricField label={label} value={rect[key]} disabled={disabled} min={min} max={max}
      onCommit={value => onCommit({ ...rect, [key]: value })} onValidityChange={valid => onValidityChange(key, valid)} />;
  return (
    <Stack spacing={1}>
      <Stack direction="row" spacing={1}>
        {axis('x', t('individualPlants.x', { unit }), 0, bounds.width - rect.width)}
        {axis('y', t('individualPlants.y', { unit }), 0, bounds.height - rect.height)}
      </Stack>
      <Stack direction="row" spacing={1}>
        {axis('width', t('individualPlants.tools.areaWidth', { unit }), 0.01, bounds.width - rect.x)}
        {axis('height', t('individualPlants.tools.areaLength', { unit }), 0.01, bounds.height - rect.y)}
      </Stack>
    </Stack>
  );
}

const sectionTitleSx = { fontWeight: 600 } as const;

/** Metres with centimetre precision, e.g. 0,30. */
const CENTIMETRE_PRECISION = { minimumFractionDigits: 2, maximumFractionDigits: 2 } as const;

export function GraphicalIndividualPlantsPanel({
  sheetRef, lesson, location, fields, beds, season, controller, cropOptions, placementContext, preview, committedHistory, historyPending,
  onKeyboardPlacement, onRefreshGeometry, onFocusParent, onPlacementSaved, onClose, tools, drawingStatus, headerTarget,
  onDone, onCheckedWrite, onRemoveSaved,
}: {
  /** The direct planting tools of a new placement (#2117). */
  tools?: {
    previewCount?: number;
    plantSpacing: number | null;
    rowSpacing: number | null;
    /** Effective edge margins: entered, else the automatic clearance (#2140). */
    marginWidth: number | null;
    marginLength: number | null;
    onFill?: () => void;
    /** The area the row or area being drawn joins (#2351), named as the target until it is drawn. */
    drawingTarget?: PlacementParent | null;
    area: { rect: Rect; count: number } | null;
    onAreaRect: (rect: Rect) => void;
  };
  sheetRef: (node: HTMLElement | null) => void;
  lesson: { show: boolean; close: () => void };
  location: Location;
  fields: Field[];
  beds: Bed[];
  season: Season;
  controller: IndividualPlantsController;
  committedHistory?: { canUndo: boolean; canRedo: boolean; onUndo: () => void; onRedo: () => void };
  historyPending: boolean;

  cropOptions: ReturnType<typeof usePlacementCrops>;
  placementContext: GraphicPlacementContext | null;
  preview: GraphicPlacementResolution | null;
  onKeyboardPlacement: (direction: Position | null, bypass?: boolean) => void;
  onRefreshGeometry: () => void;
  onFocusParent: (parent: PlacementParent) => void;
  onPlacementSaved: (batchId: number) => void;
  onClose: () => void;
  /** The quiet save status shown beside the summary line while rows or areas are drawn (#2670, #2715). */
  drawingStatus?: ReactNode;
  /** The docked sidebar's header slot (#2715); undefined where the sheet keeps the title and action. */
  headerTarget?: HTMLElement | null;
  /** Done ends a direct session (#2716); its plants are saved already. */
  onDone: () => void;
  /** A checked write of the direct session that returned its Undo receipt, e.g. a moved plant. */
  onCheckedWrite: (batchId: number | null) => void;
  /** Removes a saved plant of the direct session through the confirmed removal of saved plants. */
  onRemoveSaved: (stemId: string) => void;
}) {
  const { t, i18n } = useTranslation(['fields', 'plantingPlans', 'common']);
  const tr = (key: string) => t(`fields:individualPlants.${key}`);
  const locale = resolveLocaleFromLanguage(i18n.resolvedLanguage ?? i18n.language);
  const number = (value: number, maxPlaces: number) => formatLocalizedNumber(value, locale, { maximumFractionDigits: maxPlaces });
  const measurements = useMeasurements();
  const extents = useMetreDisplay('extent');
  const spacings = useMetreDisplay('spacing');
  const grid = useMetreGrid();
  const meters = (value: number) => extents.number(value, { maximumFractionDigits: 2 });
  const titleId = useId();
  const panel = useRef<HTMLElement | null>(null);
  const attachPanel = useCallback((node: HTMLElement | null) => {
    panel.current = node;
    sheetRef(node);
  }, [sheetRef]);
  useEffect(() => {
    panel.current?.focus({ preventScroll: true });

  }, []);
  const { editor, plans, update, updateDraft, startDraft, changeStem, addStem } = controller;
  const { draft, placing, selectedKey } = editor;
  const conflict = draft?.conflict;
  // A direct session (#2716) saves every placement as it is placed: no Save, and plants may be placed meanwhile.
  const direct = Boolean(draft?.direct);
  const directSaved = direct && Object.keys(draft?.areaPlans ?? {}).length > 0;
  const saving = editor.saving || historyPending;
  const history = committedHistory ?? { canUndo: controller.canUndoStems, canRedo: controller.canRedoStems,
    onUndo: controller.undoStems, onRedo: controller.redoStems };
  const parent = editor.parent;
  const containerFor = (reference: PlacementParent | null) => {
    if (reference?.kind === 'location') return reference.id === location.id ? location : undefined;
    return reference?.kind === 'bed' ? beds.find(bed => bed.id === reference.id) : fields.find(field => field.id === reference?.id);
  };
  const [plantListExpanded, setPlantListExpanded] = useState(false);
  const selectedPropertiesRef = useRef<HTMLFieldSetElement>(null);
  useEffect(() => {
    const properties = selectedPropertiesRef.current;
    const scroller = properties?.closest<HTMLElement>('[data-testid="graphic-planting-properties"]');
    if (!properties || !scroller) return;
    const card = properties.getBoundingClientRect();
    const viewport = scroller.getBoundingClientRect();
    const distance = card.top < viewport.top ? card.top - viewport.top
      : Math.min(card.top - viewport.top, Math.max(0, card.bottom - viewport.bottom));
    if (distance) scroller.scrollTop += distance;
  }, [selectedKey, plantListExpanded]);
  const container = containerFor(parent);
  const path = parent?.kind === 'bed' && container && 'field' in container
    ? [fields.find(field => field.id === container.field)?.name, container.name].filter(Boolean).join(' · ')
    : container?.name;
  const plan = plans.find(item => item.id === editor.planId);
  const stems = draft?.stems ?? (plan?.individual_positions ?? []).map(stem => ({ ...stem, key: stem.id }));
  const selected = stems.find(stem => stem.key === selectedKey);

  const selectedGraphic = selected && 'graphic' in selected ? selected.graphic : undefined;
  const coordinatesParent = selectedGraphic?.parent ?? parent;
  const coordinatesContainer = containerFor(coordinatesParent);
  const coordinateBounds = coordinatesContainer && parcelMeters(coordinatesContainer);
  const areaBounds = container && parcelMeters(container);
  const metricKey = `${draft?.requestId ?? ''}:${selected?.key ?? ''}:${Boolean(tools?.area)}`;
  const [metricValidity, setMetricValidity] = useState({ key: metricKey, invalid: [] as string[] });
  if (metricValidity.key !== metricKey) setMetricValidity({ key: metricKey, invalid: [] });
  const setMetricValidityFor = (field: string, valid: boolean) => setMetricValidity(current => {
    const invalid = current.key === metricKey ? current.invalid : [];
    if (valid) return invalid.includes(field) ? { key: metricKey, invalid: invalid.filter(item => item !== field) } : current;
    return invalid.includes(field) ? current : { key: metricKey, invalid: [...invalid, field] };
  });
  const invalidMetric = metricValidity.key === metricKey && metricValidity.invalid.length > 0;
  const creating = Boolean(draft && !draft.planId);
  const lastAdded = [...(draft?.stems ?? [])].reverse().find(stem => stem.key.startsWith('new-'));
  const regularTool = placing === 'row' || placing === 'area';
  const pendingPlans = creating && !regularTool
    ? plans.filter(item => (item.pending_plants_count ?? 0) > 0 && planPlacementParent(item)) : [];
  const { crops, failed: cropsFailed, loading: cropsLoading, retry: retryCrops } = cropOptions;
  const crop = crops?.find(item => item.id === draft?.crop);
  const cultivationTypes = getAllowedCultivationTypesForCrop(crop);
  const cropSpacings = individualCropSpacings(crop);
  const { distance: recommended, fromRows } = individualSpacingRecommendation(
    creating ? cropSpacings.plantSpacing : plan?.recommended_within_row_spacing_m,
    creating ? cropSpacings.rowSpacing : plan?.recommended_plant_spacing_m,
  );
  const canopy = draft ? draft.canopy : plan?.estimated_canopy_diameter_m;
  const invalidCanopy = draft?.invalidCanopy;
  const diameter = invalidCanopy ? null : positiveMetres(canopy);
  const spacingDiagnostics = (() => {
    if (!draft || !parent || !areaBounds || !draft.stems.length) return [];
    const toMetric = (source: PlacementParent, point: StemCoordinates) => matchesPlacementParent(source, parent) ? point
      : placementContext?.projectBetweenParents(source, parent, point);
    const label = (index: number) => t('fields:individualPlants.positionIndex', {
      index: formatLocalizedNumber(index + 1, locale, { maximumFractionDigits: 0 }),
    });
    const metricStems = draft.stems.flatMap((stem, index) => {
      const point = toMetric(stem.graphic?.parent ?? draft.parent, stem);
      return point ? [{ ...point, key: stem.key, diameter, label: label(index) }] : [];
    });
    const period = individualPlacementPeriod(draft.date, crop, plan, undefined, draft.cultivation);
    const neighbors = diameter !== null ? plans.flatMap(neighbor => {
      if (neighbor.id === draft.planId) return [];
      const otherParent = planPlacementParent(neighbor);
      const otherPeriod = individualPlacementPeriod(neighbor.planting_date ?? '', undefined, neighbor);
      const otherDiameter = positiveMetres(neighbor.estimated_canopy_diameter_m);
      if (!otherParent || otherDiameter === null || !plantingPeriodsMayOverlap(period, otherPeriod)) return [];
      const cropName = formatCropDisplayName(neighbor);
      return (neighbor.individual_positions ?? []).flatMap((stem, index) => {
        const point = toMetric(otherParent, stem);
        return point ? [{ ...point, key: stem.id, diameter: otherDiameter,
          label: `${cropName} (${label(index)})` }] : [];
      });
    }) : [];
    return individualSpacingDiagnostics(metricStems, neighbors, recommended, selectedKey, fromRows, grid.distanceTolerance);
  })();
  const recommendationText = recommended === null ? null : t(
    fromRows ? 'fields:individualPlants.rowSpacingReference' : 'fields:individualPlants.spacing',
    { distance: spacings.number(recommended, { maximumFractionDigits: 3 }), unit: spacings.unit },
  );
  const setToolSetting = (change: Partial<PlantingToolSettings>) => update(value => ({
    tool: { ...value.tool, ...change }, toolNotice: null,
  }));
  const editCanopy = (value: number | null) => {
    updateDraft({ canopy: value, invalidCanopy: false });
    update({ toolNotice: null });
  };
  // The plant diameter is always editable; a deliberate crop choice prefills it (#2116).
  const canopyDefault = draft?.crop != null ? individualCanopyDefault(draft.crop, crops ?? [], grid) : null;
  const canopyReset = canopyDefault !== null && (invalidCanopy || canopy == null || Number(canopy) !== canopyDefault)
    ? { value: canopyDefault, label: t('fields:individualPlants.resetCanopy', { distance: meters(canopyDefault), unit: extents.unit }) } : null;
  const validCanopy = validIndividualCanopy(canopy, invalidCanopy);
  const canAdd = Boolean(draft && placementContext && readyForPlacement(draft, season)
    && stems.length < individualPositionLimit(draft.count));
  const validCount = draft?.count == null || Number.isInteger(draft.count)
    && draft.count >= stems.length && draft.count > 0 && draft.count <= 2147483647;
  const canRecordPending = draft?.allowCountOnly && validCount && Boolean(draft.count);
  const validDraft = Boolean(draft && validCount && validCanopy && (
    draft.planId ? draft.expectedUpdatedAt : draft.crop && draft.cultivation && (stems.length > 0 || canRecordPending)
      && draft.date >= season.start_date && draft.date <= season.end_date
  ));
  const pending = draft?.count == null ? plan?.pending_plants_count ?? 0 : Math.max(0, draft.count - stems.length);
  const total = draft ? draft.count ?? stems.length : plan?.plants_count ?? stems.length;
  const groups = new Map<string, { parent: PlacementParent; count: number }>();
  for (const stem of draft?.stems ?? []) {
    if (!stem.graphic) continue;
    const { parent } = stem.graphic;
    const key = placementParentKey(parent);
    const group = groups.get(key);
    if (group) group.count += 1;
    else groups.set(key, { parent, count: 1 });
  }

  const scene = placementContext?.scene;
  const locationUnmeasured = !parcelMeters(location);
  const appendInput = validDraft && draft && creating && scene && groups.size && !direct
    ? newGraphicPlacementInput(draft, scene, grid) : null;
  const append = useGraphicAppendPreview(appendInput);
  const canSave = validDraft && !invalidMetric && !saving && append.ready;
  // Save stays enabled for entries to correct (#2711). Loading, a conflict and a missing prerequisite disable it.
  const saveBlocked = saving || !!conflict || editor.error === 'appendChanged' || Boolean(appendInput && !append.groups)
    || (creating ? !crops?.length : !draft?.expectedUpdatedAt);
  // A rejected save marks missing entries and moves to the first invalid one.
  const [rejected, setRejected] = useState({ requestId: draft?.requestId, count: 0 });
  const submitted = rejected.requestId === draft?.requestId && rejected.count > 0;
  useEffect(() => {
    if (rejected.count) focusFirstInvalidField([findFirstInvalidControl(panel.current)]);
  }, [rejected]);
  const missing = (condition: boolean, message: string) => submitted && condition ? message : '';
  const cropError = missing(!draft?.crop, tr('cropRequired'));
  const dateError = missing(!draft?.date || draft.date < season.start_date || draft.date > season.end_date,
    t('fields:individualPlants.dateOutOfSeason', {
      start: formatCalendarDate(season.start_date), end: formatCalendarDate(season.end_date),
    }));
  const directSowing = isDirectSowingPlan({ cultivation_type: draft?.cultivation });
  const cultivationError = missing(Boolean(draft?.crop) && !draft?.cultivation, tr('cultivationRequired'));
  // Only a count-only draft is saved from here without positions; its count field takes the error.
  const plantsError = missing(creating && !stems.length && !canRecordPending, tr('countOrPlantRequired'));

  const selectCrop = (cropId: number) => {
    updateDraft({ invalidCanopy: false, ...individualCropDefaults(cropId, crops ?? []), canopy: individualCanopyDefault(cropId, crops ?? [], grid) });
    // Spacing and margins entered for the previous crop do not carry over.
    update(value => ({ tool: { ...value.tool, plantSpacing: undefined, rowSpacing: undefined,
      marginWidth: undefined, marginLength: undefined }, toolNotice: null }));
  };

  const closeEditor = () => {
    update({ open: false, draft: null, error: null, placing: null });
    onClose();
  };

  const displayedCrop = crop ?? plan;
  const name = displayedCrop && formatCropDisplayName(displayedCrop);
  const title = tr(creating ? 'addTitle' : 'edit');
  const commitCoordinates = (point: StemCoordinates) => {
    if (direct && selected && !selectedGraphic) {
      // A saved plant of a direct session moves with a checked write, like a saved plan's plant (#2716).
      const move = controller.translate(new Map([[selected.key, point]]),
        { dx_m: point.x_m - selected.x_m, dy_m: point.y_m - selected.y_m }, placementContext?.scene);
      void move?.then(onCheckedWrite);
    } else if (selected && !selectedGraphic) {
      changeStem(selected.key, point);
    } else if (coordinatesParent && placementContext) {
      const resolution = placementContext.resolveLocal(coordinatesParent, point);
      if ('error' in resolution) update({ error: resolution.error });
      else if (selected) changeStem(selected.key, { ...resolution.local, graphic: resolution.point });
      else addStem({ ...resolution.local, graphic: resolution.point });
    }
  };
  const selectedProperties = draft && selected && coordinatesContainer && coordinateBounds && (
    <Stack key={selected.key} component="fieldset" ref={selectedPropertiesRef}
      aria-labelledby={plantListExpanded ? `${titleId}-plant-${selected.key}` : undefined} data-testid="selected-plant-properties" spacing={1}
      sx={{ m: 0, px: 1.25, py: 1, minWidth: 0, border: '1px solid', borderColor: 'divider', borderRadius: 1 }}>
      {!plantListExpanded && <Typography component="legend" variant="subtitle2" sx={sectionTitleSx}>
        {t('fields:individualPlants.positionIndex', { index: number(stems.findIndex(stem => stem.key === selected.key) + 1, 0) })}
      </Typography>}
      <Typography variant="caption" color="text.secondary">
        {t('fields:individualPlants.relativeTo', { name: coordinatesContainer.name })}
      </Typography>
      <Stack direction="row" spacing={1}>
        <GraphicalMetricField label={t('fields:individualPlants.x', { unit: extents.unit })} value={selected.x_m} max={coordinateBounds.width} disabled={saving}
          onCommit={x_m => commitCoordinates({ x_m, y_m: selected.y_m })}
          onValidityChange={valid => setMetricValidityFor('plant:x', valid)} />
        <GraphicalMetricField label={t('fields:individualPlants.y', { unit: extents.unit })} value={selected.y_m} max={coordinateBounds.height} disabled={saving}
          onCommit={y_m => commitCoordinates({ x_m: selected.x_m, y_m })}
          onValidityChange={valid => setMetricValidityFor('plant:y', valid)} />
      </Stack>
      <CoordinateHelp field={coordinatesContainer} />
      <Button size="small" sx={{ alignSelf: 'flex-start', minHeight: 44 }} disabled={saving}
        onClick={() => update({ selectedKey: null, ...(canAdd && { placing: 'add' }) })}>
        {tr(canAdd ? 'newPosition' : 'selection.clear')}
      </Button>
    </Stack>
  );
  const canopyInvalidText = t('fields:individualPlants.canopyMinimum', { min: smallestCanopyText(measurements) });
  const canopyField = draft && <MeasurementField kind="length" size="small"
    label={t('fields:individualPlants.canopyDiameter', { unit: extents.unit })} disabled={saving}
    error={!validCanopy} helperText={!validCanopy ? canopyInvalidText : undefined}
    value={canopy == null ? null : Number(canopy)} onValueChange={value => editCanopy(value === null ? null : grid.trimPoint(value))}
    onInvalidValue={() => updateDraft({ invalidCanopy: true })} metricOptions={CENTIMETRE_PRECISION}
    slotProps={canopyReset ? { input: { endAdornment: (
      <InputAdornment position="end">
        <AppTooltip title={canopyReset.label}>
          <IconButton size="small" edge="end" disabled={saving} aria-label={canopyReset.label}
            onClick={() => editCanopy(canopyReset.value)}>
            <RestartAltIcon fontSize="small" />
          </IconButton>
        </AppTooltip>
      </InputAdornment>
    ) } } : undefined} />;
  // Rows and areas are saved on release (#2670) and plants as they are placed (#2716): the session is ended
  // with Done, which is Cancel until the first plant or layout is saved (#2715).
  const drawsOnRelease = creating && regularTool && !stems.length;
  const quiet = drawsOnRelease || direct;
  const closeSession = () => {
    if (!controller.directUnsaved) onDone();
  };
  const directAction = directSaved
    ? <Button variant="outlined" disabled={controller.directUnsaved || saving} onClick={closeSession}
      sx={{ minHeight: 44 }}>{t('fields:graphical.drawing.done')}</Button>
    : <Button disabled={saving} onClick={closeEditor} sx={{ minHeight: 44 }}>{t('common:actions.cancel')}</Button>;
  const finalization = draft && !editor.positionSave && (direct || !controller.purePositionEdit || !validCanopy) && (
    // Nothing is drawn yet in this session: the one action is Cancel, Done follows with the first layout (#2715).
    direct ? directAction
      : drawsOnRelease ? <Button onClick={closeEditor} sx={{ minHeight: 44 }}>{t('common:actions.cancel')}</Button> : <Stack direction="row" sx={{ gap: 0.5, flexWrap: 'wrap' }}>
      <Button disabled={saving} onClick={closeEditor}>{t('common:actions.cancel')}</Button>
      <Button variant="contained" disabled={saveBlocked}
        onClick={() => {
          if (!canSave) {
            setRejected({ requestId: draft.requestId, count: rejected.count + 1 });
            return;
          }
          void controller.save(scene, append.choices).then(batchId => {
            if (batchId != null) onPlacementSaved(batchId);
          });
        }}>
        {t('common:actions.save')}
      </Button>
    </Stack>
  );
  return (
    <GraphicalPlantingEditor label={title} title={creating ? title : name || title} individual stableActions={!quiet} initiallyExpanded={creating}
      summaryTestId={!creating && plan ? 'individual-plants-plan' : undefined}
      target={parent ? t('fields:individualPlants.tools.target', {
        name: (tools?.drawingTarget ? containerFor(tools.drawingTarget) : container)?.name ?? location.name,
      }) : undefined}
      status={quiet && !(editor.error || conflict) ? drawingStatus : undefined}
      headerTarget={quiet ? headerTarget : undefined}
      ref={attachPanel} expandRequest={rejected.count} collapsedFeedback={!validCount ? tr('exactCountRequired') : !validCanopy ? canopyInvalidText
        : append.groups?.some(group => group.candidates.length > 1 && append.selected(group) === undefined)
        ? t('fields:graphical.cropLayout.choosePlan') : editor.question ? tr('directChoice.label') : null}
      count={creating && regularTool && !stems.length
        ? t('plantingPlans:rows.previewPlants', { count: tools?.previewCount ?? 0, formatted: number(tools?.previewCount ?? 0, 0) })
        : t('fields:individualPlants.count', { count: total, formatted: number(total, 0) })}
      actions={finalization || <IconButton aria-label={t('common:actions.close')} onClick={closeEditor}
        disabled={saving} sx={{ width: 44, height: 44 }}><CloseIcon /></IconButton>}
      footer={Boolean((draft && !placementContext && locationUnmeasured) || controller.failed || cropsFailed || append.failed || editor.error || conflict || invalidMetric
        || editor.toolNotice || editor.question || placing && preview && 'error' in preview || spacingDiagnostics.length) && <Stack spacing={0.5}>
        {editor.question && <TextField select required size="small" fullWidth disabled={saving}
          label={tr('directChoice.label')} value="" data-testid="individual-plant-plan-question"
          helperText={tr('directChoice.hint')}
          slotProps={{ select: { MenuProps: { container: getGraphicalPortalContainer } } }}
          onChange={event => controller.answerQuestion(event.target.value === 'new' ? null : Number(event.target.value))}>
          {editor.question.group.candidates.map(item => <MenuItem key={item.plan} value={item.plan}>
            {t('fields:individualPlants.appendPlan', {
              id: number(item.plan, 0), date: draft?.date ? formatCalendarDate(draft.date) : '',
            })} · {number(item.positioned, 0)}/{number(item.total, 0)}
          </MenuItem>)}
          <MenuItem value="new">{tr('appendNew')}</MenuItem>
        </TextField>}
        {controller.failed && <Alert severity="error" action={<LoadRetryButton onClick={controller.refresh} />}>{tr('loadFailed')}</Alert>}
        {cropsFailed && <Alert severity="error" action={<LoadRetryButton onClick={retryCrops} />}>{tr('cropsFailed')}</Alert>}
        {append.failed && <Alert severity="error" action={<LoadRetryButton onClick={() => {
          onRefreshGeometry();
          append.retry();
        }} />}>
          {tr('appendPreviewFailed')}
        </Alert>}
        {(editor.error || conflict) && (() => {
          const explainedError = editor.error ? explainIndividualPlantError(editor.error, editor.errorCause, t) : null;
          return (
            <Alert severity="error" sx={conflict || direct ? {
              display: 'grid', gridTemplateColumns: 'auto minmax(0, 1fr)',
              '& .MuiAlert-message': { overflowWrap: 'anywhere', whiteSpace: 'pre-line', minWidth: 0 },
              '& .MuiAlert-action': {
                gridColumn: 2, justifySelf: 'start', paddingTop: 0, ml: -1, pl: 0, mr: 0,
                '& .MuiButton-root': { px: 1, py: 0.5, minWidth: 0 },
              },
            } : {
              '& .MuiAlert-message': { overflowWrap: 'anywhere', whiteSpace: 'pre-line', minWidth: 0 },
            }} action={direct
              // A plant that could not be saved stays visible as not saved, with Retry (when retryable) and Discard (#2716, #2777).
              ? <Stack direction="row" sx={{ columnGap: 0.5, rowGap: 0, flexWrap: 'wrap' }}>
                {!conflict && explainedError?.retryable && <LoadRetryButton disabled={editor.saving} onClick={() => {
                  if (editor.error === 'geometryChanged') onRefreshGeometry();
                  update({ error: null });
                }} />}
                <Button color="inherit" size="small" disabled={editor.saving}
                  onClick={controller.discardUnsaved}>{t('fields:graphical.drawing.discard')}</Button>
              </Stack>
              : conflict
              ? <Button color="inherit" size="small" disabled={saving} sx={{ minHeight: 44 }} onClick={() => {
                  update({ open: false, draft: null, placing: null, error: null });
                  controller.refresh();
                }}>{t('fields:graphicConflict.discardDraft')}</Button> : editor.error === 'geometryChanged'
              ? <LoadRetryButton onClick={() => { onRefreshGeometry(); update({ error: null }); }} /> : editor.error === 'appendChanged'
              ? <LoadRetryButton onClick={() => { append.retry(); update({ error: null }); }} /> : undefined}>
              {conflict ? graphicConflictMessage(t, conflict, 'plantDraft')
                : explainedError?.message}
            </Alert>
          );
        })()}
        {draft && !placementContext && locationUnmeasured && <Alert severity="info" sx={{ py: 0.25 }}>{tr('locationSizeMissing')}</Alert>}
        {invalidMetric && <Alert severity="error" sx={{ py: 0.25 }}>{tr('invalidMetric')}</Alert>}
        {editor.toolNotice && <Alert severity="warning" sx={{ py: 0.25 }}>{toolNoticeMessage(t, editor.toolNotice, measurements)}</Alert>}
        {placing && preview && 'error' in preview && preview.error !== editor.toolNotice?.problem && <Alert severity="warning" sx={{ py: 0.25 }}>{tr(preview.error)}</Alert>}
        <GraphicalPlantingSpacingNotice comparisons={spacingDiagnostics} />
      </Stack>}>
      <Stack spacing={1.5}>
        {controller.loading && <Typography role="status" variant="body2">{t('common:messages.loading')}</Typography>}
        {draft && !placementContext && !locationUnmeasured && <Alert severity="info">{tr('geometryUnknown')}</Alert>}
        {(!creating || !regularTool) && pending > 0 && <Typography role="status" variant="body2">{t('fields:individualPlants.pendingCount', { count: pending, formatted: number(pending, 0) })}</Typography>}

        {!plantListExpanded && selectedProperties}

        <Stack component="section" aria-labelledby={`${titleId}-plan`} spacing={1}>
          <Typography id={`${titleId}-plan`} component="h3" variant="subtitle2" sx={sectionTitleSx}>{tr('planSection')}</Typography>
          {!creating && plan?.id && (
            <>
              {path && path !== container?.name && <Typography variant="body2" color="text.secondary">{path}</Typography>}
              {(plan.planting_date || plan.operational_start_date) && <Typography variant="body2" color="text.secondary">
                {formatCalendarDate((plan.planting_date || plan.operational_start_date)!)}
              </Typography>}
              <Button component={Link} to={plantingPlanDetailPath(plan.id)} sx={{ alignSelf: 'flex-start' }}>{tr('details')}</Button>
            </>
          )}
          {creating && <>
            {crops?.length === 0 && <Alert severity="info">{tr('noCrops')}</Alert>}
            <TextField select size="small" label={t('plantingPlans:columns.crop')} disabled={saving || !crops?.length}
              error={Boolean(cropError)} helperText={cropError || undefined}
              value={draft?.crop ?? ''} slotProps={{ inputLabel: { shrink: true }, select: { MenuProps: { container: getGraphicalPortalContainer } } }} onChange={event => selectCrop(Number(event.target.value))}>
              {(crops ?? []).map(item => <MenuItem key={item.id} value={item.id}>{formatCropDisplayName(item)}</MenuItem>)}
            </TextField>
            {!regularTool && recommendationText && (
              <Typography variant="body2">{recommendationText}</Typography>
            )}
            <TextField type="date" size="small" label={t(directSowing ? 'plantingPlans:columns.sowingDate' : 'plantingPlans:columns.plantingDate')}
              disabled={saving}
              value={draft?.date ?? ''} onChange={event => updateDraft({ date: event.target.value })}
              error={Boolean(dateError)} helperText={dateError || undefined}
              slotProps={{ inputLabel: { shrink: true }, htmlInput: { min: season.start_date, max: season.end_date } }} />
            <TextField select size="small" slotProps={{ select: { MenuProps: { container: getGraphicalPortalContainer } } }} label={t('plantingPlans:columns.cultivationType')} disabled={saving || !crop}
              error={Boolean(cultivationError)} helperText={cultivationError || undefined}
              value={draft?.cultivation || ''} onChange={event => updateDraft({ cultivation: event.target.value as PlanCultivationType })}>
              {cultivationTypes.map(type => <MenuItem key={type} value={type}>{t(`plantingPlans:cultivationTypesLong.${cultivationLabels[type]}`)}</MenuItem>)}
            </TextField>
          </>}
          {draft && (!regularTool || !creating || draft.count != null || Boolean(plantsError)) && (draft.allowCountOnly || draft.planId && plan?.individual_count != null) && (
            <LocalizedDecimalField size="small" label={tr('exactCount')} value={draft.count}
              error={!validCount || Boolean(plantsError)} onValueChange={count => updateDraft({ count })}
              helperText={(submitted && !validCount ? tr('exactCountRequired') : plantsError) || undefined}
              onInvalidValue={() => updateDraft({ count: -1 })} disabled={saving} />
          )}
          {!regularTool && canopyField}
          {!creating && recommendationText && <Typography variant="body2">{recommendationText}</Typography>}
          {canopy != null && !draft && <Typography variant="body2">{t('fields:individualPlants.canopyDiameter', { unit: extents.unit })}{' '}{meters(Number(canopy))}</Typography>}
          {(plan || draft) && <SiteSuitabilityHints findings={plan?.site_suitability_findings} scope={parent?.kind} />}
        </Stack>

        {creating && stems.length === 0 && pendingPlans.length > 0 && (
          <Disclosure label={t('fields:individualPlants.pendingPlans', { formatted: number(pendingPlans.length, 0) })}>
            <Stack component="ul" spacing={0.5} sx={{ listStyle: 'none', p: 0, m: 0, maxHeight: 220, overflowY: 'auto' }}>
              {pendingPlans.map(item => {
                const itemParent = planPlacementParent(item);
                return <Stack key={item.id} component="li" direction="row" sx={{ alignItems: 'center', gap: 1 }}>
                  <Box sx={{ flex: 1, minWidth: 0 }}>
                    <Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>{placementPlanLabel(item)}</Typography>
                    <Typography variant="caption" color="text.secondary" component="p" sx={{ overflowWrap: 'anywhere' }}>
                      {[containerFor(itemParent)?.name, t('fields:individualPlants.pendingCount', {
                        count: item.pending_plants_count ?? 0, formatted: number(item.pending_plants_count ?? 0, 0) })].filter(Boolean).join(' · ')}
                    </Typography>
                  </Box>
                  <Button size="small" variant="outlined" disabled={saving || !itemParent || Boolean(item.id && controller.movingPlans.has(item.id))}
                    onClick={() => {
                      if (!itemParent) return;
                      startDraft(itemParent, item);
                      update({ placing: 'add' });
                      onFocusParent(itemParent);
                    }}>{tr('placePending')}</Button>
                </Stack>;
              })}
            </Stack>
          </Disclosure>
        )}

        {draft && <>
          <Divider />
          <Stack component="section" aria-labelledby={`${titleId}-placement`} spacing={1.5}>
            <Stack direction="row" useFlexGap spacing={1} sx={{ flexWrap: 'wrap', alignItems: 'baseline' }}>
              <Typography id={`${titleId}-placement`} variant="subtitle2" component="h3" sx={sectionTitleSx}>
                {tr('placementSection')}
              </Typography>
            </Stack>
            {tools && placementContext && <Stack spacing={1.5} data-testid="planting-tools">
              <ToggleButtonGroup exclusive size="small" fullWidth value={placing} aria-label={tr('tools.label')}
                onChange={(_, value: PlantingTool | null) => update({ placing: value, toolNotice: null })}>
                {([['add', AdsClickIcon], ['row', LinearScaleIcon], ['area', GridOnIcon]] as const).map(([tool, Icon]) => (
                  <ToggleButton key={tool} value={tool} disabled={(direct ? historyPending : saving) || (!canAdd && placing !== tool)}
                    sx={{ minHeight: 44, gap: 0.5, textTransform: 'none' }}>
                    <Icon fontSize="small" />{tr(`tools.${tool === 'add' ? 'single' : tool}`)}
                  </ToggleButton>
                ))}
              </ToggleButtonGroup>
              {regularTool && <>
                <GraphicalPlacementSpacing singleRow={placing === 'row'}
                  spacing={{ inRowSpacingM: tools.plantSpacing, rowSpacingM: tools.rowSpacing }} disabled={saving}
                  onSpacingChange={(field, value) => setToolSetting(field === 'inRowSpacingM'
                    ? { plantSpacing: value } : { rowSpacing: value })}
                  onSpacingReset={recommended !== null
                    && (editor.tool.plantSpacing !== undefined || editor.tool.rowSpacing !== undefined)
                    ? () => setToolSetting({ plantSpacing: undefined, rowSpacing: undefined }) : undefined}
                />
                <Typography variant="body2" color="text.secondary">{tr(placing === 'row' ? 'tools.rowHint' : 'tools.areaHint')}</Typography>
                {placing === 'area' && <GraphicalRowDirectionField disabled={saving}
                  direction={controller.editor.tool.along === 'width' ? 'across_width' : 'along_length'}
                  onChange={direction => setToolSetting({ along: direction === 'across_width' ? 'width' : 'length' })} />}
              </>}
              {tools.onFill && placing !== 'row' && <Button variant="outlined"
                disabled={saving || !canAdd || !validCanopy || cropsLoading || cropsFailed} sx={{ alignSelf: 'flex-start' }}
                onClick={() => {
                  if (!tools.plantSpacing || !tools.rowSpacing) update({ placing: 'area', toolNotice: null });
                  else tools.onFill?.();
                }}>{tr('tools.fill')}</Button>}
              {tools.area && <Typography role="status" variant="body2" data-testid="planting-area-summary">
                {t('fields:individualPlants.tools.areaLabel', { width: meters(tools.area.rect.width), length: meters(tools.area.rect.height), unit: extents.unit,
                  count: tools.area.count, formatted: number(tools.area.count, 0) })}
              </Typography>}
              {regularTool && <Disclosure label={tr('tools.options')}>
                <Stack spacing={1.5}>
                  {canopyField}
                  <GraphicalPlacementOptions disabled={saving}
                    limit={editor.tool.limit} onLimitChange={limit => setToolSetting({ limit })}
                    margins={editor.tool} effectiveMargins={tools}
                    onMarginChange={(field, value) => setToolSetting({ [field]: value })}
                    onMarginsReset={() => setToolSetting({ marginWidth: undefined, marginLength: undefined })}
                  />
                </Stack>
              </Disclosure>}
              {tools.area && areaBounds && <AreaDimensionsEditor rect={tools.area.rect} bounds={areaBounds} disabled={saving}
                onCommit={tools.onAreaRect} onValidityChange={(field, valid) => setMetricValidityFor(`area:${field}`, valid)} />}
            </Stack>}
            {/* Placements, moves and removals share one draft history (#1780); before the first
                step only the last placement can be taken back, as before. */}
            {direct ? null : history.canUndo || history.canRedo ? (
              <Stack direction="row" sx={{ alignSelf: 'flex-start' }}>
                <DraftHistoryButtons {...history} disabled={saving} />
              </Stack>
            ) : lastAdded && (
              <Button variant="text" startIcon={<UndoIcon />} disabled={saving} sx={{ alignSelf: 'flex-start' }}
                onClick={() => changeStem(lastAdded.key, null)}>{tr('undoLastPlacement')}</Button>
            )}
            {placing === 'add' && canAdd && lesson.show && <Stack direction="row" sx={{ alignItems: 'center', gap: 1 }}>
              <Typography variant="body2">{tr('placementLesson')}</Typography>
              <IconButton aria-label={t('common:messages.tableEditHintDismiss')} size="small" onClick={lesson.close}
                sx={{ width: 44, height: 44 }}><CloseIcon fontSize="small" /></IconButton>
            </Stack>}
            {placing && preview && 'frame' in preview && <Typography role="status" variant="body2">
              {t('fields:individualPlants.predictedParent', { name: preview.frame.name })}
            </Typography>}
            {placing && !canAdd && validCanopy && !readyForPlacement(draft, season) && (draft.crop == null
              ? <Typography variant="body2" color="text.secondary" data-testid="placement-crop-hint">{tr('chooseCropFirst')}</Typography>
              : <Alert severity="warning">{tr(directSowing ? 'placementNeedsInputsSowing' : 'placementNeedsInputs')}</Alert>)}
            {groups.size > 0 && !direct && <Box component="ul" aria-label={tr('parentSummary')} sx={{ my: 0, pl: 3 }}>
              {(append.groups ?? [...groups.values()]).map(group => {
                const { parent } = group;
                const count = 'added' in group ? group.added : group.count;
                const candidates = 'candidates' in group ? group.candidates : [];
                const selection = 'candidates' in group ? append.selected(group) : undefined;
                const chosen = candidates.find(item => item.plan === selection);
                const planLabel = (planId: number) => t('fields:individualPlants.appendPlan', {
                  id: number(planId, 0), date: draft.date ? formatCalendarDate(draft.date) : '',
                });
                return <Box component="li" key={placementParentKey(parent)} sx={{ mb: 0.5 }}>
                  <Typography variant="body2">{containerFor(parent)?.name} · {number(count, 0)}</Typography>
                  {'candidates' in group && candidates.length === 0 && (
                    <Typography variant="body2" color="text.secondary">{tr('appendNew')}</Typography>
                  )}
                  {'candidates' in group && candidates.length === 1 && <FormControlLabel
                    label={tr('appendExisting')} control={<Checkbox checked={Boolean(chosen)} disabled={saving}
                      onChange={event => append.choose(group, event.target.checked ? candidates[0].plan : null)} />} />}
                  {'candidates' in group && candidates.length > 1 && (
                    <TextField select required slotProps={{ select: { MenuProps: { container: getGraphicalPortalContainer } } }} size="small" fullWidth disabled={saving} label={tr('appendExisting')}
                      error={submitted && selection === undefined}
                      helperText={submitted && selection === undefined ? tr('planChoiceRequired') : undefined}
                      value={selection === null ? 'new' : selection ?? ''}
                      onChange={event => append.choose(group, event.target.value === 'new' ? null : Number(event.target.value))}>
                      <MenuItem value="new">{tr('appendNew')}</MenuItem>
                      {candidates.map(item => <MenuItem key={item.plan} value={item.plan}>
                        {planLabel(item.plan)} · {number(item.positioned, 0)}/{number(item.total, 0)}
                      </MenuItem>)}
                    </TextField>
                  )}
                  {chosen && <Typography variant="body2" color="text.secondary">
                    {planLabel(chosen.plan)} · {number(chosen.total, 0)} + {number(count, 0)} = {number(chosen.total + count, 0)}
                  </Typography>}
                </Box>;
              })}
            </Box>}
            {stems.length > 0 && <Disclosure label={t('fields:individualPlants.plantList', { formatted: number(stems.length, 0) })}
              expanded={plantListExpanded} onExpandedChange={setPlantListExpanded}>
              <Box component="ul" aria-label={tr('position')}
                sx={{ listStyle: 'none', p: 0, m: 0 }}>
                {stems.map((stem, index) => {
                  const label = t('fields:individualPlants.positionIndex', { index: number(index + 1, 0) });
                  const removalDisabled = saving
                    || Boolean(draft?.planId && !canRemoveIndividualStem(stems.length, draft.count));
                  return <Stack key={stem.key} component="li" sx={{
                    ...(stem.key !== selectedKey && { contentVisibility: 'auto', containIntrinsicSize: 'auto 44px' }),
                  }}>
                    <Stack direction="row" sx={{ alignItems: 'center' }}>
                      <Button id={`${titleId}-plant-${stem.key}`} disabled={saving} aria-pressed={stem.key === selectedKey} onClick={() => update({ selectedKey: stem.key === selectedKey ? null : stem.key })}
                        sx={{ flex: 1, justifyContent: 'flex-start', minHeight: 44,
                          bgcolor: stem.key === selectedKey ? 'action.selected' : undefined }}>
                        {label}
                      </Button>
                      {draft && <IconButton disabled={removalDisabled}
                        color="error" aria-label={`${tr('removePosition')} · ${label}`}
                        sx={{ width: 44, height: 44 }} onClick={() => {
                          if (direct && !isUnsavedStem(stem)) onRemoveSaved(stem.key);
                          else changeStem(stem.key, null);
                        }}>
                        <DeleteOutlineIcon fontSize="small" />
                      </IconButton>}
                    </Stack>
                    {plantListExpanded && stem.key === selectedKey && selectedProperties}
                  </Stack>;
                })}
              </Box>
            </Disclosure>}
            {placing && canAdd && <Typography id={`${titleId}-keyboard`} variant="body2">
              {tr(regularTool ? 'tools.keyboardEndpoints' : 'freePlacementHint')}
            </Typography>}
            {placing && canAdd && <Button disabled={regularTool && (!tools?.plantSpacing || placing === 'area' && !tools?.rowSpacing)}
              aria-describedby={`${titleId}-keyboard`} variant="outlined"
              onClick={event => onKeyboardPlacement(null, event.shiftKey)} onKeyDown={event => {
                const directions: Record<string, Position> = {
                  ArrowRight: { x: 1, y: 0 }, ArrowLeft: { x: -1, y: 0 },
                  ArrowUp: { x: 0, y: -1 }, ArrowDown: { x: 0, y: 1 },
                };
                if (!directions[event.key]) return;
                event.preventDefault();
                onKeyboardPlacement(directions[event.key], event.shiftKey);
              }}>{tr('placeAtCursor')}</Button>}
            {!regularTool && !selected && canAdd && coordinatesContainer && coordinateBounds && (
              <Box component="fieldset" disabled={saving} sx={{ m: 0, p: 0, border: 0, minWidth: 0 }}>
                <AddPlantCoordinates key={metricKey} field={coordinatesContainer} onAdd={commitCoordinates} />
                <CoordinateHelp field={coordinatesContainer} />
              </Box>
            )}
          </Stack>
        </>}
      </Stack>
    </GraphicalPlantingEditor>
  );
}
