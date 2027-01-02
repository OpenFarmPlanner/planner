import type { ReactNode } from "react";
import type { TFunction } from "i18next";
import AgricultureIcon from "@mui/icons-material/Agriculture";
import ControlPointDuplicateIcon from "@mui/icons-material/ControlPointDuplicate";
import PlaylistAddIcon from "@mui/icons-material/PlaylistAdd";
import DeleteIcon from "@mui/icons-material/Delete";
import InfoOutlinedIcon from "@mui/icons-material/InfoOutlined";
import OpenWithIcon from "@mui/icons-material/OpenWith";
import StraightenIcon from "@mui/icons-material/Straighten";
import { HierarchyAddIcon } from "./HierarchyAddIcon";
import { individualPlantCreationAction } from "../../planting-plans/individualPlantActions";

export type GrowingAreaKind = "location" | "field" | "bed";

/** Labels come from the hierarchy namespace whatever the caller's default namespace is. */
const HIERARCHY = { ns: "hierarchy" } as const;

export interface HierarchyRowAction {
  id: string;
  label: string;
  group: "details" | "records" | "create" | "destructive";
  color?: "default" | "error";
  onClick: () => void;
  emphasized?: boolean;
  icon?: ReactNode;
  shortcutHint?: string;
  /**
   * The sheet must close before this action runs. The sheet itself decides
   * how: immediately when the form is clean, otherwise after the usual
   * save/discard confirmation (same as Cancel and the close button).
   */
  closeSheetBeforeRun?: boolean;
}

/**
 * What a surface (List, mobile list, Graphic) can do for one growing area.
 * An absent handler omits its action, so each surface offers only what it
 * supports while order, labels, icons and groups stay identical (#1637).
 */
export interface GrowingAreaActionHandlers {
  openDetails?: () => void;
  /** Close the mobile sheet before opening details. */
  detailsCloseSheet?: boolean;
  /** "Add parcel" on a location, "Add bed" on a parcel. */
  addChild?: () => void;
  /** Graphic's numeric length and width editor (#1636). */
  editDimensions?: () => void;
  correctMeasurements?: () => void;
  bulkCreateBeds?: () => void;
  addIndividualPlants?: () => void;
  duplicate?: () => void;
  duplicateShortcutHint?: string;
  createPlantingPlan?: () => void;
  /**
   * Graphic's "Add plants" entry (#1582) chooses area, rows or individual plants.
   * When given, it replaces the separate planting-plan and individual actions.
   */
  addPlants?: () => void;
  /** Starts or extends the multi-selection with this area. */
  selectSeveral?: () => void;
  remove?: () => void;
  /** `remove` takes several selected areas along, which its label then says. */
  removesSelection?: boolean;
  /** Surface-specific actions that belong after details, such as Graphic's zoom. */
  extraDetails?: HierarchyRowAction[];
}

function action(
  id: string, label: string, group: HierarchyRowAction["group"], icon: ReactNode,
  onClick: (() => void) | undefined, extra: Partial<HierarchyRowAction> = {},
): HierarchyRowAction[] {
  return onClick ? [{ id, label, group, icon, onClick, ...extra }] : [];
}

/** The shared action definitions for a location, parcel or bed. */
export function growingAreaActions(
  kind: GrowingAreaKind, handlers: GrowingAreaActionHandlers, t: TFunction,
): HierarchyRowAction[] {
  const details = [
    ...action("details", t(`details.open.${kind}`, HIERARCHY), "details",
      <InfoOutlinedIcon fontSize="small" />, handlers.openDetails,
      handlers.detailsCloseSheet ? { closeSheetBeforeRun: true } : {}),
    ...(handlers.extraDetails ?? []),
    ...action("edit-dimensions", t("actions.editDimensions", HIERARCHY), "details",
      <StraightenIcon fontSize="small" />, handlers.editDimensions),
    ...action("correct-measurements", t("geometryChange.correction", HIERARCHY), "details",
      <StraightenIcon fontSize="small" />, handlers.correctMeasurements, { closeSheetBeforeRun: true }),
  ];
  const addChild = kind === "bed" ? [] : action(
    kind === "location" ? "add-field" : "add-bed",
    t(kind === "location" ? "actions.addField" : "actions.addBed", HIERARCHY), "create",
    <HierarchyAddIcon interactive={false} ariaHidden />, handlers.addChild,
    { emphasized: true, shortcutHint: t("actions.addShortcutHint", HIERARCHY) },
  );
  const plants = handlers.addPlants ? action("add-plants", t("fields:individualPlants.addTitle"), "create",
    <AgricultureIcon fontSize="small" />, handlers.addPlants) : handlers.addIndividualPlants
    ? [individualPlantCreationAction(t, handlers.addIndividualPlants)] : [];
  const duplicate = kind === "location" ? [] : action(
    kind === "field" ? "duplicate-field" : "duplicate-bed",
    t(kind === "field" ? "actions.duplicateField" : "actions.duplicateBed", HIERARCHY), "create",
    <ControlPointDuplicateIcon fontSize="small" />, handlers.duplicate,
    handlers.duplicateShortcutHint ? { shortcutHint: handlers.duplicateShortcutHint } : {},
  );
  let create: HierarchyRowAction[];
  if (kind === "location") {
    create = [...addChild, ...plants];
  } else if (kind === "field") {
    create = [
      ...addChild,
      ...action("bulk-create-beds", t("actions.bulkCreateBeds", HIERARCHY), "create",
        <PlaylistAddIcon fontSize="small" />, handlers.bulkCreateBeds),
      ...plants,
      ...duplicate,
    ];
  } else if (handlers.addPlants) {
    create = [
      ...duplicate,
      ...plants,
    ];
  } else {
    create = [
      ...duplicate,
      ...action("create-planting-plan", t("createPlantingPlan", HIERARCHY), "create",
        <AgricultureIcon fontSize="small" />, handlers.createPlantingPlan),
      ...plants,
    ];
  }
  const destructive = [
    ...action("select-several", t("fields:graphical.areaSelection.start"), "destructive",
      <OpenWithIcon fontSize="small" />, handlers.selectSeveral),
    ...action("delete", handlers.removesSelection
      ? t("fields:graphical.areaSelection.remove") : t("removal.confirm", HIERARCHY), "destructive",
      <DeleteIcon fontSize="small" sx={{ color: "error.main" }} />, handlers.remove, { color: "error" }),
  ];
  return [...details, ...create, ...destructive];
}
