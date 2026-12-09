import {
  cloneElement,
  useCallback,
  useEffect,
  useRef,
  useState,
  type FocusEvent,
  type FocusEventHandler,
  type MouseEvent,
  type MouseEventHandler,
  type ReactElement,
  type Ref,
} from 'react';
import type { TooltipProps } from '@mui/material';
import { unstable_useForkRef as useForkRef } from '@mui/utils';
import { AppTooltip, EXPLANATORY_HOVER_DELAY } from './AppTooltip';
import { isElementOverflowing } from './textClipping';

type OverflowTooltipChild = ReactElement<{
  ref?: Ref<HTMLElement>;
  onBlur?: FocusEventHandler<HTMLElement>;
  onFocus?: FocusEventHandler<HTMLElement>;
  onMouseEnter?: MouseEventHandler<HTMLElement>;
  onMouseLeave?: MouseEventHandler<HTMLElement>;
}>;

export interface OverflowTooltipProps
  extends Pick<TooltipProps, 'arrow' | 'placement' | 'enterDelay' | 'slotProps'> {
  children: OverflowTooltipChild;
  title: string;
  focusWithinColumnHeader?: boolean;
}

const isFinePointer = (): boolean => {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return true;
  }
  return window.matchMedia('(hover: hover) and (pointer: fine)').matches;
};



// Pending delayed hover activations, keyed by the hovered element. A table
// cell's preview waits like the other passive cell tooltips, so moving across
// the table opens nothing (#2373); elsewhere it opens at once.
const pendingHoverActivations = new WeakMap<HTMLElement, number>();

const cancelHoverActivation = (target: HTMLElement): void => {
  window.clearTimeout(pendingHoverActivations.get(target));
  pendingHoverActivations.delete(target);
};

const scheduleHoverActivation = (target: HTMLElement, activate: () => void): void => {
  cancelHoverActivation(target);
  if (!target.closest('[role="gridcell"]')) {
    activate();
    return;
  }
  pendingHoverActivations.set(target, window.setTimeout(() => {
    pendingHoverActivations.delete(target);
    if (target.isConnected) activate();
  }, EXPLANATORY_HOVER_DELAY));
};

export function OverflowTooltip({
  children,
  title,
  arrow,
  placement,
  enterDelay,
  slotProps,
  focusWithinColumnHeader = false,
}: OverflowTooltipProps) {
  const [activeElement, setActiveElement] = useState<HTMLElement | null>(null);
  const [showTooltip, setShowTooltip] = useState(false);
  const [isActive, setIsActive] = useState(false);
  const [headerFocused, setHeaderFocused] = useState(false);
  const labelRef = useRef<HTMLElement>(null);
  const ref = useForkRef(children.props.ref, focusWithinColumnHeader ? labelRef : null);

  const updateTooltipVisibility = useCallback((element: HTMLElement | null = activeElement): void => {
    setShowTooltip(Boolean(title) && Boolean(element && isElementOverflowing(element)));
  }, [activeElement, title]);

  useEffect(() => {
    if (!activeElement || typeof ResizeObserver === 'undefined') {
      return undefined;
    }

    const observer = new ResizeObserver(() => updateTooltipVisibility(activeElement));
    observer.observe(activeElement);
    return () => observer.disconnect();
  }, [activeElement, updateTooltipVisibility]);

  useEffect(() => {
    if (!focusWithinColumnHeader) return;
    const label = labelRef.current;
    const header = label?.closest('[role="columnheader"]');
    if (!header || !label) return;
    const onFocus = () => {
      if (!header.matches(':focus-visible')) return;
      setHeaderFocused(true);
      setActiveElement(label);
      updateTooltipVisibility(label);
    };
    const onBlur = () => {
      setHeaderFocused(false);
      setActiveElement(null);
    };
    header.addEventListener('focus', onFocus);
    header.addEventListener('blur', onBlur);
    return () => {
      header.removeEventListener('focus', onFocus);
      header.removeEventListener('blur', onBlur);
    };
  }, [focusWithinColumnHeader, updateTooltipVisibility]);

  const open = showTooltip && (headerFocused || (isActive && isFinePointer()));
  return (
    <AppTooltip
      open={open}
      title={open ? title : ''}
      isEligible={element => Boolean(title) && isElementOverflowing(element)}
      arrow={arrow}
      placement={placement}
      enterDelay={enterDelay}
      slotProps={slotProps}
      disableTouchListener
    >
      {cloneElement(children, {
        ...(ref ? { ref } : {}),
        onBlur: (event: FocusEvent<HTMLElement>) => {
          setIsActive(false);
          if (!headerFocused) setActiveElement(null);
          children.props.onBlur?.(event);
        },
        onFocus: (event: FocusEvent<HTMLElement>) => {
          setActiveElement(event.currentTarget);
          setIsActive(true);
          updateTooltipVisibility(event.currentTarget);
          children.props.onFocus?.(event);
        },
        onMouseEnter: (event: MouseEvent<HTMLElement>) => {
          const target = event.currentTarget;
          const activate = () => {
            setActiveElement(target);
            setIsActive(true);
            updateTooltipVisibility(target);
          };
          scheduleHoverActivation(target, activate);
          children.props.onMouseEnter?.(event);
        },
        onMouseLeave: (event: MouseEvent<HTMLElement>) => {
          cancelHoverActivation(event.currentTarget);
          setIsActive(false);
          if (!headerFocused) setActiveElement(null);
          children.props.onMouseLeave?.(event);
        },
      })}
    </AppTooltip>
  );
}
