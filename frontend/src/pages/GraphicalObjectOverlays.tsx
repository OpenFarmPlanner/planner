import { forwardRef, useCallback, useEffect, useId, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Box, Button, IconButton, Stack, Typography } from '@mui/material';
import { DisabledActionTooltip } from '../components/DisabledActionTooltip';
import type { DrawMore } from './cropLayoutDrawMore';
import useEventCallback from '@mui/utils/useEventCallback';
import AddIcon from '@mui/icons-material/Add';
import CloseIcon from '@mui/icons-material/Close';
import EditOutlinedIcon from '@mui/icons-material/EditOutlined';
import GrassOutlinedIcon from '@mui/icons-material/GrassOutlined';
import InfoOutlinedIcon from '@mui/icons-material/InfoOutlined';
import MoreVertIcon from '@mui/icons-material/MoreVert';
import DeleteOutlineIcon from '@mui/icons-material/DeleteOutlineOutlined';
import OpenWithIcon from '@mui/icons-material/OpenWith';
import ReportProblemOutlinedIcon from '@mui/icons-material/ReportProblemOutlined';
import { AppTooltip } from '../components/AppTooltip';
import ZoomInMapOutlinedIcon from '@mui/icons-material/ZoomInMapOutlined';
import { ContextMenuHint } from '../components/data-grid/ContextMenuHint';
import { CustomContextMenu } from '../components/contextMenu/CustomContextMenu';
import { renderGroupedContextMenuActions } from '../components/contextMenu/contextMenuGroups';
import { ContextMenuActionItem } from '../components/contextMenu/ContextMenuActionItem';
import { growingAreaActions, type GrowingAreaActionHandlers, type HierarchyRowAction } from '../components/hierarchy/growingAreaActions';
import { useContextMenuOpenRegistration } from '../components/contextMenu/contextMenuOpenState';
import { useCloseCustomContextMenuOnNativeContextMenu } from '../utils/contextMenu';
import { GraphicalCropPreview, type CropPreviewData } from './GraphicalCropPreview';
import { getParcelPlaceholderState } from './graphicalAreaGeometry';
import { GraphicalParcelPlaceholderNotice } from './GraphicalParcelPlaceholderNotice';
import { SiteSuitabilityHints } from '../components/planting-plans/rotation/SiteSuitabilityHints';
import { BedTaskList } from '../components/tasks/BedTaskList';
import { bedTaskUrgencyLabel, type BedTaskSummary } from '../components/tasks/bedTaskUrgency';
import type { GrowingAreaGeometry, Task } from '../api/types';
import type { HierarchyEntityType } from '../components/hierarchy/details/hierarchyDetailRoutes';
import type { MetricCoverage } from '../components/hierarchy/utils/growingAreaGeometry';
import { useTranslation } from '../i18n';
import { hasPersistedPlanId } from '../planting-plans/planRecordContext';
import { formatDateToAPI } from '../utils/isoDate';
import { formatLocalizedNumber, getActiveFormattingLocale } from '../utils/numberLocalization';
import { formatCalendarDate } from '../utils/dateFormat';
import { isDirectSowingPlan } from './planSowingDate';
import { resolveSeasonDateLocale } from '../seasons/formatSeasonDate';
import { formatCropDisplayName } from '../crops/cropDisplay';
import type { useBedTasks } from '../components/tasks/useBedTasks';
import type { Rect } from './graphicalLayoutUtils';
import { projectViewportRect, type ViewportState } from './graphicalViewport';
import { graphicalObjectKey, graphicalOverlayTarget, isAdditiveClick, type GraphicalObjectInteraction } from './useGraphicalObjectInteraction';
import { bedCropPhaseLabel, plantingLabelText, type CropReference, type PlantingLabel } from './graphicalCultivation';
import { formatCropOccupation } from './graphicalCropTimeLabels';
import { getGraphicalPortalContainer } from './useGraphicalStageSize';
import type { GraphicalIndividualPlant } from './graphicalIndividualPlants';
import type { IndividualPlacementAction } from './useIndividualPlants';
import { individualPositionLimit } from './individualPlantGeneration';
import type { CropLayoutEntry } from './GraphicalCropLayouts';
import { GraphicalParentAreaLink, type GraphicalParentArea } from './GraphicalParentAreaLink';
import { useMeasurements } from '../hooks/useMeasurements';
import { useMetreDisplay } from '../hooks/useMetreDisplay';


export interface GraphicalAreaObject {
  key: string;
  type: HierarchyEntityType;
  id: number;
  name: string;
  parent?: string;
  parentKey?: string;
  metrics: {
    width_m?: number | null;
    length_m?: number | null;
    area_sqm?: number | null;
    geometry?: GrowingAreaGeometry;
  };
  rect: Rect | null;
  coverage?: MetricCoverage;
}

export type GraphicalObject = GraphicalAreaObject | GraphicalIndividualPlant;

const positive = (value: unknown): number | null => {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : null;
};

const numberText = (value: number) => formatLocalizedNumber(value, getActiveFormattingLocale(), { maximumFractionDigits: 2 });

type Fact = string | null | false | undefined;

const joinFacts = (...facts: readonly Fact[]) => facts.filter(Boolean).join(' · ');

/** The compact secondary lines under a selection's name (#2124): what and where it is, then its size. */
function SelectionLines({ lines }: { lines: readonly Fact[] }) {
  return <>{lines.filter(Boolean).map((line, index) => (
    <Typography key={index} variant="body2" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>{line}</Typography>
  ))}</>;
}

