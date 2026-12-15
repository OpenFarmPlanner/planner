import { useId, useState, type ReactNode } from 'react';
import ArrowDownwardIcon from '@mui/icons-material/ArrowDownward';
import DeleteOutlineIcon from '@mui/icons-material/DeleteOutlineOutlined';
import MoreVertIcon from '@mui/icons-material/MoreVert';
import PaletteOutlinedIcon from '@mui/icons-material/PaletteOutlined';
import { Box, Button, Checkbox, IconButton, ListItemIcon, ListItemText, Menu, MenuItem } from '@mui/material';
import type { Crop } from '../api/types';
import { AppTooltip } from '../components/AppTooltip';
import { DisabledActionTooltip, DisabledMenuItemTooltip } from '../components/DisabledActionTooltip';
import { useTranslation } from '../i18n';
import { formatLocalizedNumber, resolveLocaleFromLanguage } from '../utils/numberLocalization';
import { formatCropDisplayName } from './cropDisplay';
import { CropSelectionActionBar } from './CropSelectionActionBar';
import {
  selectionBarButtonLabelSx,
  selectionBarIconButtonSx,
  selectionBarPrimaryButtonSx,
} from './cropSelectionActionBarStyles';
import type { ProjectCropSelection } from './useProjectCropSelection';

export const MAX_BULK_LIBRARY_UPDATE_CROPS = 500;
export const MAX_BULK_DELETE_CROPS = 5000;

function CropBulkMoreActions({ colorResetCount, onResetColors }: {
  colorResetCount: number;
  onResetColors: () => void;
}) {
  const { t } = useTranslation(['crops', 'common']);
  const menuId = useId();
  const buttonId = useId();
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const label = t('common:actions.moreActions');
  return (
    <>
      <AppTooltip title={label}>
        <IconButton
          id={buttonId}
          aria-label={label}
          aria-haspopup="menu"
          aria-expanded={Boolean(anchor)}
          aria-controls={anchor ? menuId : undefined}
          onClick={(event) => setAnchor(event.currentTarget)}
          sx={selectionBarIconButtonSx}
        >
          <MoreVertIcon fontSize="small" />
        </IconButton>
      </AppTooltip>
      <Menu
        anchorEl={anchor}
        open={Boolean(anchor)}
        onClose={() => setAnchor(null)}
        slotProps={{ list: { id: menuId, 'aria-labelledby': buttonId } }}
      >
        <DisabledMenuItemTooltip title={colorResetCount === 0 ? t('colorReset.noneTooltip') : ''}>
          <MenuItem
            disabled={colorResetCount === 0}
            onClick={() => {
              setAnchor(null);
              onResetColors();
            }}
          >
            <ListItemIcon><PaletteOutlinedIcon fontSize="small" /></ListItemIcon>
            <ListItemText>{t('colorReset.action', { count: colorResetCount })}</ListItemText>
          </MenuItem>
        </DisabledMenuItemTooltip>
      </Menu>
    </>
  );
}

