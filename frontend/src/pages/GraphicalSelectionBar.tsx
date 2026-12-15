import type { ReactNode } from 'react';
import { Button, Paper, Stack, Typography } from '@mui/material';
import CloseIcon from '@mui/icons-material/Close';
import DeleteOutlineIcon from '@mui/icons-material/DeleteOutlineOutlined';
import { DisabledActionTooltip } from '../components/DisabledActionTooltip';
import { useTranslation } from '../i18n';
import { formatLocalizedNumber, getActiveFormattingLocale } from '../utils/numberLocalization';

/** Texts of a selection; each prefix holds label, count, hint, remove and clear. */
export type GraphicalSelectionTexts = 'individualPlants.selection' | 'graphical.areaSelection';

/**
 * Compact on-canvas controls for a multi-selection of individual plants (#1727)
 * or of growing areas of one kind (#1637).
 */
export function GraphicalSelectionBar({
  count, onRemove, removeDisabledReason, onClear, texts, testId, history, extraAction, inline = false,
}: {
  count: number;
  /** In the sidebar (#1993) instead of floating over the canvas. */
  inline?: boolean;
  history?: ReactNode;
  extraAction?: ReactNode;
  /** Absent for read-only access. */
  onRemove?: () => void;
  /** When set, disables the Remove action and explains why in a tooltip. */
  removeDisabledReason?: string;
  onClear: () => void;
  texts: GraphicalSelectionTexts;
  testId: string;
}) {
  const { t } = useTranslation('fields');
  const formatted = formatLocalizedNumber(count, getActiveFormattingLocale(), { maximumFractionDigits: 0 });
  const label = t(`${texts}.label`);
  const removeDisabled = !count || Boolean(removeDisabledReason);
  return (
    <Paper component="section" aria-label={label} data-graphical-annotation-obstacle data-testid={testId}
      elevation={inline ? 0 : 3} onKeyDown={event => {
        if (event.key !== 'Delete' || event.repeat || removeDisabled || !onRemove) return;
        event.preventDefault();
        onRemove();
      }}
      sx={inline ? { px: 1.5, py: 0.5, borderBottom: '1px solid', borderColor: 'divider', borderRadius: 0 }
        : { position: 'absolute', zIndex: 2, top: 12, left: 12, maxWidth: 'calc(100% - 88px)', px: 1.5, py: 0.5 }}>
      <Stack direction="row" useFlexGap sx={{ alignItems: 'center', flexWrap: 'wrap', columnGap: 1 }}>
        <Typography role="status" variant="body2" sx={{ fontWeight: 600 }}>
          {count ? t(`${texts}.count`, { count, formatted }) : t(`${texts}.hint`)}
        </Typography>
        {history}
        {extraAction}
        {onRemove && (
          <DisabledActionTooltip title={removeDisabledReason ?? ''} disableInteractive placement="top">
            <Button size="small" color="error" startIcon={<DeleteOutlineIcon fontSize="small" />} disabled={removeDisabled}
              aria-keyshortcuts="Delete" onClick={onRemove} sx={{ minHeight: 44 }}>
              {t(`${texts}.remove`)}
            </Button>
          </DisabledActionTooltip>
        )}
        <Button size="small" startIcon={<CloseIcon fontSize="small" />} aria-keyshortcuts="Escape" onClick={onClear}
          sx={{ minHeight: 44 }}>
          {t(`${texts}.clear`)}
        </Button>
      </Stack>
    </Paper>
  );
}
