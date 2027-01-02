import { useEffect, useId, useMemo, useState } from "react";
import {
  Alert,
  Box,
  Button,
  IconButton,
  Stack,
  SwipeableDrawer,
  TextField,
  Typography,
} from "@mui/material";
import CloseIcon from "@mui/icons-material/Close";
import MoreVertIcon from "@mui/icons-material/MoreVert";
import { useTranslation } from "../../../i18n";
import { useOverlayHistory } from "../../../hooks/useOverlayHistory";
import { ConfirmationDialog } from "../../feedback/ConfirmationDialog";
import { CustomContextMenu } from "../../contextMenu/CustomContextMenu";
import { ContextMenuActionItem } from "../../contextMenu/ContextMenuActionItem";
import { renderGroupedContextMenuActions } from "../../contextMenu/contextMenuGroups";
import { isGeometryChangeCancelled } from "../geometryChange/geometryChangeBridge";
import { calculateAreaValue } from "../utils/dimensionCellState";
import { bedDimensionInputFormat, getNewBedDimensions, type BedDimensions } from "../utils/bedDimensions";
import {
  classifyHierarchyValidationError,
  validateAndSaveHierarchyRow,
  type HierarchyRowSaveDeps,
  type HierarchyValidationErrorField,
} from "../utils/hierarchyRowSave";
import { useMeasurements } from "../../../hooks/useMeasurements";
import type { Measurements } from "../../../utils/measurements";
import type { HierarchyRow } from "../utils/types";
import type { MobileHierarchyRow } from "../hooks/useMobileHierarchyRows";
import type { HierarchyRowAction } from "../hooks/useMobileHierarchyRowOperations";

/** Keeps the bottom button clear of the home indicator on notched phones. */
const SAFE_AREA_BOTTOM = "env(safe-area-inset-bottom, 0px)";

export interface HierarchyEditSheetCreateContext {
  nodeType: "field" | "bed";
  parentId: number;
  locationId?: number;
  bedDefaults?: BedDimensions;
}

export interface HierarchyEditSheetAncestor {
  id: string | number;
  name: string;
}

interface HierarchyEditSheetProps {
  open: boolean;
  /** Raw close, bypassing the dirty check - only call after a clean-close decision has been made. */
  onClose: () => void;
  mode: "edit" | "create";
  row: MobileHierarchyRow | null;
  createContext?: HierarchyEditSheetCreateContext;
  ancestors: HierarchyEditSheetAncestor[];
  rowActions: HierarchyRowAction[];
  onSaved: (savedRow: HierarchyRow) => void;
  saveDeps: Omit<HierarchyRowSaveDeps, "mode">;
}

interface SheetFormValues {
  name: string;
  length: string;
  width: string;
  notes: string;
}

/** The dimensions the sheet opens with: the row's, or the defaults of a new bed. */
function getInitialDimensions(
  mode: "edit" | "create",
  row: MobileHierarchyRow | null,
  createContext?: HierarchyEditSheetCreateContext,
): BedDimensions {
  return (mode === "edit" ? row : null) ?? getNewBedDimensions(
    mode === "create" && createContext?.nodeType === "bed" ? createContext.bedDefaults : undefined,
  );
}

function buildInitialValues(
  mode: "edit" | "create",
  row: MobileHierarchyRow | null,
  measurements: Measurements,
  createContext?: HierarchyEditSheetCreateContext,
): SheetFormValues {
  const existing = mode === "edit" ? row : null;
  const dimensions = getInitialDimensions(mode, row, createContext);
  const format = (existing?.type ?? createContext?.nodeType) === "bed" ? bedDimensionInputFormat : undefined;
  return {
    name: existing?.name ?? "",
    length: typeof dimensions.length_m === "number" ? measurements.input(dimensions.length_m, "length", format) : "",
    width: typeof dimensions.width_m === "number" ? measurements.input(dimensions.width_m, "length", format) : "",
    notes: existing?.notes ?? "",
  };
}