export function CropBulkSelectionActions({ selection, visibleIds, onOpenPreview, onResetColors }: {
  selection: ProjectCropSelection;
  visibleIds: number[];
  onOpenPreview?: () => void;
  onResetColors?: () => void;
}) {
  const { t, i18n } = useTranslation(['crops', 'common']);
  if (!selection.selected) return null;
  const selected = selection.selected;
  const locale = resolveLocaleFromLanguage(i18n.resolvedLanguage ?? i18n.language);
  const selectableIds = selection.eligibleVisibleIds(visibleIds);
  const selectedVisibleCount = selectableIds.filter(id => selected.has(id)).length;
  const eligibleCount = selection.eligibleLibraryUpdateCount;
  const overUpdateLimit = eligibleCount > MAX_BULK_LIBRARY_UPDATE_CROPS;
  const overDeleteLimit = selected.size > MAX_BULK_DELETE_CROPS;
  const updateTooltip = eligibleCount === 0
    ? t('library.bulkUpdate.noEligibleTooltip')
    : overUpdateLimit
      ? t('library.bulkUpdate.errors.limit', {
        limit: formatLocalizedNumber(MAX_BULK_LIBRARY_UPDATE_CROPS, locale, { maximumFractionDigits: 0 }),
      })
      : '';
  const deleteLabel = t('common:actions.delete');
  const deleteTooltip = overDeleteLimit
    ? t('bulkDelete.errors.limit', {
      limit: formatLocalizedNumber(MAX_BULK_DELETE_CROPS, locale, { maximumFractionDigits: 0 }),
    })
    : deleteLabel;
  const updateLabel = t('library.bulkUpdate.action', { count: eligibleCount });
  return (
    <CropSelectionActionBar
      id={selection.controlsId}
      selectedCount={selected.size}
      visibleCount={selectableIds.length}
      selectedVisibleCount={selectedVisibleCount}
      onToggleVisible={(select) => selection.setSelected(selectableIds, select)}
      onCancel={selection.cancel}
      actions={(
        <>
          <DisabledActionTooltip title={deleteTooltip}>
            <IconButton
              aria-label={deleteLabel}
              disabled={!selected.size || overDeleteLimit}
              onClick={() => {
                onOpenPreview?.();
                selection.openSelected();
              }}
              sx={selectionBarIconButtonSx}
            >
              <DeleteOutlineIcon fontSize="small" />
            </IconButton>
          </DisabledActionTooltip>
          <CropBulkMoreActions
            colorResetCount={onResetColors ? selection.colorResetSelection.length : 0}
            onResetColors={() => {
              onOpenPreview?.();
              onResetColors?.();
            }}
          />
        </>
      )}
      primaryAction={(
        <DisabledActionTooltip title={updateTooltip} disableInteractive placement="top" focusable>
          <Button
            size="small"
            color="info"
            variant="outlined"
            startIcon={<ArrowDownwardIcon fontSize="small" />}
            disabled={eligibleCount === 0 || overUpdateLimit}
            data-testid="crop-bulk-library-update-action"
            onClick={() => {
              onOpenPreview?.();
              selection.openLibraryUpdate();
            }}
            sx={selectionBarPrimaryButtonSx}
          >
            <Box component="span" sx={selectionBarButtonLabelSx}>{updateLabel}</Box>
          </Button>
        </DisabledActionTooltip>
      )}
    />
  );
}

export function CropBulkSelectionRow({ selection, crop, groupCropIds, groupLabel, children }: {
  selection?: ProjectCropSelection;
  crop?: Crop | null;
  /** Varieties of a Kultur row that has no general crop of its own. */
  groupCropIds?: readonly number[];
  groupLabel?: string;
  children: ReactNode;
}) {
  const { t } = useTranslation('crops');
  if (!selection?.selected) return children;
  const selected = selection.selected;
  const id = crop?.id;
  const groupIds = !crop && groupCropIds?.length ? groupCropIds : null;
  const groupSelectedCount = groupIds ? groupIds.filter(groupId => selected.has(groupId)).length : 0;
  const checked = id !== undefined
    ? selected.has(id)
    : groupIds !== null && groupSelectedCount === groupIds.length;
  const mixed = id !== undefined
    ? selection.isMixed(id)
    : groupSelectedCount > 0 && !checked;
  const name = crop ? formatCropDisplayName(crop) : groupLabel ?? '';
  return (
    <Box component="li" sx={{
      display: 'flex', alignItems: 'center', minWidth: 0,
      '& > :last-child': { flex: 1, minWidth: 0 },
    }}>
      {id !== undefined || groupIds ? (
        <Checkbox
          size="small"
          checked={checked}
          indeterminate={mixed}
          slotProps={{ input: {
            'aria-label': t('library.batchImport.selectNamed', { name }),
            'aria-checked': mixed ? 'mixed' : undefined,
          } }}
          sx={{ width: 44, height: 44, flexShrink: 0 }}
          onChange={(_, next) => {
            if (id !== undefined) selection.setCropSelected(id, next);
            else if (groupIds) selection.setSelected(groupIds, next);
          }}
        />
      ) : <Box sx={{ width: 44, flexShrink: 0 }} />}
      {children}
    </Box>
  );
}
