import {
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Stack,
  Typography,
} from "@mui/material";

import { useMeasurements } from "../../hooks/useMeasurements";
import { useTranslation } from "../../i18n";
import { formatPlanArea } from "../../pages/plantingPlansUtils";
import { areaValidationAcceptedArea, type AreaValidationDialogState } from "../../pages/useAreaValidationDialog";
import { formatCalendarDate } from '../../utils/dateFormat';

interface AreaValidationDialogProps {
  dialog: AreaValidationDialogState;
  onClose: () => void;
  onCommit: (dialog: AreaValidationDialogState) => Promise<void> | void;
}

/**
 * Presentational dialog explaining why a requested planting area was clamped
 * and offering to apply the bed/remaining area instead. State and the commit
 * handler live with its callers, the planting-plan table and the Crop Calendar
 * move (useCalendarMoveCapacity.ts); this component only renders.
 */
export function AreaValidationDialog({
  dialog,
  onClose,
  onCommit,
}: AreaValidationDialogProps) {
  const { t } = useTranslation(["plantingPlans", "common"]);
  const measurements = useMeasurements();
  const showRemainingArea = dialog.mode !== "bedLimit" && dialog.areaCapacityKnown !== false;
  const canApply = !dialog.reductionBlocker
    && (dialog.mode === "bedLimit" || (showRemainingArea && dialog.mode !== "noRemainingArea"));

  return (
    <Dialog
      open
      onClose={onClose}
      onKeyDownCapture={(event) => {
        if (event.key !== "Escape") {
          return;
        }
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }}
      fullWidth
      maxWidth="xs"
    >
      <DialogTitle>
        {dialog.mode === "bedLimit"
          ? t("plantingPlans:areaValidation.bedLimitTitle")
          : dialog.mode === "noRemainingArea"
            ? t("plantingPlans:areaValidation.noRemainingTitle")
            : t("plantingPlans:areaValidation.remainingLimitTitle")}
      </DialogTitle>
      <DialogContent>
        <Stack spacing={1}>
          {dialog.mode !== "bedLimit" && dialog.successionLimit ? (
            <Typography data-testid="area-validation-succession-limit">
              {t("plantingPlans:areaValidation.successionLimit", {
                count: dialog.successionLimit.min_days_after_harvest_start,
                crop: dialog.successionLimit.crop_label,
                date: formatCalendarDate(dialog.successionLimit.harvest_start_date),
              })}
            </Typography>
          ) : null}
          {showRemainingArea && (
            <Typography sx={{ whiteSpace: "nowrap" }}>{t("plantingPlans:areaValidation.availableArea", { area: formatPlanArea(dialog.availableArea, measurements) })}</Typography>
          )}
          {dialog.areaCapacityKnown === false && (
            <Typography>{t("plantingPlans:rotation.capacity.unknownIndividual")}</Typography>
          )}
          <Typography sx={{ whiteSpace: "nowrap" }}>{t("plantingPlans:areaValidation.bedArea", { area: formatPlanArea(dialog.bedArea, measurements) })}</Typography>
          {dialog.mode !== "bedLimit" && (
            <Typography sx={{ whiteSpace: "nowrap" }}>{t("plantingPlans:areaValidation.occupiedArea", { area: formatPlanArea(dialog.occupiedArea, measurements) })}</Typography>
          )}
          {dialog.mode !== "noRemainingArea" && (
            <Typography sx={{ whiteSpace: "nowrap" }}>{t("plantingPlans:areaValidation.requestedArea", { area: formatPlanArea(dialog.requestedArea, measurements) })}</Typography>
          )}
          {canApply && (
            <Typography sx={{ whiteSpace: "nowrap", fontWeight: 700 }}>
              {t("plantingPlans:areaValidation.acceptedArea", {
                area: formatPlanArea(areaValidationAcceptedArea(dialog), measurements),
              })}
            </Typography>
          )}
          {dialog.reductionBlocker && (
            <Typography data-testid="area-validation-reduction-blocked">
              {t(`plantingPlans:areaValidation.reductionBlocked.${dialog.reductionBlocker}`)}
            </Typography>
          )}
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>{t("common:actions.cancel")}</Button>
        {canApply && (
          <Button
            variant="contained"
            color="success"
            onClick={async () => {
              await onCommit(dialog);
            }}
          >
            {dialog.mode === "bedLimit"
              ? t("plantingPlans:areaValidation.applyBedArea")
              : t("plantingPlans:areaValidation.applyRemainingArea")}
          </Button>
        )}
      </DialogActions>
    </Dialog>
  );
}
