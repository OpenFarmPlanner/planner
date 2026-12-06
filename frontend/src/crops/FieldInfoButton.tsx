import { useRef, useState } from 'react';
import InfoOutlinedIcon from '@mui/icons-material/InfoOutlined';
import { ClickAwayListener, IconButton } from '@mui/material';
import type { SxProps, Theme } from '@mui/material/styles';

import { AppTooltip } from '../components/AppTooltip';

interface FieldInfoButtonProps {
  /** The help text shown in the tooltip. */
  title: string;
  /** The button's accessible name, e.g. "Info about Growth duration (days)". */
  ariaLabel: string;
  /** Heading help: a larger touch target and body text for longer explanations. */
  contextual?: boolean;
  /** Inside a label or heading line: no padding, so the line keeps its height. */
  inline?: boolean;
  /** Extra button styles, e.g. a minimum touch target beside a label. */
  sx?: SxProps<Theme>;
}

/**
 * The info icon of a crop form field, label or heading (#1342). Hovering the
 * icon or focusing it with the keyboard shows the help for as long as the
 * pointer or focus stays; a click, tap, Enter or Space pins it open. Activating
 * it again, Escape, a click elsewhere or moving focus away closes it. Hovering
 * or focusing the field itself shows nothing. It stays active inside a
 * disabled field, where it explains why the field is disabled.
 */
export function FieldInfoButton({ title, ariaLabel, contextual = false, inline = false, sx }: FieldInfoButtonProps) {
  const [openKind, setOpenKind] = useState<'hover' | 'focus' | 'click' | null>(null);
  const open = openKind !== null;
  const close = () => setOpenKind(null);
  // A dismissal holds while the pointer or focus stays on the icon, so a late hover does not reopen it.
  const dismissed = useRef(false);
  const dismiss = () => {
    dismissed.current = true;
    close();
  };

  return (
    <ClickAwayListener onClickAway={close}>
      <span style={{ display: 'inline-flex', verticalAlign: inline ? 'middle' : undefined }}>
        <AppTooltip
          title={title}
          open={open}
          onOpen={event => {
            if (!dismissed.current) setOpenKind(previous => previous ?? (event.type === 'focus' ? 'focus' : 'hover'));
          }}
          onClose={event => {
            if (event.type === 'keydown') dismiss();
            else if (openKind !== 'click') close();
          }}
          describeChild
          disableTouchListener
          slotProps={contextual ? { tooltip: { sx: {
            typography: 'body2', maxWidth: 'min(360px, calc(100vw - 32px))',
            maxHeight: 'calc(100dvh - 32px)', overflowY: 'auto',
          } } } : undefined}
        >
          <IconButton
            size={contextual ? 'large' : 'small'}
            aria-label={ariaLabel}
            aria-expanded={open}
            data-testid="field-info-button"
            onClick={(event) => {
              // A click inside the field must not move focus into its input.
              event.stopPropagation();
              if (openKind === 'click') {
                dismiss();
                return;
              }
              dismissed.current = false;
              setOpenKind('click');
            }}
            onKeyDown={(event) => {
              // Escape closes an open tooltip only, not the dialog around the field.
              if (event.key === 'Escape' && open) {
                event.stopPropagation();
                dismiss();
              }
            }}
            onMouseLeave={() => { dismissed.current = false; }}
            onBlur={() => {
              dismissed.current = false;
              close();
            }}
            sx={[{ color: 'text.secondary', pointerEvents: 'auto' }, inline && { p: 0 }, ...(Array.isArray(sx) ? sx : [sx])]}
          >
            <InfoOutlinedIcon fontSize="small" />
          </IconButton>
        </AppTooltip>
      </span>
    </ClickAwayListener>
  );
}
