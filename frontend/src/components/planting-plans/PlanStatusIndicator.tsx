import { useState, type ReactElement } from 'react';
import { ButtonBase } from '@mui/material';
import { AppTooltip } from '../AppTooltip';

/**
 * A small status icon beside a plan's crop whose description opens on hover,
 * focus or tap; the description is also its accessible name.
 */
export function PlanStatusIndicator({ icon, description, color = 'text.secondary', tabIndex = 0, compact = false }: {
  icon: ReactElement;
  description: string;
  color?: 'text.secondary' | 'warning.main';
  tabIndex?: number;
  compact?: boolean;
}) {
  const [open, setOpen] = useState(false);
  return (
    <AppTooltip
      title={description}
      open={open}
      onOpen={() => setOpen(true)}
      onClose={() => setOpen(false)}
      enterDelay={0}
      enterNextDelay={0}
      disableTouchListener
      slotProps={{ tooltip: { sx: { overflowWrap: 'anywhere' } } }}
    >
      <ButtonBase
        disableRipple
        tabIndex={tabIndex}
        aria-label={description}
        onClick={(event) => {
          event.stopPropagation();
          event.currentTarget.focus({ preventScroll: true });
          setOpen(true);
        }}
        onBlur={() => setOpen(false)}
        onKeyDown={(event) => {
          if (event.key === 'Escape') setOpen(false);
        }}
        sx={{
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          width: compact ? 24 : 44,
          height: compact ? 24 : 44,
          flexShrink: 0,
          color,
          borderRadius: 1,
          '&:focus-visible': { outline: '2px solid', outlineColor: 'primary.main', outlineOffset: -2 },
        }}
      >
        {icon}
      </ButtonBase>
    </AppTooltip>
  );
}
