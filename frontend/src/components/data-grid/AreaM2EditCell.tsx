/**
 * Edit cell for area_m2 field in PlantingPlans grid.
 *
 * Provides a numeric input for area editing with optional normalization on blur.
 * Also edits bed metres, with `kind="length"`.
 */

import { memo, useCallback, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { TextField } from '@mui/material';
import { useGridApiContext } from '@mui/x-data-grid';
import type { GridRenderEditCellParams } from '@mui/x-data-grid';
import { getInitialInputValue } from './areaM2EditCellValue';
import { useEditCellNavigation } from './EditCellNavigationContext';
import { useEditCellAutoFocus } from './useEditCellAutoFocus';
import { forwardEditCellTabNavigation, useEditCellTabNavigation } from './useEditCellTabNavigation';
import { useGridEditCellError } from './GridEditErrorContext';
import { editedMeasurement, type MeasurementKind, type UnitSystem } from '../../utils/measurementConversion';
import { parseLocalizedNumber } from '../../utils/numberLocalization';

export interface AreaM2EditCellProps extends GridRenderEditCellParams {
  /** `value` is the typed text, or the metric number it means in a project with US customary units. */
  onLastEditedFieldChange: (field: 'area_m2', value: string | number) => void;
  fallbackValue?: number | null;
  locale: string;
  kind?: MeasurementKind;
  system?: UnitSystem;
  maxKeyword: string;
  maxPlaceholder: string;
}

function AreaM2EditCellComponent(props: AreaM2EditCellProps) {
  const {
    id,
    value,
    field,
    hasFocus,
    onLastEditedFieldChange,
    fallbackValue,
    locale,
    kind = 'area',
    system = 'metric',
    maxPlaceholder,
  } = props;
  const apiRef = useGridApiContext();
  const editCellNavigation = useEditCellNavigation();
  const cellError = useGridEditCellError(id, field);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [inputValue, setInputValue] = useState<string>(
    () => getInitialInputValue(value, fallbackValue, locale, kind, system)
  );
  const calculatedValue = getInitialInputValue(value, fallbackValue, locale, kind, system);
  const displayedInputValue = hasFocus ? inputValue : calculatedValue;
  // A value calculated while the cell was elsewhere is what focusing it shows (#3227).
  if (!hasFocus && inputValue !== calculatedValue) setInputValue(calculatedValue);
  // The metric value behind the shown text; typing that text again restores it.
  const calculatedNumber = typeof value === 'number' ? value : fallbackValue ?? null;
  const [shownNumber, setShownNumber] = useState(calculatedNumber);
  if (!hasFocus && shownNumber !== calculatedNumber && !Number.isNaN(calculatedNumber)) setShownNumber(calculatedNumber);

  const selectAll = useCallback((input: HTMLInputElement): void => {
    input.select();
  }, []);
  useEditCellAutoFocus(hasFocus, inputRef, selectAll);

  useEditCellTabNavigation(inputRef, editCellNavigation, id, field);

  const applyValue = async (nextValue: string | number): Promise<void> => {
    // Awaited before notifying the caller: a coupled-field live-update
    // started concurrently with this field's own setEditCellValue can lose
    // the race and get overwritten by it, since both read/clone the row's
    // edit-state snapshot independently (see docs/datagrid-architecture.md's
    // lastEditedDateFieldRef note on the same hazard).
    await apiRef.current.setEditCellValue({
      id,
      field,
      value: nextValue,
    });
    onLastEditedFieldChange('area_m2', nextValue);
  };

  const handleChange = async (e: React.ChangeEvent<HTMLInputElement>): Promise<void> => {
    const val = e.target.value;
    setInputValue(val);
    // The row holds metric numbers; only a text that is no number stays as typed ("max").
    const entered = system === 'metric' ? null : parseLocalizedNumber(val, locale);
    await applyValue(entered === null ? val : editedMeasurement(entered, shownNumber, kind, system));
  };

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>): void => {
    forwardEditCellTabNavigation(event, editCellNavigation, id, field);
  };

  return (
    <TextField
      type="text"
      inputMode="decimal"
      inputRef={inputRef}
      error={Boolean(cellError.errorMessage)}
      value={displayedInputValue}
      onChange={handleChange}
      onKeyDown={handleKeyDown}
      size="small"
      fullWidth
      placeholder={maxPlaceholder}
      slotProps={{
        htmlInput: {
          min: 0,
          step: 0.01,
          tabIndex: 0,
          'aria-invalid': cellError.errorMessage ? true : undefined,
          'aria-describedby': cellError.alertId,
        },
      }}
      sx={{
        minWidth: 96,
        flex: 1,
        '& .MuiInputBase-root': {
          height: '100%',
          outline: 'none',
          boxShadow: 'none',
        },
        '& .MuiOutlinedInput-notchedOutline': {
          border: 0,
        },
        '& .MuiOutlinedInput-root:hover .MuiOutlinedInput-notchedOutline': {
          border: 0,
        },
        '& .MuiOutlinedInput-root.Mui-focused .MuiOutlinedInput-notchedOutline': {
          border: 0,
        },
      }}
    />
  );
}

export const AreaM2EditCell = memo(AreaM2EditCellComponent, (previous, next) => (
  previous.id === next.id
  && previous.field === next.field
  && previous.value === next.value
  && previous.hasFocus === next.hasFocus
  && previous.fallbackValue === next.fallbackValue
  && previous.locale === next.locale
  && previous.kind === next.kind
  && previous.system === next.system
  && previous.maxKeyword === next.maxKeyword
  && previous.maxPlaceholder === next.maxPlaceholder
));
