import { Button } from "@mui/material";

import { useTranslation } from "../../i18n";

interface RecordPlannedStartActionProps {
  onClick: () => void;
}

/**
 * Alert action that takes a planned start the season rejects over as the
 * recorded (actual) date, so a planting that already exists can be entered
 * without a fictional planned date (#2772).
 */
export function RecordPlannedStartAction({ onClick }: RecordPlannedStartActionProps) {
  const { t } = useTranslation("plantingPlans");
  return (
    <Button
      type="button"
      color="error"
      size="small"
      variant="contained"
      data-grid-view-control=""
      data-testid="planting-plan-record-planned-start"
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
      {t("plantingPlans:actualDates.recordPlannedStart")}
    </Button>
  );
}
