import { Button } from "@mui/material";

import { useTranslation } from "../../i18n";

interface DateMoveActionProps {
  onClick: () => void;
}

/** The alert button that moves a typed date to the other side of plan and actual. */
function DateMoveAction({ onClick, label, testId }: DateMoveActionProps & { label: string; testId: string }) {
  return (
    <Button
      type="button"
      color="error"
      size="small"
      variant="contained"
      data-grid-view-control=""
      data-testid={testId}
      onClick={onClick}
      sx={{
        maxWidth: "100%",
        whiteSpace: "normal",
        textAlign: "center",
        lineHeight: 1.25,
        minHeight: 32,
        px: 1.25,
        py: 0.5,
        "@media (pointer: coarse)": { minHeight: 40, px: 1.5, py: 0.75 },
      }}
    >
      {label}
    </Button>
  );
}

/**
 * Alert action that takes a planned start the season rejects over as the
 * recorded (actual) date, so a planting that already exists can be entered
 * without a fictional planned date (#2772).
 */
export function RecordPlannedStartAction({ onClick }: DateMoveActionProps) {
  const { t } = useTranslation("plantingPlans");
  return (
    <DateMoveAction onClick={onClick} testId="planting-plan-record-planned-start"
      label={t("plantingPlans:actualDates.recordPlannedStart")} />
  );
}

/** The reverse: an actual date still in the future becomes the planned one (#3205). */
export function UseAsPlannedDateAction({ onClick }: DateMoveActionProps) {
  const { t } = useTranslation("plantingPlans");
  return (
    <DateMoveAction onClick={onClick} testId="planting-plan-use-as-planned-date"
      label={t("plantingPlans:actualDates.useAsPlannedDate")} />
  );
}