/** With `editable`, the inspector's editor shows the area, rows and plants as planting values (#2349). */
function CropLayoutFacts({ crop, bed, phase, editable }: {
  crop: CropLayoutEntry; bed: string; phase: string | null; editable: boolean;
}) {
  const { t, i18n } = useTranslation(['fields', 'plantingPlans', 'common']);
  const locale = resolveSeasonDateLocale(i18n);
  const { plan } = crop;
  const format = (value: number | string, maximumFractionDigits = 3) => (
    formatLocalizedNumber(Number(value), locale, { maximumFractionDigits })
  );
  const measurements = useMeasurements();
  const meters = (value: number) => measurements.number(value, 'length', { maximumFractionDigits: 2 });
  const width = positive(plan.layout?.width_m);
  const length = positive(plan.layout?.length_m);
  const plants = plan.plants_count != null && t('graphical.objects.plantCount', {
    count: Number(plan.plants_count),
    formatted: plan.plant_count_method === 'area'
      ? t('plantingPlans:rows.estimate', { value: format(plan.plants_count, 0) }) : format(plan.plants_count, 0),
  });
  const dimensions = width !== null && length !== null
    && t('graphical.objects.dimensions', { width: meters(width), length: meters(length), unit: measurements.unit('length') });
  const losses = plan.crop_loss_count
    ? t('plantingPlans:cropLosses.incidentCount', { count: plan.crop_loss_count }) : null;
  const dateFact = plan.planting_date && t(
    isDirectSowingPlan(plan) ? 'graphical.objects.sowingDate' : 'graphical.objects.plantingDate',
    { date: formatCalendarDate(plan.planting_date) },
  );
  if (editable) {
    return <SelectionLines lines={[
      joinFacts(crop.proposed ? t('graphical.cropLayout.automatic') : t('graphical.objects.layoutType'), bed, dimensions),
      crop.proposed && t('graphical.cropLayout.automaticHint'),
      joinFacts(phase, dateFact, losses),
    ]} />;
  }
  return <SelectionLines lines={[
    joinFacts(crop.proposed ? t('graphical.cropLayout.automatic') : t('graphical.objects.layoutType'), bed),
    joinFacts(dimensions,
      plan.area_usage_sqm != null && measurements.text(Number(plan.area_usage_sqm), 'area', { maximumFractionDigits: 2 })),
    joinFacts(plan.row_count != null && plan.planned_row_metres != null
      && t('graphical.cropLayout.allocationRows', { count: format(plan.row_count, 0), 
        metres: measurements.number(Number(plan.planned_row_metres), 'length', { maximumFractionDigits: 3 }), unit: measurements.unit('length') }),
    plants),
    joinFacts(phase, dateFact, losses),
  ]} />;
}

function ObjectFacts({ object }: { object: GraphicalAreaObject }) {
  const { t } = useTranslation(['fields', 'hierarchy', 'common']);
  const measurements = useMeasurements();
  const meters = (value: number) => measurements.number(value, 'length', { maximumFractionDigits: 2 });
  const width = positive(object.metrics.width_m);
  const length = positive(object.metrics.length_m);
  const area = positive(object.metrics.area_sqm) ?? (width && length ? width * length : null);
  const areaText = (value: number) => measurements.text(value, 'area', { maximumFractionDigits: 2 });
  const coverage = object.coverage;
  const single = width ?? length;
  const dimensions = width !== null && length !== null
    ? t('graphical.objects.dimensions', { width: meters(width), length: meters(length), unit: measurements.unit('length') })
    : single !== null && `${t(width !== null ? 'hierarchy:columns.width' : 'hierarchy:columns.length', { unit: measurements.unit('length') })}: ${meters(single)}`;
  return (
    <>
      <SelectionLines lines={[
        joinFacts(t(`hierarchy:details.entityType.${object.type}`), object.parent),
        joinFacts(dimensions, area !== null && areaText(area)),
        object.metrics.geometry?.status === 'unknown' && t(width || length || area
          ? 'hierarchy:geometryStatus.currentReference' : 'hierarchy:geometryStatus.unknown'),
      ]} />
      {coverage?.footprintArea != null && coverage.remainingArea !== null && (
        <Box component="dl" sx={{ display: 'grid', gridTemplateColumns: '1fr auto', rowGap: 0.25, columnGap: 1, m: 0 }}>
          <Typography component="dt" variant="caption">{t(object.type === 'location'
            ? 'hierarchy:details.coverage.parcelFootprint' : 'hierarchy:details.coverage.bedFootprint')}</Typography>
          <Typography component="dd" variant="caption" sx={{ m: 0 }}>{areaText(coverage.footprintArea)}</Typography>
          <Typography component="dt" variant="caption">{t(object.type === 'location'
            ? 'hierarchy:details.coverage.outsideParcels' : 'hierarchy:details.coverage.withoutBeds')}</Typography>
          <Typography component="dd" variant="caption" sx={{ m: 0 }}>{areaText(coverage.remainingArea)}</Typography>
        </Box>
      )}
    </>
  );
}

interface OverlayProps {
  interaction: GraphicalObjectInteraction;
  objects: ReadonlyMap<string, GraphicalObject>;
  viewport: ViewportState;
  stageWidth: number;
  stageHeight: number;
  openDetails: (object: GraphicalObject) => void;
  onOpenCrop?: (id: number) => void;
  onStartCropPlan?: (object: GraphicalAreaObject) => void;
  /** Surface handlers for the shared growing-area actions (#1637); absent ones are omitted. */
  areaActionHandlers?: (object: GraphicalAreaObject) => GrowingAreaActionHandlers;
  editPositionAction?: (object: GraphicalAreaObject) => HierarchyRowAction | undefined;
  /** Starts the checked removal of an area in Edit areas. */
  onRemoveArea?: (object: GraphicalAreaObject) => void;
  onSelectEditArea?: (key: string) => void;
  selectedEditAreas?: readonly string[];
  /** Multi-selection of areas of one kind: Shift+click or Shift+Enter, or any click while active. */
  areaMultiSelect?: {
    active: boolean;
    selected: ReadonlySet<string>;
    toggle: (key: string) => void;
    start: (key: string) => void;
  };
  canEditPlant: (plant: GraphicalIndividualPlant) => boolean;
  onEditPlant: (plant: GraphicalIndividualPlant, action: IndividualPlacementAction) => void;
  /** Opens shared CropLossDialog for the selected individual plant's persisted plan. */
  onRecordPlantLoss?: (plant: GraphicalIndividualPlant, trigger?: HTMLElement | null) => void;
  /** Starts the validated removal of the selected plant; absent for read-only access. */
  onRemovePlant?: (plant: GraphicalIndividualPlant) => boolean;
  /** Multi-selection of individual plants: Shift+Enter or, while active, Enter toggles a plant. */
  plantMultiSelect?: {
    active: boolean;
    selected: ReadonlySet<string>;
    toggle: (key: string) => void;
    start: (key: string) => void;
  };
  onFocusObject: (rect: Rect) => void;
  onZoomObject: (rect: Rect) => void;
  editingAreas?: boolean;
  selectedEditPlant?: string | null;
  hidePreview?: boolean;
  bedTasks: ReturnType<typeof useBedTasks>;
  plantTasks: ReturnType<typeof useBedTasks>;
  cropPreview?: CropPreviewData;
  /** The selected bed's planting names; a task names its planting when the bed has several (#2124). */
  plantingLabels?: ReadonlyMap<number, PlantingLabel>;
  cropLayout?: CropLayoutEntry;
  cropLayoutMenu?: { name: string; actions: HierarchyRowAction[] };
  /** The selected saved layout's direct editor (#2349, #2485), immediately below the heading and facts. */
  cropLayoutEditor?: (slots: { afterFields: ReactNode; sticky: boolean }) => ReactNode;
  /** Pin the selected layout's heading and live planting values above scrolling controls on desktop (#2485). */
  stickyCropLayoutInspector?: boolean;
  onEditCropLayout?: () => void;
  /** "Draw another row/area" for the selected saved layout's plan (#2670), with why it is unavailable. */
  cropLayoutDrawMore?: DrawMore;
  onDrawMoreCropLayout?: () => void;
  onOpenCropLayoutPlan?: (id: number) => void;
  /** Opens shared CropLossDialog for the selected crop layout's persisted plan. */
  onRecordCropLayoutLoss?: (trigger?: HTMLElement | null) => void;
  cropReference?: CropReference;
  /** Warnings of genuinely over-allocated beds, announced with the bed target (#2313). */
  bedCapacityWarnings?: ReadonlyMap<number, string>;
  taskLayer?: {
    summaries: ReadonlyMap<number, BedTaskSummary>;
    plantSummaries: ReadonlyMap<number, BedTaskSummary>;
  };
  seasonId?: number;
  canComplete: boolean;
  showLocationLabel: boolean;
  /** The sidebar or bottom-sheet node that shows the selected object's details (#1993). */
  inspectorTarget: HTMLElement | null;
  /** Closes the inspector and the whole selection it shows (#2336); defaults to closing the clicked object. */
  onDismiss?: () => void;
  /** Whether the user may edit physical growing areas (#2631). */
  canEditAreas?: boolean;
  /** Switches to Edit areas, selects the parcel and focuses the first missing dimension input (#2631). */
  onEnterParcelDimensions?: (fieldId: number) => void;
}

