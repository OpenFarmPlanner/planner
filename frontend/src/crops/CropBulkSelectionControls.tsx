import type { ReactNode } from 'react';
import ArrowDownwardIcon from '@mui/icons-material/ArrowDownward';
import { Box, Button, Checkbox, Stack, Typography } from '@mui/material';
import type { Crop } from '../api/types';
import { DisabledActionTooltip } from '../components/DisabledActionTooltip';
import { useTranslation } from '../i18n';
import { formatLocalizedNumber, resolveLocaleFromLanguage } from '../utils/numberLocalization';
import { formatCropDisplayName } from './cropDisplay';
import type { ProjectCropSelection } from './useProjectCropSelection';

export const MAX_BULK_LIBRARY_UPDATE_CROPS = 500;
export const MAX_BULK_DELETE_CROPS = 5000;

export function CropBulkSelectionActions({ selection, visibleIds, onOpenPreview, onResetColors }: {
  selection: ProjectCropSelection;
  visibleIds: number[];
  onOpenPreview?: () => void;
  onResetColors?: () => void;
}) {
  const { t, i18n } = useTranslation('crops');
  if (!selection.selected) return null;
  const locale = resolveLocaleFromLanguage(i18n.resolvedLanguage ?? i18n.language);
  const selectableIds = selection.eligibleVisibleIds(visibleIds);
  const allVisible = selectableIds.length > 0 && selectableIds.every(id => selection.selected?.has(id));
  const eligibleCount = selection.eligibleLibraryUpdateCount;
  const overUpdateLimit = eligibleCount > MAX_BULK_LIBRARY_UPDATE_CROPS;
  const overDeleteLimit = selection.selected.size > MAX_BULK_DELETE_CROPS;
  const updateTooltip = eligibleCount === 0
    ? t('library.bulkUpdate.noEligibleTooltip')
    : overUpdateLimit
      ? t('library.bulkUpdate.errors.limit', {
        limit: formatLocalizedNumber(MAX_BULK_LIBRARY_UPDATE_CROPS, locale, { maximumFractionDigits: 0 }),
      })
      : '';
  const deleteTooltip = overDeleteLimit
    ? t('bulkDelete.errors.limit', {
      limit: formatLocalizedNumber(MAX_BULK_DELETE_CROPS, locale, { maximumFractionDigits: 0 }),
    })
    : '';
  return (
    <Stack id={selection.controlsId} direction="row" useFlexGap sx={{
      alignItems: 'center', flexWrap: 'wrap', columnGap: 0.5, rowGap: 0.5, px: 1, py: 0.5, flexShrink: 0,
    }}>
      <Typography variant="body2" role="status">
        {t('library.batchImport.selected', { count: selection.selected.size })}
      </Typography>
      <Button size="small" disabled={selectableIds.length === 0}
        onClick={() => selection.setSelected(selectableIds, !allVisible)}>
        {t(allVisible ? 'library.batchImport.clearVisible' : 'library.batchImport.selectVisible', { count: selectableIds.length })}
      </Button>
      <Button size="small" onClick={selection.cancel}>{t('library.batchImport.cancelSelection')}</Button>
      <DisabledActionTooltip
        title={updateTooltip}
        disableInteractive
        placement="top"
      >
        <Button
          size="small"
          color="info"
          variant="contained"
          startIcon={<ArrowDownwardIcon fontSize="small" />}
          disabled={eligibleCount === 0 || overUpdateLimit}
          data-testid="crop-bulk-library-update-action"
          onClick={() => {
            onOpenPreview?.();
            selection.openLibraryUpdate();
          }}
        >
          {t('library.bulkUpdate.action', { count: eligibleCount })}
        </Button>
      </DisabledActionTooltip>
      {onResetColors && selection.colorResetSelection.length > 0 ? (
        <Button size="small" onClick={() => {
          onOpenPreview?.();
          onResetColors();
        }}>{t('colorReset.action')}</Button>
      ) : null}
      <DisabledActionTooltip title={deleteTooltip} disableInteractive placement="top">
        <Button size="small" color="error" variant="contained" disabled={!selection.selected.size || overDeleteLimit}
          onClick={() => {
            onOpenPreview?.();
            selection.openSelected();
          }}>
          {t('common:actions.delete')}
        </Button>
      </DisabledActionTooltip>
    </Stack>
  );
}

export function CropBulkSelectionRow({ selection, crop, children }: {
  selection?: ProjectCropSelection;
  crop?: Crop | null;
  children: ReactNode;
}) {
  const { t } = useTranslation('crops');
  if (!selection?.selected) return children;
  const id = crop?.id;
  const mixed = id !== undefined && selection.isMixed(id);
  return (
    <Box component="li" sx={{
      display: 'flex', alignItems: 'center', minWidth: 0,
      '& > :last-child': { flex: 1, minWidth: 0 },
    }}>
      {crop && id !== undefined ? (
        <Checkbox
          size="small"
          checked={selection.selected.has(id)}
          indeterminate={mixed}
          slotProps={{ input: {
            'aria-label': t('library.batchImport.selectNamed', { name: formatCropDisplayName(crop) }),
            'aria-checked': mixed ? 'mixed' : undefined,
          } }}
          sx={{ width: 44, height: 44, flexShrink: 0 }}
          onChange={(_, checked) => selection.setCropSelected(id, checked)}
        />
      ) : <Box sx={{ width: 44, flexShrink: 0 }} />}
      {children}
    </Box>
  );
}
