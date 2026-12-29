/**
 * Edit cell for plants_count field in PlantingPlans grid.
 * 
 * Keeps raw input text during editing and lets the save flow normalize it.
 */

import { useCallback, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { TextField } from '@mui/material';
import { useGridApiContext } from '@mui/x-data-grid';
import type { GridRenderEditCellParams } from '@mui/x-data-grid';
import type { Crop } from '../../api/types';
import { useEditCellNavigation } from './EditCellNavigationContext';
import { useEditCellAutoFocus } from './useEditCellAutoFocus';
import { forwardEditCellTabNavigation, useEditCellTabNavigation } from './useEditCellTabNavigation';
import { useGridEditCellError } from './GridEditErrorContext';

export interface PlantsCountEditCellProps extends GridRenderEditCellParams {
  crops: Crop[];
  onLastEditedFieldChange: (field: 'plants_count', value: string) => void;
  placeholder?: string;
  allowText?: boolean;
}

export function PlantsCountEditCell(props: PlantsCountEditCellProps) {
  const { id, value, field, hasFocus, onLastEditedFieldChange, placeholder, allowText } = props;
  const apiRef = useGridApiContext();
  const editCellNavigation = useEditCellNavigation();
  const cellError = useGridEditCellError(id, field);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [inputValue, setInputValue] = useState<string>(
    typeof value === 'string' ? value : typeof value === 'number' && !isNaN(value) ? value.toString() : ''
  );
  const calculatedValue = typeof value === 'number' && !isNaN(value) ? value.toString()
    : typeof value === 'string' ? value : '';
  const displayedInputValue = hasFocus ? inputValue : calculatedValue;
  // A value calculated while the cell was elsewhere is what focusing it shows (#3227).
  if (!hasFocus && inputValue !== calculatedValue) setInputValue(calculatedValue);

  const selectAll = useCallback((input: HTMLInputElement): void => {
    input.select();
  }, []);
  useEditCellAutoFocus(hasFocus, inputRef, selectAll);

  useEditCellTabNavigation(inputRef, editCellNavigation, id, field);

  const handleChange = async (e: React.ChangeEvent<HTMLInputElement>): Promise<void> => {
    const val = e.target.value;
    setInputValue(val);
    // Awaited before notifying the caller: a coupled-field live-update
    // started concurrently with this field's own setEditCellValue can lose
    // the race and get overwritten by it, since both read/clone the row's
    // edit-state snapshot independently (see docs/datagrid-architecture.md's
    // lastEditedDateFieldRef note on the same hazard).
    await apiRef.current.setEditCellValue({
      id,
      field,
      value: val
    });

    onLastEditedFieldChange('plants_count', val);
  };

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>): void => {
    forwardEditCellTabNavigation(event, editCellNavigation, id, field);
  };
  
  return (
    <TextField
      type="text"
      inputMode={allowText ? 'text' : 'numeric'}
      inputRef={inputRef}
      error={Boolean(cellError.errorMessage)}
      value={displayedInputValue}
      onChange={handleChange}
      onKeyDown={handleKeyDown}
      placeholder={placeholder}
      slotProps={{
        htmlInput: {
          min: 0,
          step: 1,
          tabIndex: 0,
          'aria-invalid': cellError.errorMessage ? true : undefined,
          'aria-describedby': cellError.alertId,
        },
      }}
      size="small"
      fullWidth
      sx={{ '& .MuiInputBase-root': { height: '100%' } }}
    />
  );
}