const isGraphicalMenu = (target: EventTarget | null) => target instanceof Element
  && Boolean(target.closest('[data-graphical-object-target], .konvajs-content'));

const objectTargetsSx = {
  display: 'contents',
  '& > [data-graphical-object-target]': {
    position: 'absolute', zIndex: 1, left: 'var(--target-x)', top: 'var(--target-y)', borderRadius: 1,
    width: 'var(--target-width)', height: 'var(--target-height)', font: 'inherit', pointerEvents: 'none',
    overflow: 'hidden', whiteSpace: 'nowrap', color: 'transparent', bgcolor: 'transparent', border: 0,
    '&[data-graphical-location-label]': {
      width: 'auto', height: 'auto', minHeight: 36, pointerEvents: 'auto', cursor: 'pointer', border: '1px solid',
      borderColor: 'divider', bgcolor: 'background.paper', color: 'text.primary', px: 1,
      maxWidth: 'calc(100% - 118px)', whiteSpace: 'normal', overflowWrap: 'anywhere',
      '&[aria-pressed="true"]': { borderColor: 'success.dark', bgcolor: 'success.50' },
    },
    '&:focus-visible': {
      outline: '2px solid', outlineColor: 'primary.main', outlineOffset: 2,
      left: 'min(var(--target-x), max(8px, calc(100% - 268px)))',
      top: 'min(var(--target-y), max(36px, calc(100% - 168px)))',
      width: 'auto', height: 'auto', minHeight: 28, maxWidth: 'min(260px, calc(100% - 16px))',
      whiteSpace: 'normal', overflowWrap: 'anywhere', bgcolor: 'background.paper', color: 'text.primary', px: 1,
    },
  },
} as const;

