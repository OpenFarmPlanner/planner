import type { ReactNode } from 'react';
import CloseIcon from '@mui/icons-material/Close';
import { Box, Checkbox, IconButton, Stack, Typography } from '@mui/material';
import { alpha } from '@mui/material/styles';
import { AppTooltip } from '../components/AppTooltip';
import { useTranslation } from '../i18n';
import { selectionBarIconButtonSx, SELECTION_BAR_ROW_HEIGHT } from './cropSelectionActionBarStyles';

interface CropSelectionActionBarProps {
  id: string;
  selectedCount: number;
  /** Visible rows the select-all checkbox selects or clears. */
  visibleCount: number;
  selectedVisibleCount: number;
  toggleDisabled?: boolean;
  onToggleVisible: (select: boolean) => void;
  onCancel: () => void;
  /** Icon actions between the count and the close button. */
  actions?: ReactNode;
  primaryAction: ReactNode;
}

/**
 * The two fixed rows of a crop multi-selection: selection status with
 * select-all, secondary icon actions and close; below it the main action.
 * Shared by My crops (sidebar and mobile picker) and the crop library import.
 */
export function CropSelectionActionBar({
  id,
  selectedCount,
  visibleCount,
  selectedVisibleCount,
  toggleDisabled,
  onToggleVisible,
  onCancel,
  actions,
  primaryAction,
}: CropSelectionActionBarProps) {
  const { t } = useTranslation('crops');
  const allVisible = visibleCount > 0 && selectedVisibleCount === visibleCount;
  const someVisible = selectedVisibleCount > 0 && !allVisible;
  const toggleLabel = t(
    allVisible ? 'library.batchImport.clearVisible' : 'library.batchImport.selectVisible',
    { count: visibleCount },
  );
  const cancelLabel = t('library.batchImport.cancelSelection');
  return (
    <Box
      id={id}
      data-testid="crop-selection-action-bar"
      sx={{
        flexShrink: 0,
        px: { xs: 0.5, lg: 0.75 },
        pb: 0.5,
        bgcolor: (theme) => alpha(theme.palette.primary.main, 0.08),
        borderBottom: 1,
        borderColor: 'divider',
      }}
    >
      <Stack direction="row" sx={{ alignItems: 'center', minWidth: 0, height: SELECTION_BAR_ROW_HEIGHT }}>
        <Checkbox
          size="small"
          checked={allVisible}
          indeterminate={someVisible}
          disabled={toggleDisabled || visibleCount === 0}
          onChange={() => onToggleVisible(!allVisible)}
          slotProps={{ input: {
            'aria-label': toggleLabel,
            'aria-checked': someVisible ? 'mixed' : undefined,
          } }}
          sx={selectionBarIconButtonSx}
        />
        <Typography variant="body2" role="status" noWrap sx={{ flex: 1, minWidth: 0 }}>
          {t('library.batchImport.selectedCount', { count: selectedCount })}
        </Typography>
        {actions}
        <AppTooltip title={cancelLabel}>
          <IconButton aria-label={cancelLabel} onClick={onCancel} sx={selectionBarIconButtonSx}>
            <CloseIcon fontSize="small" />
          </IconButton>
        </AppTooltip>
      </Stack>
      <Box sx={{ display: 'flex', alignItems: 'center', minWidth: 0, height: SELECTION_BAR_ROW_HEIGHT, pl: 0.5 }}>
        {primaryAction}
      </Box>
    </Box>
  );
}
