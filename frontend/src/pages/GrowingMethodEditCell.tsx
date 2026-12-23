import { MenuItem, TextField } from "@mui/material";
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
}

/** The growing-method editor of the planting-plan table; blank chooses no method. */
export function GrowingMethodEditCell({ id, field, value, hasFocus, api, getOptions }: GrowingMethodEditCellProps) {
  const cellError = useGridEditCellError(id, field);
  const options = getOptions(api.getRowWithUpdatedValues(id, field) as PlantingPlanRow);
  const selectedId = toGrowingMethodId(value as number | string | null);
  const selectedValue: number | "" = options.some((option) => option.value === selectedId) ? selectedId ?? "" : "";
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
        },
      }}
      sx={{
        "& .MuiSelect-select": { minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
      }}
      onChange={async (event) => {
        await api.setEditCellValue({ id, field, value: event.target.value });
      }}
    >
      {options.map((option) => (
        <MenuItem key={option.value} value={option.value}>{option.label}</MenuItem>
      ))}
    </TextField>
  );
}
