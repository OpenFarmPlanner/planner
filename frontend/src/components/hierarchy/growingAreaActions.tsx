import type { ReactNode } from "react";
import type { TFunction } from "i18next";
import AgricultureIcon from "@mui/icons-material/Agriculture";
import ControlPointDuplicateIcon from "@mui/icons-material/ControlPointDuplicate";
import PlaylistAddIcon from "@mui/icons-material/PlaylistAdd";
import DeleteIcon from "@mui/icons-material/Delete";
import InfoOutlinedIcon from "@mui/icons-material/InfoOutlined";
import HighlightAltIcon from "@mui/icons-material/HighlightAlt";
import StraightenIcon from "@mui/icons-material/Straighten";
import { HierarchyAddIcon } from "./HierarchyAddIcon";
import { individualPlantCreationAction } from "../../planting-plans/individualPlantActions";

export type GrowingAreaKind = "location" | "field" | "bed";

/** Labels come from the hierarchy namespace whatever the caller's default namespace is. */
const HIERARCHY = { ns: "hierarchy" } as const;

export interface HierarchyRowAction {
  id: string;
  label: string;
  group: "details" | "create" | "destructive";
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
  /** "Draw parcel" / "Draw bed": Graphic's rectangle drawing (#1635). */
  drawChild?: () => void;
  /** Graphic's numeric length and width editor (#1636). */
  editDimensions?: () => void;
  bulkCreateBeds?: () => void;
  addIndividualPlants?: () => void;
  duplicate?: () => void;
  duplicateShortcutHint?: string;
  createPlantingPlan?: () => void;
  /**
   * Graphic's one "Add plants" entry for a bed (#1582): area, rows or individual
   * plants in one dialog. When given, it replaces the bed's separate planting
   * plan and individual plants entries.
   */
  addPlants?: () => void;
  remove?: () => void;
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
  ];
  const addChild = kind === "bed" ? [] : action(
    kind === "location" ? "add-field" : "add-bed",
    t(kind === "location" ? "actions.addField" : "actions.addBed", HIERARCHY), "create",
    <HierarchyAddIcon interactive={false} ariaHidden />, handlers.addChild,
    { emphasized: true, shortcutHint: t("actions.addShortcutHint", HIERARCHY) },
  );
  const drawChild = kind === "bed" ? [] : action(
    kind === "location" ? "draw-field" : "draw-bed",
    t(kind === "location" ? "actions.drawField" : "actions.drawBed", HIERARCHY), "create",
    <HighlightAltIcon fontSize="small" />, handlers.drawChild,
  );
  const individual = handlers.addIndividualPlants
    ? [individualPlantCreationAction(t, handlers.addIndividualPlants)] : [];
  const duplicate = kind === "location" ? [] : action(
    kind === "field" ? "duplicate-field" : "duplicate-bed",
    t(kind === "field" ? "actions.duplicateField" : "actions.duplicateBed", HIERARCHY), "create",
    <ControlPointDuplicateIcon fontSize="small" />, handlers.duplicate,
    handlers.duplicateShortcutHint ? { shortcutHint: handlers.duplicateShortcutHint } : {},
  );
  let create: HierarchyRowAction[];
  if (kind === "location") {
    create = [...addChild, ...drawChild, ...individual];
  } else if (kind === "field") {
    create = [
      ...addChild,
      ...drawChild,
      ...action("bulk-create-beds", t("actions.bulkCreateBeds", HIERARCHY), "create",
        <PlaylistAddIcon fontSize="small" />, handlers.bulkCreateBeds),
      ...individual,
      ...duplicate,
    ];
  } else if (handlers.addPlants) {
    create = [
      ...duplicate,
      ...action("add-plants", t("fields:individualPlants.addTitle"), "create",
        <AgricultureIcon fontSize="small" />, handlers.addPlants),
    ];
  } else {
    create = [
      ...duplicate,
      ...action("create-planting-plan", t("createPlantingPlan", HIERARCHY), "create",
        <AgricultureIcon fontSize="small" />, handlers.createPlantingPlan),
      ...individual,
    ];
  }
  const destructive = action("delete", t("common:actions.delete"), "destructive",
    <DeleteIcon fontSize="small" sx={{ color: "error.main" }} />, handlers.remove, { color: "error" });
  return [...details, ...create, ...destructive];
}
