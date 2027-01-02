import { useRef } from "react";
import CalendarTodayIcon from "@mui/icons-material/CalendarToday";
import { Box, Button, IconButton, InputAdornment, TextField } from "@mui/material";
import { useTranslation } from "react-i18next";
import { formatEditableDate, getDatePlaceholder, parseEditableDateText, toIsoDateString } from "../data-grid/dateEditCellUtils";
import { compactFieldSx } from "../forms/formLayout";

interface HarvestStartFieldProps {
  value: string;
  onChange: (value: string) => void;
  /** Why the date cannot be entered; null when it can. */
  disabledReason: string | null;
  error?: string;
  /** Offered for a fixed date, and to take that back again (#3371). */
  release?: { released: boolean; onToggle: () => void };
}

/** The start of the harvest in the plan form; the planting date follows from it (#3212). */
export function HarvestStartField({ value, onChange, disabledReason, error, release }: HarvestStartFieldProps) {
  const { t, i18n } = useTranslation(["plantingPlans", "common"]);
  const language = i18n.resolvedLanguage ?? i18n.language;
  const pickerRef = useRef<HTMLInputElement | null>(null);
  const disabled = disabledReason !== null;
  const openPicker = (): void => {
    const picker = pickerRef.current;
    if (typeof picker?.showPicker === "function") picker.showPicker();
    else picker?.click();
  };

  return (
    <Box sx={compactFieldSx}>
      <TextField
        fullWidth
        type="text"
        label={t("plantingPlans:columns.harvestStartDate")}
        placeholder={getDatePlaceholder(t("common:dateFormatPlaceholder"), language)}
        value={value}
        disabled={disabled}
        error={Boolean(error)}
        helperText={error ?? disabledReason ?? undefined}
        onChange={(event) => onChange(event.target.value)}
        slotProps={{
          htmlInput: { inputMode: "numeric" },
          inputLabel: { shrink: true },
          input: {
            endAdornment: (
              <InputAdornment position="end">
                <IconButton
                  type="button"
                  aria-label={t("plantingPlans:dateEditor.openCalendar")}
                  size="medium"
                  sx={{ width: 44, height: 44 }}
                  onClick={openPicker}
                  disabled={disabled}
                >
                  <CalendarTodayIcon fontSize="small" />
                </IconButton>
              </InputAdornment>
            ),
          },
        }}
      />
      <input
        ref={pickerRef}
        type="date"
        aria-hidden="true"
        tabIndex={-1}
        value={toIsoDateString(parseEditableDateText(value, language)) ?? ""}
        onChange={(event) => onChange(
          formatEditableDate(event.target.value ? new Date(`${event.target.value}T00:00:00`) : null, language),
        )}
        style={{ position: "absolute", width: 1, height: 1, opacity: 0, pointerEvents: "none" }}
      />
      {release && (
        // One button for both, so the keyboard focus stays on it.
        <Button type="button" onClick={release.onToggle} sx={{ minHeight: 44, px: 1 }}>
          {release.released ? t("common:actions.undo") : t("plantingPlans:plannedHarvest.recalculate")}
        </Button>
      )}
    </Box>
  );
}
