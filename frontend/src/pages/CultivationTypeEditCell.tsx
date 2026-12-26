import { Box, MenuItem, TextField } from "@mui/material";
import type { GridRenderEditCellParams } from "@mui/x-data-grid";
import { useSingleSelectEditCell } from "../components/data-grid/useSingleSelectEditCell";
import { useGridEditCellError } from "../components/data-grid/GridEditErrorContext";
import { parsePlanCultivationValue, type PlanCultivationOption } from "../planting-plans/planGrowingMethod";
import type { PlantingPlanRow } from "./plantingPlansUtils";

interface CultivationTypeEditCellProps extends GridRenderEditCellParams<PlantingPlanRow> {
  /** The options of the row as currently edited, so a crop chosen in the same edit counts (#2912). */
  getOptions: (row: PlantingPlanRow) => PlanCultivationOption[];
  placeholder: string;
}

/** The planting-plan table's cultivation type with the crop's growing methods, as one choice. */
export function CultivationTypeEditCell({
  id,
  field,
  value,
  hasFocus,
  api,
  getOptions,
  placeholder,
}: CultivationTypeEditCellProps) {
  const cellError = useGridEditCellError(id, field);
  const options = getOptions(api.getRowWithUpdatedValues(id, field) as PlantingPlanRow);
  // A method the crop no longer offers falls back to its cultivation type, as on save.
  const selectedOption = options.find((option) => option.value === value)
    ?? options.find((option) => option.value === parsePlanCultivationValue(value).cultivationType);
  const selectedValue = selectedOption?.value ?? "";
  const { open, handleOpen, handleClose, handleSelectKeyDown, handleMenuKeyDown } =
    useSingleSelectEditCell<string>({
      id,
      field,
      api,
      options,
      typeaheadValue: selectedValue,
    });

  return (
    <TextField
      select
      fullWidth
      size="small"
      error={Boolean(cellError.errorMessage)}
      autoFocus={hasFocus}
      value={selectedValue}
      slotProps={{
        htmlInput: {
          tabIndex: hasFocus ? 0 : -1,
        },
        select: {
          displayEmpty: true,
          open,
          onClose: handleClose,
          onOpen: handleOpen,
          onKeyDown: handleSelectKeyDown,
          "aria-invalid": cellError.errorMessage ? true : undefined,
          "aria-describedby": cellError.alertId,
          MenuProps: {
            slotProps: {
              list: {
                onKeyDown: handleMenuKeyDown,
              },
            },
          },
          // The closed select sits in the narrow table column and shows the
          // short label; the menu lists the full labels and may be wider.
          // The grid lays the select out as flex, so a long text needs its own
          // block to end in an ellipsis instead of running under the arrow.
          renderValue: () => (
            <Box
              component="span"
              sx={{
                display: "block",
                minWidth: 0,
                overflow: "hidden",
                color: selectedOption ? undefined : "text.disabled",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
              }}
            >
              {selectedOption?.shortLabel ?? placeholder}
            </Box>
          ),
        },
      }}
      sx={{
        "& .MuiSelect-select": {
          minWidth: 0,
          overflow: "hidden",
          textOverflow: "ellipsis",
          whiteSpace: "nowrap",
        },
      }}
      onChange={async (event) => {
        await api.setEditCellValue({
          id,
          field,
          value: event.target.value,
        });
      }}
    >
      {options.map((option) => (
        <MenuItem key={option.value} value={option.value}>
          {option.label}
        </MenuItem>
      ))}
    </TextField>
  );
}
