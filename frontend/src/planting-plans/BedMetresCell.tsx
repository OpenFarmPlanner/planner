import { Box, Typography } from '@mui/material';
import { useGridApiContext, useGridSelector, type GridRenderEditCellParams } from '@mui/x-data-grid';
import { AreaM2EditCell } from '../components/data-grid/AreaM2EditCell';
import { selectEditingRow } from '../components/data-grid/selectEditingRow';
import { cellHintUnderlineSx } from '../components/data-grid/styles';
import { AppTooltip } from '../components/AppTooltip';
import { isIndividualPlacement } from '../pages/individualPlantGeometry';
import type { PlantingPlanRow } from '../pages/plantingPlansUtils';
import type { UnitSystem } from '../utils/measurementConversion';
import type { BedMetresWidth } from './bedMetres';

/** A bed-metres value whose width needs explaining: assumed, or not known. */
export function BedMetresHint({ title, value, hasFocus }: { title: string; value: string; hasFocus: boolean }) {
  return (
    <AppTooltip title={title} describeChild explanatory cellHasFocus={hasFocus}>
      <Typography component="span" variant="inherit" noWrap tabIndex={hasFocus ? 0 : -1}
        data-testid="cell-hint" sx={cellHintUnderlineSx}>
        {value}
      </Typography>
    </AppTooltip>
  );
}

interface BedMetresEditCellProps extends GridRenderEditCellParams<PlantingPlanRow> {
  getWidth: (row: PlantingPlanRow) => BedMetresWidth;
  getMetres: (row: PlantingPlanRow) => number | null;
  getHint: (width: BedMetresWidth) => string;
  locale: string;
  system: UnitSystem;
  onTyped: (value: string | number) => void;
}

/**
 * The bed-metres editor of an open plan row. Other cells decide its width (bed,
 * planting date) and its value (area), so it follows the edited row itself.
 */
export function BedMetresEditCell({ getWidth, getMetres, getHint, locale, system, onTyped, ...params }: BedMetresEditCellProps) {
  const api = useGridApiContext();
  useGridSelector(api, selectEditingRow, params.id);
  const row = api.current.getRowWithUpdatedValues(params.id, params.field) as PlantingPlanRow;
  if (isIndividualPlacement(row)) return null;
  const width = getWidth(row);
  if (width.kind === 'unavailable') {
    // An edit cell has no padding of its own; inset like the read-only cells beside it.
    return (
      <Box sx={{ px: 1.25, minWidth: 0 }}>
        <BedMetresHint title={getHint(width)} value="—" hasFocus={params.hasFocus} />
      </Box>
    );
  }
  return (
    <AreaM2EditCell
      {...params}
      value={params.hasFocus ? params.value : getMetres(row)}
      fallbackValue={null}
      locale={locale}
      kind="length"
      system={system}
      maxKeyword=""
      maxPlaceholder=""
      onLastEditedFieldChange={(_field, value) => onTyped(value)}
    />
  );
}
