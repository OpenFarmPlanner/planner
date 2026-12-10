import FilterListIcon from '@mui/icons-material/FilterList';
import { Button } from '@mui/material';
import type { SxProps, Theme } from '@mui/material/styles';

export interface CompactFilterButtonProps {
  label: string;
  activeCount: number;
  open: boolean;
  controlsId: string;
  onClick: () => void;
  sx?: SxProps<Theme>;
}

/**
 * Compact mobile filter button showing active data-filter state and count,
 * sized for a 44 px touch target on single-row narrow toolbars.
 */
export function CompactFilterButton({
  label,
  activeCount,
  open,
  controlsId,
  onClick,
  sx,
}: CompactFilterButtonProps) {
  const hasFilters = activeCount > 0;

  return (
    <Button
      size="small"
      variant="outlined"
      color="inherit"
      startIcon={<FilterListIcon fontSize="small" />}
      aria-haspopup="dialog"
      aria-expanded={open}
      aria-controls={open ? controlsId : undefined}
      onClick={onClick}
      sx={[
        {
          minHeight: 44,
          minWidth: 0,
          px: 1.25,
          textTransform: 'none',
          whiteSpace: 'nowrap',
          flexShrink: 0,
          borderColor: hasFilters ? 'primary.main' : 'divider',
          bgcolor: hasFilters ? 'primary.main' : 'background.paper',
          color: hasFilters ? 'primary.contrastText' : 'text.primary',
          '&:hover': {
            borderColor: hasFilters ? 'primary.dark' : 'text.secondary',
            bgcolor: hasFilters ? 'primary.dark' : 'action.hover',
          },
        },
        ...(Array.isArray(sx) ? sx : sx ? [sx] : []),
      ]}
    >
      {label}
    </Button>
  );
}