export function HierarchyEditSheet({
  open,
  onClose,
  mode,
  row,
  createContext,
  ancestors,
  rowActions,
  onSaved,
  saveDeps,
}: HierarchyEditSheetProps) {
  const { t } = useTranslation(["hierarchy", "common"]);
  const titleId = useId();
  const measurements = useMeasurements();

  const nodeType = mode === "create" ? createContext?.nodeType ?? "field" : row?.type ?? "field";

  const [values, setValues] = useState<SheetFormValues>(() => buildInitialValues(mode, row, measurements, createContext));
  const [initialValues, setInitialValues] = useState<SheetFormValues>(() => buildInitialValues(mode, row, measurements, createContext));
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<HierarchyValidationErrorField, string>>>({});
  const [notice, setNotice] = useState("");
  const [confirmDiscardOpen, setConfirmDiscardOpen] = useState(false);
  const [pendingCloseAction, setPendingCloseAction] = useState<HierarchyRowAction | null>(null);
  const [saving, setSaving] = useState(false);
  const [menuAnchorEl, setMenuAnchorEl] = useState<HTMLElement | null>(null);

  useEffect(() => {
    if (!open) {
      return;
    }
    const nextValues = buildInitialValues(mode, row, measurements, createContext);
    setValues(nextValues);
    setInitialValues(nextValues);
    setFieldErrors({});
    setNotice("");
    setConfirmDiscardOpen(false);
    setPendingCloseAction(null);
    // Only re-derive when the sheet (re)opens for a given row/mode - not on
    // every keystroke, which would reset the form the user is typing into.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, mode, row?.id, createContext?.parentId, createContext?.nodeType]);

  const isDirty = useMemo(
    () =>
      values.name !== initialValues.name ||
      values.length !== initialValues.length ||
      values.width !== initialValues.width ||
      values.notes !== initialValues.notes,
    [values, initialValues],
  );

  const requestClose = (): void => {
    if (!isDirty) {
      onClose();
      return;
    }
    setConfirmDiscardOpen(true);
  };
  const afterOverlayHistoryClose = useOverlayHistory({ open, onClose: requestClose, historyKey: "hierarchyEditSheet" });
  const runClosedAction = (action: HierarchyRowAction): void => {
    if (action.id === "details") afterOverlayHistoryClose(action.onClick);
    else action.onClick();
  };

  /**
   * Runs a row action that needs the sheet closed first. With unsaved edits
   * (including an unchanged name but changed dimensions), the action waits
   * for the same discard confirmation as Cancel and the close button, so
   * edits are never dropped silently before a duplicate or delete.
   */
  const runAction = (action: HierarchyRowAction): void => {
    if (!action.closeSheetBeforeRun) {
      action.onClick();
      return;
    }
    if (!isDirty) {
      onClose();
      runClosedAction(action);
      return;
    }
    setPendingCloseAction(action);
    setConfirmDiscardOpen(true);
  };

  const initialDimensions = getInitialDimensions(mode, row, createContext);
  const parsedLength = measurements.parse(values.length, "length", initialDimensions.length_m);
  const parsedWidth = measurements.parse(values.width, "length", initialDimensions.width_m);

  const liveArea = useMemo(() => {
    const probeRow: HierarchyRow = {
      id: "probe",
      type: nodeType,
      level: 0,
      length_m: parsedLength,
      width_m: parsedWidth,
      area_sqm: mode === "edit" ? row?.area_sqm : undefined,
    };
    const area = calculateAreaValue(probeRow, measurements.system);
    // Unknown is not 0: the API sends null for an area nobody measured or entered.
    if (area === null || area === undefined || area === "") return undefined;
    const numericArea = typeof area === "number" ? area : Number(area);
    return Number.isFinite(numericArea) ? numericArea : undefined;
  }, [nodeType, parsedLength, parsedWidth, measurements.system, mode, row?.area_sqm]);

  const breadcrumb = ancestors.length
    ? ancestors.map((ancestor) => ancestor.name).join(" › ")
    : t("hierarchy:mobile.sheet.topLevel");

  const typeLabel = t(`hierarchy:mobile.typeLabel.${nodeType}`);
  const title =
    mode === "edit"
      ? t("hierarchy:mobile.sheet.editTitle", { type: typeLabel })
      : t("hierarchy:mobile.sheet.createTitle", { type: typeLabel });

  const buildRowForSave = (): HierarchyRow => {
    if (values.length.trim() !== "" && (parsedLength === null || !Number.isFinite(parsedLength))) {
      throw new Error(t("validation.lengthNotANumber"));
    }
    if (values.width.trim() !== "" && (parsedWidth === null || !Number.isFinite(parsedWidth))) {
      throw new Error(t("validation.widthNotANumber"));
    }

    if (mode === "edit" && row) {
      return {
        ...row,
        name: values.name,
        length_m: parsedLength,
        width_m: parsedWidth,
        notes: values.notes,
      };
    }

    return {
      id: -Date.now(),
      type: createContext?.nodeType ?? "field",
      level: 0,
      name: values.name,
      length_m: parsedLength,
      width_m: parsedWidth,
      notes: values.notes,
      locationId: createContext?.nodeType === "field" ? createContext.parentId : createContext?.locationId,
      fieldId: createContext?.nodeType === "bed" ? createContext.parentId : undefined,
      field: createContext?.nodeType === "bed" ? createContext.parentId : undefined,
    };
  };

  const handleSave = async (): Promise<void> => {
    setSaving(true);
    setFieldErrors({});
    setNotice("");
    try {
      const builtRow = buildRowForSave();
      const result = await validateAndSaveHierarchyRow(builtRow, {
        ...saveDeps,
        mode: mode === "create" ? "create" : "update",
      });
      onSaved(result);
      onClose();
    } catch (error) {
      const message = error instanceof Error ? error.message : t("errors.save");
      if (isGeometryChangeCancelled(error)) {
        setNotice(message);
        return;
      }
      const field = classifyHierarchyValidationError(message, t);
      setFieldErrors({ [field]: message });
    } finally {
      setSaving(false);
    }
  };

  const handleDiscardKeep = (): void => {
    setConfirmDiscardOpen(false);
    setPendingCloseAction(null);
  };
  const handleDiscardConfirm = (): void => {
    setConfirmDiscardOpen(false);
    onClose();
    const action = pendingCloseAction;
    setPendingCloseAction(null);
    if (action) runClosedAction(action);
  };

  return (
    <>
      <SwipeableDrawer
        anchor="bottom"
        open={open}
        disableSwipeToOpen
        onOpen={() => {}}
        onClose={requestClose}
        slotProps={{
          paper: {
            id: titleId,
            role: "dialog",
            "aria-modal": true,
            "aria-labelledby": titleId,
            sx: {
              borderTopLeftRadius: (theme) => theme.spacing(2),
              borderTopRightRadius: (theme) => theme.spacing(2),
              maxHeight: "85dvh",
              display: "flex",
              flexDirection: "column",
              paddingBottom: SAFE_AREA_BOTTOM,
            },
          },
        }}
      >
        <Box
          aria-hidden="true"
          sx={{ width: 40, height: 4, borderRadius: 1, bgcolor: "divider", mx: "auto", mt: 1, flexShrink: 0 }}
        />
        <Stack
          direction="row"
          sx={{ alignItems: "center", justifyContent: "space-between", px: 2, pt: 1, pb: 0.5, flexShrink: 0 }}
        >
          <Box sx={{ minWidth: 0 }}>
            <Typography variant="caption" color="text.secondary" sx={{ display: "block" }}>
              {breadcrumb}
            </Typography>
            <Typography id={titleId} variant="h6" component="h2">
              {title}
            </Typography>
          </Box>
          <Stack direction="row" spacing={0.5} sx={{ flexShrink: 0 }}>
            {mode === "edit" && rowActions.length > 0 ? (
              <IconButton
                aria-label={t("common:actions.moreActions")}
                onClick={(event) => setMenuAnchorEl(event.currentTarget)}
              >
                <MoreVertIcon />
              </IconButton>
            ) : null}
            <IconButton aria-label={t("common:actions.close")} onClick={requestClose}>
              <CloseIcon />
            </IconButton>
          </Stack>
        </Stack>

        <Box sx={{ px: 2, pb: 2, overflowY: "auto", flex: "1 1 auto", minHeight: 0 }}>
          <Stack spacing={2} sx={{ mt: 1 }}>
            {fieldErrors.general ? <Alert severity="error">{fieldErrors.general}</Alert> : null}
            {notice ? <Alert severity="info">{notice}</Alert> : null}

            <TextField
              fullWidth
              label={t("hierarchy:columns.name")}
              value={values.name}
              onChange={(event) => setValues((prev) => ({ ...prev, name: event.target.value }))}
              error={Boolean(fieldErrors.name)}
              helperText={fieldErrors.name}
              autoFocus={mode === "create"}
            />

            <Stack direction="row" spacing={2}>
              <TextField
                sx={{ flex: 1 }}
                label={t("hierarchy:columns.length", { unit: measurements.unit("length") })}
                value={values.length}
                onChange={(event) => setValues((prev) => ({ ...prev, length: event.target.value }))}
                error={Boolean(fieldErrors.length)}
                helperText={fieldErrors.length}
                slotProps={{ htmlInput: { inputMode: "decimal" } }}
              />
              <TextField
                sx={{ flex: 1 }}
                label={t("hierarchy:columns.width", { unit: measurements.unit("length") })}
                value={values.width}
                onChange={(event) => setValues((prev) => ({ ...prev, width: event.target.value }))}
                error={Boolean(fieldErrors.width)}
                helperText={fieldErrors.width}
                slotProps={{ htmlInput: { inputMode: "decimal" } }}
              />
            </Stack>
            <Typography variant="body2" color={fieldErrors.area ? "error" : "text.secondary"}>
              {t("hierarchy:mobile.sheet.calculatedArea")}:{" "}
              {liveArea !== undefined
                ? `${measurements.input(liveArea, "area")} ${measurements.unit("area")}`
                : "—"}
            </Typography>
            {fieldErrors.area ? (
              <Typography variant="body2" color="error">{fieldErrors.area}</Typography>
            ) : null}

            <TextField
              fullWidth
              multiline
              minRows={3}
              label={t("hierarchy:columns.notes")}
              value={values.notes}
              onChange={(event) => setValues((prev) => ({ ...prev, notes: event.target.value }))}
            />
          </Stack>
        </Box>

        <Box sx={{ px: 2, py: 1.5, borderTop: "1px solid", borderColor: "divider", flexShrink: 0 }}>
          <Stack direction="row" spacing={1.5}>
            <Button variant="outlined" fullWidth onClick={requestClose} disabled={saving}>
              {t("common:actions.cancel")}
            </Button>
            <Button variant="contained" fullWidth onClick={() => void handleSave()} disabled={saving}>
              {t("common:actions.save")}
            </Button>
          </Stack>
        </Box>
      </SwipeableDrawer>

      <CustomContextMenu
        open={menuAnchorEl !== null}
        onClose={() => setMenuAnchorEl(null)}
        anchorEl={menuAnchorEl ?? undefined}
        keyboardNavigation
      >
        {renderGroupedContextMenuActions(rowActions, (action) => (
          <ContextMenuActionItem
            key={action.id}
            label={action.label}
            icon={action.icon}
            color={action.color === "error" ? "error" : undefined}
            emphasized={action.emphasized}
            renderPlainWhenUnadorned
            onClick={() => {
              setMenuAnchorEl(null);
              runAction(action);
            }}
          />
        ))}
      </CustomContextMenu>

      <ConfirmationDialog
        open={confirmDiscardOpen}
        title={t("hierarchy:mobile.sheet.discardTitle")}
        message={t("hierarchy:mobile.sheet.discardMessage")}
        cancelLabel={t("hierarchy:mobile.sheet.discardKeep")}
        confirmLabel={t("hierarchy:mobile.sheet.discardConfirm")}
        onCancel={handleDiscardKeep}
        onConfirm={handleDiscardConfirm}
        cancelButtonProps={{ variant: "contained" }}
        confirmButtonProps={{ color: "error" }}
        disableBackdropClose
      />
    </>
  );
}
