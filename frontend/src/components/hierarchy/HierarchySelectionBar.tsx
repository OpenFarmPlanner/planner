import CloseIcon from '@mui/icons-material/Close';
import DeleteOutlineIcon from '@mui/icons-material/DeleteOutlineOutlined';
import { Box, Button, IconButton, Typography } from '@mui/material';
import { alpha, type Theme } from '@mui/material/styles';
import { useTranslation } from '../../i18n';
import { formatLocalizedNumber, resolveLocaleFromLanguage } from '../../utils/numberLocalization';
import { AppTooltip } from '../AppTooltip';

interface HierarchySelectionBarProps {
  count: number;
  height: number;
  onRemove: () => void;
  onClear: () => void;
}

/** Lies over the table's header row, so that selecting does not move any row. */
export function HierarchySelectionBar({ count, height, onRemove, onClear }: HierarchySelectionBarProps) {
  const { t, i18n } = useTranslation('fields');
  const locale = resolveLocaleFromLanguage(i18n.resolvedLanguage ?? i18n.language);
  const clearLabel = t('graphical.areaSelection.clear');
  return (
    <Box
      role="toolbar"
      aria-label={t('graphical.areaSelection.label')}
      data-testid="hierarchy-selection-bar"
      sx={{
        position: 'absolute', top: 0, left: 0, right: 0, height, zIndex: 5,
        display: 'flex', alignItems: 'center', gap: 1, pl: 1.5, pr: 0.5,
        bgcolor: 'background.paper', borderBottom: 1, borderColor: 'divider',
        boxShadow: (theme: Theme) => `inset 0 0 0 999px ${alpha(theme.palette.primary.main, 0.08)}`,
      }}
    >
      <Typography role="status" variant="body2" noWrap sx={{ flex: 1, minWidth: 0, fontWeight: 600 }}>
        {t('graphical.areaSelection.count', { count, formatted: formatLocalizedNumber(count, locale) })}
      </Typography>
      <Button size="small" color="error" startIcon={<DeleteOutlineIcon />} onClick={onRemove} sx={{ flexShrink: 0 }}>
        {t('graphical.areaSelection.remove')}
      </Button>
      <AppTooltip title={clearLabel}>
        <IconButton size="small" aria-label={clearLabel} onClick={onClear} sx={{ flexShrink: 0 }}>
          <CloseIcon fontSize="small" />
        </IconButton>
      </AppTooltip>
    </Box>
  );
}
