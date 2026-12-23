import { Box, MenuItem, TextField } from "@mui/material";
import type { GridRenderEditCellParams } from "@mui/x-data-grid";
import { useSingleSelectEditCell } from "../components/data-grid/useSingleSelectEditCell";
import { useGridEditCellError } from "../components/data-grid/GridEditErrorContext";
import { toGrowingMethodId } from "../planting-plans/planGrowingMethod";
import type { PlantingPlanRow } from "./plantingPlansUtils";

export interface GrowingMethodOption {
  value: number | "";
  label: string;
}

interface GrowingMethodEditCellProps extends GridRenderEditCellParams<PlantingPlanRow> {
  /** The options of the row as currently edited, so a crop chosen in the same edit counts (#2912). */
  getOptions: (row: PlantingPlanRow) => GrowingMethodOption[];
  /** Runs after a choice, so dependent cells of the edited row can follow it. */
  onValueChosen?: () => Promise<void> | void;
}

/** The growing-method editor of the planting-plan table; blank chooses no method. */
export function GrowingMethodEditCell({
  id, field, value, hasFocus, api, getOptions, onValueChosen,
}: GrowingMethodEditCellProps) {
  const cellError = useGridEditCellError(id, field);
  const options = getOptions(api.getRowWithUpdatedValues(id, field) as PlantingPlanRow);
  const selectedId = toGrowingMethodId(value as number | string | null);
  const selectedOption = options.find((option) => option.value === (selectedId ?? ""));
  const selectedValue: number | "" = selectedOption?.value ?? "";
  const { open, handleOpen, handleClose, handleSelectKeyDown, handleMenuKeyDown } =
    useSingleSelectEditCell<number | "">({ id, field, api, options, typeaheadValue: selectedValue });

  return (
    <TextField
      select
      fullWidth
      size="small"
      error={Boolean(cellError.errorMessage)}
      autoFocus={hasFocus}
      value={selectedValue}
      slotProps={{
        htmlInput: { tabIndex: hasFocus ? 0 : -1 },
        select: {
          displayEmpty: true,
          open,
          onClose: handleClose,
          onOpen: handleOpen,
          onKeyDown: handleSelectKeyDown,
          "aria-invalid": cellError.errorMessage ? true : undefined,
          "aria-describedby": cellError.alertId,
          MenuProps: { slotProps: { list: { onKeyDown: handleMenuKeyDown } } },
          // The grid lays the select out as flex, so a long name needs its own
          // block to end in an ellipsis instead of running under the arrow.
          renderValue: () => (
            <Box
              component="span"
              sx={{ display: "block", minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}
            >
              {selectedOption?.label ?? ""}
            </Box>
          ),
        },
      }}
      sx={{
        "& .MuiSelect-select": { minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
      }}
      onChange={async (event) => {
        await api.setEditCellValue({ id, field, value: event.target.value });
        await onValueChosen?.();
      }}
    >
      {options.map((option) => (
        <MenuItem key={option.value} value={option.value}>{option.label}</MenuItem>
      ))}
    </TextField>
  );
}