export function GraphicalObjectOverlays({
  interaction, objects, viewport, stageWidth, stageHeight, openDetails, onOpenCrop, onStartCropPlan,
  areaActionHandlers, editPositionAction, onRemoveArea, onSelectEditArea, selectedEditAreas, areaMultiSelect,
  canEditPlant, onEditPlant, onRecordPlantLoss, onRemovePlant, plantMultiSelect, onFocusObject, onZoomObject, editingAreas, hidePreview = false, bedTasks, plantTasks, cropPreview, cropReference, taskLayer, seasonId,
  canComplete, showLocationLabel, cropLayout, cropLayoutMenu, cropLayoutEditor, stickyCropLayoutInspector = false,
  onEditCropLayout, onOpenCropLayoutPlan, onRecordCropLayoutLoss, plantingLabels, cropLayoutDrawMore, onDrawMoreCropLayout,
  selectedEditPlant, inspectorTarget, bedCapacityWarnings, onDismiss,
  canEditAreas = false, onEnterParcelDimensions,
}: OverlayProps) {
  const { t } = useTranslation(['fields', 'hierarchy', 'common', 'dashboard', 'plantingPlans']);
  const titleId = useId();
  const preview = useRef<HTMLDivElement>(null);
  const keyboardPreview = useRef<HTMLButtonElement | null>(null);
  const zoomFocus = useRef<HTMLElement | null>(null);
  const targets = useRef(new Map<string, HTMLButtonElement>());
  const selection = !hidePreview && interaction.selection ? objects.get(interaction.selection) : null;
  const menu = interaction.menu;
  const menuObject = menu ? objects.get(menu.key) : null;
  const outlinedArea = graphicalOverlayTarget(interaction).areaKey;
  const [keyboardPlants, setKeyboardPlants] = useState<Record<number, string>>({});
  const plantsByPlan = useMemo(() => {
    const result = new Map<number, GraphicalIndividualPlant[]>();
    for (const object of objects.values()) {
      if (object.type !== 'plant') continue;
      const current = result.get(object.id);
      if (current) current.push(object);
      else result.set(object.id, [object]);
    }
    return result;
  }, [objects]);
  const tabKeys = useMemo(() => new Map([...plantsByPlan].map(([id, plants]) => [id,
    (plants.find(plant => plant.key === keyboardPlants[id]) ?? plants[0]).key])), [plantsByPlan, keyboardPlants]);
  const { close } = interaction;
  const dismiss = onDismiss ?? close;
  // The menu's focus trap can hold the focus until its exit transition ends, so the target is
  // focused again then, unless an action has moved the focus on (e.g. into a dialog).
  const menuReturnFocus = useRef<HTMLElement | null>(null);
  const closeMenu = () => {
    interaction.closeMenu();
    const target = menu ? menu.trigger ?? targets.current.get(menu.key) : undefined;
    target?.focus({ preventScroll: true });
    menuReturnFocus.current = target ?? null;
  };
  useContextMenuOpenRegistration(Boolean(menuObject));
  useCloseCustomContextMenuOnNativeContextMenu(Boolean(menuObject), closeMenu, isGraphicalMenu);

  const selectedKey = selection?.key;
  const layoutId = cropLayout?.plan.id;
  useEffect(() => {
    if (selectedKey && keyboardPreview.current) preview.current?.focus({ preventScroll: true });
  }, [selectedKey, layoutId]);

  useEffect(() => {
    if (!selection) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!(event.target instanceof Element) || preview.current?.contains(event.target)) return;
      // Zooming, fitting, disclosing the navigation tools (#2300) and Undo or Redo (#2349) are no click away.
      if (event.target.closest('[data-graphical-crop-time], [role="menu"], [role="dialog"], [role="listbox"], .MuiModal-root, [data-graphical-sidebar], [data-graphical-camera]')) return;
      keyboardPreview.current = null;
      if (!event.target.closest('.konvajs-content, [data-graphical-object-target]')) dismiss();
    };
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.defaultPrevented || event.key !== 'Escape') return;
      if (event.target instanceof Element && event.target.closest('[role="menu"], [role="dialog"]')) return;
      event.preventDefault();
      dismiss();
      keyboardPreview.current?.focus({ preventScroll: true });
      keyboardPreview.current = null;
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [selection, dismiss]);

  const openMenuFromTarget = (
    trigger: HTMLButtonElement,
    key: string,
    cropLayoutId?: number,
    preserveSelection = false,
  ) => {
    const anchor = trigger.getBoundingClientRect();
    keyboardPreview.current = null;
    interaction.openMenu(key, { x: anchor.left, y: anchor.bottom }, trigger, undefined,
      cropLayoutId === undefined ? undefined : [cropLayoutId], preserveSelection);
  };
  const keyboardMenu = (event: KeyboardEvent<HTMLButtonElement>, key: string) => {
    if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return;
    event.preventDefault();
    event.stopPropagation();
    openMenuFromTarget(event.currentTarget, key);
  };

  const keyboardPlant = (event: KeyboardEvent<HTMLButtonElement>, plant: GraphicalIndividualPlant) => {
    // Ctrl/⌘ + arrow pans the view (#2345) instead of moving the focus.
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    const related = plantsByPlan.get(plant.id) ?? [];
    const direction = ['ArrowRight', 'ArrowDown'].includes(event.key) ? 1
      : ['ArrowLeft', 'ArrowUp'].includes(event.key) ? -1 : 0;
    if (!direction || related.length < 2) return;
    event.preventDefault();
    event.stopPropagation();
    const next = (related.indexOf(plant) + direction + related.length) % related.length;
    targets.current.get(related[next].key)?.focus({ preventScroll: true });
  };

  const plantPositionLabel = useCallback((plant: GraphicalIndividualPlant) => t('individualPlants.positionInPlan', {
    index: numberText(plant.index), total: numberText(plant.count),
  }), [t]);
  const plantTargetLabels = useMemo(() => new Map<string, string>([...plantsByPlan.values()].flatMap(plants =>
    plants.map(plant => [plant.key, `${plant.name} · ${plantPositionLabel(plant)}`] as const))), [plantsByPlan, plantPositionLabel]);
  const plantFacts = (plant: GraphicalIndividualPlant) => {
    const parent = objects.get(graphicalObjectKey(plant.parent.kind, plant.parent.id));
    const occupation = cropReference?.kind === 'range' && plant.cropProjected
      ? formatCropOccupation(plant.crop.plan, t) : null;
    const outside = Boolean(cropReference && !plant.cropProjected && taskLayer);
    return <>
      <SelectionLines lines={[
        joinFacts(plantPositionLabel(plant), parent?.name),
        joinFacts(plant.phase, occupation, outside && t('graphical.display.outsideCropPeriod')),
      ]} />
      <PlantCounts plant={plant} />
      <SiteSuitabilityHints findings={plant.plan.site_suitability_findings} scope={plant.parent.kind} />
    </>;
  };
  const recordPlantLossFromMenu = useEventCallback((plant: GraphicalIndividualPlant) => {
    onRecordPlantLoss?.(plant, menu?.trigger ?? targets.current.get(plant.key) ?? null);
  });
  const plantMenuActions = (plant: GraphicalIndividualPlant) => {
    const editAllowed = canEditPlant(plant);
    const crop = plant.plan.crop;

    return [
      { id: 'plan-details', group: 'details', label: t('plantingPlans:details.title'),
        icon: <InfoOutlinedIcon fontSize="small" />, activate: () => openDetails(plant) },
      { id: 'view-crop', group: 'details', label: t('plantingPlans:details.openCrop'),
        icon: <GrassOutlinedIcon fontSize="small" />, disabled: crop === null || !onOpenCrop,
        activate: () => { if (crop !== null) onOpenCrop?.(crop); } },
      ...(onRecordPlantLoss && hasPersistedPlanId(plant.plan) ? [{
        id: 'record-loss', group: 'records', label: t('plantingPlans:cropLosses.add'),
        icon: <ReportProblemOutlinedIcon fontSize="small" />,
        activate: () => { recordPlantLossFromMenu(plant); },
      }] : []),
      ...(!editAllowed ? [] : [
        { id: 'edit-stems', group: 'placement', label: t('individualPlants.editPlants'),
          icon: <EditOutlinedIcon fontSize="small" />, activate: () => onEditPlant(plant, 'edit') },
        { id: 'add-stem', group: 'placement', label: t('individualPlants.newPosition'),
          icon: <AddIcon fontSize="small" />,
          disabled: plant.count >= individualPositionLimit(plant.plan.individual_count),
          activate: () => onEditPlant(plant, 'add') },
      ]),
      ...(plantMultiSelect && (menu?.gesture === 'touch' || menu?.trigger) ? [{
        id: 'select-multiple', group: 'placement', label: t('graphical.areaSelection.start'),
        icon: <OpenWithIcon fontSize="small" />,
        activate: () => { plantMultiSelect.start(plant.key); close(); },
      }] : []),
      ...(editAllowed && onRemovePlant ? [{ id: 'remove-plant', group: 'remove',
        label: t('individualPlants.removal.title'), icon: <DeleteOutlineIcon fontSize="small" />,
        color: 'error' as const, activate: () => { close(); onRemovePlant(plant); } }] : []),
    ];
  };

  const zoomToMenuObject = useEventCallback((rect: Rect) => {
    if (menu) zoomFocus.current = menu.trigger ?? targets.current.get(menu.key) ?? null;
    onZoomObject(rect);
    close();
  });
  // The same actions, order and labels as the List (#1637); zoom is Graphic's own.
  const areaMenuActions = (object: GraphicalAreaObject) => {
    const handlers = areaActionHandlers?.(object);

    const positionAction = editPositionAction?.(object);
    return growingAreaActions(object.type, {
      openDetails: () => openDetails(object),
      addPlants: !editingAreas && onStartCropPlan ? () => onStartCropPlan(object) : undefined,
      remove: onRemoveArea ? () => onRemoveArea(object) : undefined,
      ...handlers,
      // Zoom first, then the surface's own details such as editing a placed crop layout (#1582).
      extraDetails: [
        ...(object.rect && object.type !== 'location' ? [{
          id: 'zoom', group: 'details' as const, label: t('graphical.zoomToArea'), shortcutHint: '1',
          icon: <ZoomInMapOutlinedIcon fontSize="small" />, onClick: () => zoomToMenuObject(object.rect!),
        }] : []),
        ...(editingAreas ? [] : handlers?.extraDetails ?? []),
        ...(positionAction ? [positionAction] : []),
        ...(areaMultiSelect && object.type !== 'location' && (menu?.gesture === 'touch' || menu?.trigger) ? [{
          id: 'select-multiple', group: 'details' as const, label: t('graphical.areaSelection.start'),
          onClick: () => { areaMultiSelect.start(object.key); close(); },
        }] : []),
      ],
    }, t);
  };

  // Delete (Entf) removes only the exact focused or selected plant, never from a text field or a held key.
  const removeWithDeleteKey = (event: KeyboardEvent<HTMLElement>, plant: GraphicalIndividualPlant) => {
    if (event.key !== 'Delete' || event.repeat || event.defaultPrevented || event.nativeEvent.isComposing
      || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey
      || !onRemovePlant || !canEditPlant(plant)) return;
    if ((event.target as HTMLElement).closest('input, textarea, select, [contenteditable="true"], [role="dialog"], [role="grid"]')
      || !onRemovePlant(plant)) return;
    event.preventDefault();
    event.stopPropagation();
  };

  const noPlantTasks = t('individualPlants.noOpenTasks');
  const bedTaskContext = plantingLabels && plantingLabels.size > 1 ? (task: Task) => {
    const label = task.planting_plan === null ? undefined : plantingLabels.get(task.planting_plan);
    return label && <Typography variant="caption" component="div" color="text.secondary">{plantingLabelText(label)}</Typography>;
  } : undefined;
  const selectedCultivation = cropPreview?.entries.find(entry => entry.plan.id === cropLayout?.plan.id);
  const layoutPhase = cropReference && selectedCultivation ? bedCropPhaseLabel(selectedCultivation, t)
    : cropReference && cropLayout?.taskOnly ? t('graphical.display.outsideCropPeriod') : null;
  const cropDateDiffers = cropPreview && (cropPreview.reference.kind !== 'date'
    || cropPreview.reference.date !== formatDateToAPI(new Date()));
  const bedTaskDescription = (id: number) => {
    if (!taskLayer) return undefined;
    if (bedTasks.failed) return t('graphical.taskLayer.loadError');
    if (bedTasks.loading) return t('common:messages.loading');
    const summary = taskLayer.summaries.get(id);
    if (!summary?.outstanding || !summary.urgency) return t('graphical.objects.noOpenTasks');
    return `${bedTaskUrgencyLabel(summary.urgency, t)} · ${t('graphical.taskLayer.outstanding', { count: summary.outstanding })}`;
  };
  const includeTaskDescriptions = Boolean(taskLayer);
  const plantSummaries = taskLayer?.plantSummaries;
  const taskLoadDescription = plantTasks.planTasksFailed ? t('graphical.taskLayer.loadError')
    : plantTasks.planTasksLoading ? t('common:messages.loading') : null;
  const plantTaskDescriptions = useMemo(() => new Map<number, string>(includeTaskDescriptions ? [...plantsByPlan.keys()].map(id => {
    const summary = plantSummaries?.get(id);
    const description = taskLoadDescription ?? (summary?.outstanding && summary.urgency
      ? `${bedTaskUrgencyLabel(summary.urgency, t)} · ${t('graphical.taskLayer.outstanding', { count: summary.outstanding })}`
      : noPlantTasks);
    return [id, description] as const;
  }) : []), [includeTaskDescriptions, noPlantTasks, plantSummaries, plantsByPlan, t, taskLoadDescription]);
  const directLayout = Boolean(selection && cropLayout && cropLayoutEditor);
  const stickyDirect = directLayout && stickyCropLayoutInspector;
  const selectParentArea = useEventCallback((key: string, fromKeyboard: boolean) => {
    if (fromKeyboard) {
      keyboardPreview.current = targets.current.get(key) ?? keyboardPreview.current;
    }
    interaction.select(key);
  });
  const parentArea: GraphicalParentArea | null = (() => {
    if (!selection) return null;
    if (cropLayout && selection.type !== 'plant') {
      return {
        type: selection.type,
        name: selection.name,
        onSelect: event => selectParentArea(selection.key, event.detail === 0),
      };
    }
    if (selection.type === 'plant') {
      const parent = objects.get(graphicalObjectKey(selection.parent.kind, selection.parent.id));
      if (parent && parent.type !== 'plant') {
        return {
          type: parent.type,
          name: parent.name,
          onSelect: event => selectParentArea(parent.key, event.detail === 0),
        };
      }
      return null;
    }
    if (selection.type === 'bed' && selection.parentKey) {
      const parent = objects.get(selection.parentKey);
      if (parent && parent.type !== 'plant') {
        return {
          type: parent.type,
          name: parent.name,
          onSelect: event => selectParentArea(parent.key, event.detail === 0),
        };
      }
    }
    return null;
  })();
  const inspectorHeader = selection ? (
    <Box sx={stickyDirect ? { flexShrink: 0, px: 1.5, pt: 1.25, pb: 0.75 } : undefined}>
      <Stack direction="row" sx={{ alignItems: 'center', justifyContent: 'space-between' }}>
        <Typography id={titleId} component="h2" variant="subtitle1" sx={{ overflowWrap: 'anywhere', flex: 1 }}>
          {cropLayout ? formatCropDisplayName(cropLayout.plan) : selection.name}
        </Typography>
        {selection.type === 'plant' && onRemovePlant && canEditPlant(selection) && (
          <AppTooltip title={t('individualPlants.removal.title')}>
            <IconButton size="small" color="error" aria-label={t('individualPlants.removal.title')} aria-keyshortcuts="Delete"
              onClick={() => onRemovePlant(selection)} sx={{ width: 36, height: 36 }}>
              <DeleteOutlineIcon fontSize="small" />
            </IconButton>
          </AppTooltip>
        )}
        {!(editingAreas && selection.type === 'location') && (
          <AppTooltip title={t('common:actions.moreActions')}>
            <IconButton size="small" aria-label={t('common:actions.moreActions')} aria-haspopup="menu"
              aria-expanded={menuObject?.key === selection.key}
              onClick={event => openMenuFromTarget(event.currentTarget, selection.key, cropLayout?.plan.id, selection.type === 'plant')}
              sx={{ width: 36, height: 36 }}>
              <MoreVertIcon fontSize="small" />
            </IconButton>
          </AppTooltip>
        )}
        <IconButton size="small" aria-label={t('common:actions.close')} onClick={() => {
          dismiss();
          (keyboardPreview.current ?? targets.current.get(selection.key))?.focus({ preventScroll: true });
          keyboardPreview.current = null;
        }} sx={{ width: 36, height: 36 }}><CloseIcon fontSize="small" /></IconButton>
      </Stack>
      {cropLayout ? <CropLayoutFacts crop={cropLayout} bed={selection.name} phase={layoutPhase}
        editable={Boolean(cropLayoutEditor)} />
        : selection.type === 'plant' ? plantFacts(selection) : <ObjectFacts object={selection} />}
      {parentArea && <GraphicalParentAreaLink parent={parentArea} />}
    </Box>
  ) : null;
  const cropLayoutTasks = cropLayout && seasonId !== undefined ? (
    <BedTaskList key={`crop:${cropLayout.plan.id}:${seasonId}`}
      tasks={plantTasks.tasksByPlan.get(cropLayout.plan.id) ?? []} loading={plantTasks.planTasksLoading}
      failed={plantTasks.planTasksFailed} refresh={plantTasks.refresh} canComplete={canComplete}
      noOpenTasksLabel={noPlantTasks} compact />
  ) : null;
  const drawMoreAction = cropLayoutDrawMore && onDrawMoreCropLayout ? (
    <DisabledActionTooltip title={cropLayoutDrawMore.reason ? t(`graphical.cropLayout.drawMore.${cropLayoutDrawMore.reason}`) : ''} focusable>
      <Button size="small" variant="outlined" disabled={Boolean(cropLayoutDrawMore.reason)} onClick={onDrawMoreCropLayout}
        sx={{ minHeight: 44 }}>
        {t(cropLayoutDrawMore.tool === 'row' ? 'graphical.cropLayout.parts.drawRow' : 'graphical.cropLayout.parts.drawArea')}
      </Button>
    </DisabledActionTooltip>
  ) : null;
  const cropLayoutActions = cropLayout && (onEditCropLayout || onOpenCropLayoutPlan || onRecordCropLayoutLoss || drawMoreAction) ? (
    <Stack direction="row" useFlexGap sx={{ flexWrap: 'wrap', alignItems: 'center', gap: 0.5 }}>
      {drawMoreAction}
      {onEditCropLayout && <Button onClick={onEditCropLayout} size="small" variant="outlined"
        sx={{ minHeight: 44 }}>{t('graphical.cropLayout.editAction')}</Button>}
      {onRecordCropLayoutLoss && <Button size="small" startIcon={<ReportProblemOutlinedIcon fontSize="small" />}
        onClick={event => onRecordCropLayoutLoss(event.currentTarget)} sx={{ minHeight: 44 }}>
        {t('plantingPlans:cropLosses.add')}
      </Button>}
      {onOpenCropLayoutPlan && <Button size="small" onClick={() => onOpenCropLayoutPlan(cropLayout.plan.id)}
        sx={{ minHeight: 44 }}><span>{t('graphical.objects.openDetails.plan')}</span></Button>}
    </Stack>
  ) : null;
  const inspectorContent = !selection ? null : directLayout && cropLayoutEditor ? (
    <Box ref={preview} tabIndex={-1} role="region" aria-labelledby={titleId} data-testid="graphical-object-preview"
      sx={stickyDirect
        ? { display: 'flex', flexDirection: 'column', flex: '1 1 auto', minHeight: 0, outline: 'none' }
        : { p: 1.5, outline: 'none' }}>
      {stickyDirect ? (
        <>
          {inspectorHeader}
          {cropLayoutEditor({ afterFields: <>{cropLayoutActions}{cropLayoutTasks}</>, sticky: true })}
        </>
      ) : (
        <Stack spacing={1}>
          {inspectorHeader}
          {cropLayoutEditor({ afterFields: <>{cropLayoutActions}{cropLayoutTasks}</>, sticky: false })}
        </Stack>
      )}
    </Box>
  ) : (
    <Box ref={preview} tabIndex={-1} role="region" aria-labelledby={titleId} data-testid="graphical-object-preview"
      onKeyDown={event => {
        if (selection.type === 'plant') removeWithDeleteKey(event, selection);
      }}
      sx={{ p: 1.5, outline: 'none' }}>
      <Stack spacing={1}>
        {inspectorHeader}
        {!cropLayout && selection.type === 'field' && (() => {
          const placeholder = getParcelPlaceholderState(selection.metrics);
          return placeholder ? (
            <GraphicalParcelPlaceholderNotice
              kind={placeholder.kind}
              canEditAreas={canEditAreas}
              onEnterDimensions={canEditAreas && onEnterParcelDimensions ? () => onEnterParcelDimensions(selection.id) : undefined}
            />
          ) : null;
        })()}
        {/* One action per purpose (#2124): the edit command, then the specific detail navigation. */}
        {cropLayout ? cropLayoutActions : (
          <Stack direction="row" useFlexGap sx={{ flexWrap: 'wrap', alignItems: 'center', gap: 0.5 }}>
            {selection.type === 'plant' && canEditPlant(selection) && <>
              <Button size="small" variant="outlined" onClick={() => onEditPlant(selection, 'edit')}
                sx={{ minHeight: 44 }}>{t('individualPlants.edit')}</Button>
              {(selection.plan.pending_plants_count ?? 0) > 0 && (
                <Button size="small" onClick={() => onEditPlant(selection, 'add')} sx={{ minHeight: 44 }}>
                  {t('individualPlants.placePending')}</Button>
              )}
            </>}
            {selection.type === 'plant' && onRecordPlantLoss && hasPersistedPlanId(selection.plan) && (
              <Button size="small" startIcon={<ReportProblemOutlinedIcon fontSize="small" />}
                onClick={event => onRecordPlantLoss(selection, event.currentTarget)} sx={{ minHeight: 44 }}>
                {t('plantingPlans:cropLosses.add')}
              </Button>
            )}
            <Button size="small" onClick={() => openDetails(selection)} sx={{ minHeight: 44 }}>
              <span>{t(`graphical.objects.openDetails.${selection.type === 'plant' ? 'plan' : selection.type}`)}</span>
            </Button>
          </Stack>
        )}
        {selection.type === 'bed' && !cropLayout && cropPreview && <GraphicalCropPreview {...cropPreview} />}
        {selection.type === 'bed' && !cropLayout && seasonId !== undefined && (
          <Box>
            {cropDateDiffers && <Typography variant="caption" component="p" color="text.secondary" sx={{ mb: 0.5 }}>
              {t('graphical.display.taskDateNote')}
            </Typography>}
            <BedTaskList key={`${selection.id}:${seasonId}`} tasks={bedTasks.tasksByBed.get(selection.id) ?? []}
              loading={bedTasks.loading} failed={bedTasks.failed} refresh={bedTasks.refresh}
              canComplete={canComplete} compact renderContext={bedTaskContext} />
          </Box>
        )}
        {selection.type === 'plant' && seasonId !== undefined && <BedTaskList key={`${selection.key}:${seasonId}`}
          tasks={plantTasks.tasksByPlan.get(selection.id) ?? []} loading={plantTasks.planTasksLoading}
          failed={plantTasks.planTasksFailed} refresh={plantTasks.refresh} canComplete={canComplete}
          noOpenTasksLabel={noPlantTasks} compact />}
        {cropLayoutTasks}
      </Stack>
    </Box>
  );
  return (
    <>
      <Box sx={objectTargetsSx}>{[...objects.values()].map(object => {
        const rect = object.rect ? projectViewportRect(object.rect, viewport) : null;
        const visibleLabel = object.type === 'location' && showLocationLabel;
        // Selecting a crop layout keeps its parent area unpressed (#2305).
        const active = (outlinedArea === object.key && Boolean(menuObject ?? selection)) || selectedEditPlant === object.key
          || selectedEditAreas?.includes(object.key)
          || Boolean(object.type === 'plant' && plantMultiSelect?.selected.has(object.key))
          || Boolean(object.type !== 'plant' && areaMultiSelect?.selected.has(object.key));
        const x = visibleLabel ? 12 : Math.max(0, Math.min(stageWidth - 36, rect?.x ?? 12));
        const y = visibleLabel ? 50 : Math.max(36, Math.min(stageHeight - 36, rect?.y ?? 50));
        return (
          <button type="button" key={object.key} id={`graphical-object-${object.key}`}
            ref={(node: HTMLButtonElement | null) => {
              if (node) targets.current.set(object.key, node);
              else targets.current.delete(object.key);
            }}
            data-graphical-object-target={object.key}
            data-graphical-annotation-obstacle={visibleLabel || undefined}
            data-graphical-location-label={visibleLabel || undefined}
            tabIndex={object.type === 'plant' && tabKeys.get(object.id) !== object.key ? -1 : undefined}
            aria-label={object.type === 'plant' ? plantTargetLabels.get(object.key)
              : `${t(`hierarchy:details.entityType.${object.type}`)} · ${object.name}`}
            aria-description={!editingAreas && object.type === 'bed'
              ? [bedCapacityWarnings?.get(object.id), bedTaskDescription(object.id)].filter(Boolean).join(' · ') || undefined
              : object.type === 'plant'
              ? [object.phase, plantTaskDescriptions.get(object.id)].filter(Boolean).join(' · ') || undefined : undefined}
            aria-haspopup="menu" aria-keyshortcuts={object.type === 'plant'
              ? 'Shift+F10 ContextMenu ArrowLeft ArrowRight ArrowUp ArrowDown'
              : onRemoveArea ? 'Shift+F10 ContextMenu Delete' : 'Shift+F10 ContextMenu'} aria-pressed={Boolean(active)}
            onFocus={() => {
              if (object.type === 'plant') setKeyboardPlants(current => current[object.id] === object.key
                ? current : { ...current, [object.id]: object.key });
              if (!visibleLabel && !menuObject && rect && (rect.x + rect.width < 0 || rect.y + rect.height < 0
                || rect.x > stageWidth || rect.y > stageHeight) && object.rect) onFocusObject(object.rect);
            }}
            onClick={event => {
              if (event.detail !== 0 && visibleLabel) return;
              if (object.type === 'plant' && plantMultiSelect
                && (plantMultiSelect.active || isAdditiveClick(event) || plantMultiSelect.selected.size > 0)) {
                plantMultiSelect.toggle(object.key);
                return;
              }
              if (object.type !== 'plant' && areaMultiSelect && !visibleLabel
                && (areaMultiSelect.active || isAdditiveClick(event) || areaMultiSelect.selected.size > 0)) {
                areaMultiSelect.toggle(object.key);
                return;
              }
              if (editingAreas) {
                if (event.detail === 0) openMenuFromTarget(event.currentTarget, object.key);
                return;
              }
              keyboardPreview.current = event.currentTarget;
              if (selectedKey === object.key) preview.current?.focus({ preventScroll: true });
              interaction.select(object.key);
            }}
            onKeyDown={event => {
              keyboardMenu(event, object.key);
              if (object.type === 'plant') {
                keyboardPlant(event, object);
                removeWithDeleteKey(event, object);
              }
            }}
            onPointerDown={event => {
              if (!visibleLabel || event.button !== 0 || !event.isPrimary) return;
              keyboardPreview.current = null;
              event.currentTarget.setPointerCapture?.(event.pointerId);
              interaction.begin(object.key, { x: event.clientX, y: event.clientY },
                event.pointerType === 'touch' ? 'touch' : 'desktop');
            }}
            onPointerMove={event => {
              if (visibleLabel && event.buttons) interaction.moved({ x: event.clientX, y: event.clientY });
            }}
            onPointerUp={event => {
              if (visibleLabel && event.button === 0) {
                interaction.release(object.key, { x: event.clientX, y: event.clientY }, false, onSelectEditArea);
              }
            }}
            onPointerCancel={interaction.cancelPress}
            onContextMenu={event => {
              if (!visibleLabel) return;
              event.preventDefault();
              const { pointerType } = event.nativeEvent as PointerEvent;
              if (pointerType === 'touch' || (!pointerType && interaction.didLongPress())) return;
              interaction.noteDevice('desktop');
              interaction.openMenu(object.key, { x: event.clientX, y: event.clientY }, event.currentTarget, 'desktop');
            }}
            style={{
              '--target-x': `${x}px`, '--target-y': `${y}px`,
              '--target-width': `${Math.min(stageWidth - x, Math.max(28, rect?.width ?? 28))}px`,
              '--target-height': `${Math.min(stageHeight - y, Math.max(22, rect?.height ?? 22))}px`,
            } as CSSProperties}>
            {object.name}
          </button>
        );
      })}</Box>
      {inspectorContent && inspectorTarget && createPortal(inspectorContent, inspectorTarget)}
      <CustomContextMenu open={Boolean(menuObject)} mouseX={menu?.point.x} mouseY={menu?.point.y}
        keyboardNavigation onClose={closeMenu} container={getGraphicalPortalContainer()} disableRestoreFocus
        onTransitionExited={() => {
          const returnTarget = zoomFocus.current ?? menuReturnFocus.current;
          zoomFocus.current = null;
          menuReturnFocus.current = null;
          if (!returnTarget?.isConnected) return;
          const active = document.activeElement;
          if (!active || active === document.body || active.closest('.ofp-custom-context-menu')) {
            returnTarget.focus({ preventScroll: true });
          }
        }}
        listLabel={cropLayoutMenu?.name ?? menuObject?.name}>
        {menuObject?.type === 'plant' ? renderGroupedContextMenuActions(plantMenuActions(menuObject), action => (
          <ContextMenuActionItem key={action.id} label={action.label} icon={action.icon}
            color={action.color === 'error' ? 'error' : undefined} disabled={action.disabled}
            renderPlainWhenUnadorned
            onClick={() => {
              closeMenu();
              action.activate();
            }} />
        )) : menuObject ? renderGroupedContextMenuActions(cropLayoutMenu?.actions ?? areaMenuActions(menuObject), action => (
          <ContextMenuActionItem key={action.id} label={action.label} icon={action.icon}
            color={action.color === 'error' ? 'error' : undefined} emphasized={action.emphasized}
            aria-label={action.id === 'zoom' ? action.label : undefined}
            aria-keyshortcuts={action.id === 'zoom' ? '1' : undefined}
            shortcutHint={action.shortcutHint} renderPlainWhenUnadorned
            onClick={() => {
              // Zoom restores focus after the camera moves; other actions start from the target.
              if (action.id !== 'zoom') closeMenu();
              action.onClick();
            }} />
        )) : null}
      </CustomContextMenu>
    </>
  );
}

