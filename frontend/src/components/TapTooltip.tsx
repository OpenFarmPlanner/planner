import { cloneElement, useEffect, useState, type HTMLAttributes, type PointerEvent, type ReactElement } from 'react';
import type { TooltipProps } from '@mui/material';

import { AppTooltip } from './AppTooltip';

type TapTooltipProps = Omit<TooltipProps, 'open' | 'onOpen' | 'onClose' | 'disableTouchListener'>;

/**
 * The tooltip of an icon or chip whose only action is showing it. MUI's touch
 * listener needs the finger to rest, so a short tap opens nothing (#3344).
 * Here a tap opens it until the next tap anywhere; a scroll cancels the
 * pointer and opens nothing. Mouse, keyboard focus and Escape behave as with
 * `AppTooltip`.
 */
export function TapTooltip({ children, ...props }: TapTooltipProps) {
  const [hovered, setHovered] = useState(false);
  /** The tapped element, while the tap keeps the hint open. */
  const [tapped, setTapped] = useState<Element | null>(null);
  const child = children as ReactElement<HTMLAttributes<Element>>;

  useEffect(() => {
    if (!tapped) return undefined;
    const closeOutside = (event: Event): void => {
      if (tapped.contains(event.target as Node)) return;
      setTapped(null);
      setHovered(false);
    };
    document.addEventListener('pointerdown', closeOutside, true);
    return () => document.removeEventListener('pointerdown', closeOutside, true);
  }, [tapped]);

  return (
    <AppTooltip
      {...props}
      open={tapped !== null || hovered}
      onOpen={() => setHovered(true)}
      onClose={(event) => {
        setHovered(false);
        // A tapped hint outlasts the pointer events that follow a touch.
        if (event.type === 'keydown' || event.type === 'blur') setTapped(null);
      }}
      disableTouchListener
    >
      {cloneElement(child, {
        onPointerUp: (event: PointerEvent<Element>) => {
          child.props.onPointerUp?.(event);
          if (event.pointerType === 'mouse') return;
          if (tapped) setHovered(false);
          setTapped(tapped ? null : event.currentTarget);
        },
      })}
    </AppTooltip>
  );
}