export function GraphicalObjectHint({ device, onClose }: {
  device: 'touch' | 'desktop';
  onClose: () => void;
}) {
  const { t } = useTranslation('fields');
  return <ContextMenuHint compact variant={device} ignorePointerAndViewport
    message={t(device === 'touch' ? 'graphical.objects.touchHint' : 'graphical.objects.desktopHint')}
    onClose={onClose} sx={{
      position: 'absolute', bottom: 52, left: 0, pointerEvents: 'auto',
      maxWidth: 'min(680px, calc(100% - 112px))',
    }} />;
}

/**
 * First visit to Graphic: tables alone are enough to plan (#1582). Shown in
 * a row above the drawing area, never over the geometry, legend or
 * navigation; closing it gives the canvas its space back (#1778).
 */
export const GraphicalOptionalPlanningHint = forwardRef<HTMLDivElement, { onClose: () => void }>(
  function GraphicalOptionalPlanningHint({ onClose }, ref) {
    const { t } = useTranslation('fields');
    return (
      <Box ref={ref} data-testid="graphical-optional-planning"
        sx={{
          px: 1.5, py: 1, borderBottom: '1px solid', borderColor: 'divider', bgcolor: 'background.paper',
          // Short phone landscape leaves no room beside the canvas tools: the note waits for a
          // taller view (it stays unread), and page help has the explanation meanwhile.
          '@media (max-height: 500px)': { display: 'none' },
        }}>
        <ContextMenuHint compact variant="info" message={t('graphical.optionalPlanning.title')}
          secondary={t('graphical.optionalPlanning.body')} onClose={onClose} sx={{ boxShadow: 'none' }} />
      </Box>
    );
  },
);

function PlantCounts({ plant }: { plant: GraphicalIndividualPlant }) {
  const { t } = useTranslation(['fields', 'plantingPlans']);
  const positioned = plant.plan.individual_positions?.length ?? plant.count;
  const total = plant.plan.individual_count ?? plant.plan.plants_count ?? positioned;
  const pending = plant.plan.pending_plants_count ?? Math.max(0, total - positioned);
  const extents = useMetreDisplay('extent');
  const spacings = useMetreDisplay('spacing');
  const canopy = Number(plant.plan.estimated_canopy_diameter_m ?? 0);
  const spacing = Number(plant.plan.recommended_plant_spacing_m ?? 0);
  const losses = plant.plan.crop_loss_count
    ? t('plantingPlans:cropLosses.incidentCount', { count: plant.plan.crop_loss_count }) : null;
  return <>
    <Typography variant="body2" color="text.secondary" data-testid="individual-plant-counts">
      {t('individualPlants.positionedOfTotal', { positioned: numberText(positioned), total: numberText(total) })}
      {pending > 0 && <span>{` · ${t('individualPlants.pendingCount', { count: pending, formatted: numberText(pending) })}`}</span>}
    </Typography>
    <SelectionLines lines={[joinFacts(
      canopy > 0 && t('individualPlants.canopyValue', {
        distance: extents.number(canopy, { maximumFractionDigits: 2 }), unit: extents.unit,
      }),
      spacing > 0 && t('individualPlants.spacing', {
        distance: spacings.number(spacing, { maximumFractionDigits: 2 }), unit: spacings.unit,
      }),
      losses,
    )]} />
  </>;
}
