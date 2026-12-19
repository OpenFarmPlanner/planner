import {
  cloneElement,
  useCallback,
  useEffect,
  useRef,
  useState,
  type FocusEvent,
  type FocusEventHandler,
  type KeyboardEvent,
  type KeyboardEventHandler,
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
  onClick?: MouseEventHandler<HTMLElement>;
  onFocus?: FocusEventHandler<HTMLElement>;
  onKeyDown?: KeyboardEventHandler<HTMLElement>;
  onMouseEnter?: MouseEventHandler<HTMLElement>;
  onMouseLeave?: MouseEventHandler<HTMLElement>;
}>;

export interface OverflowTooltipProps
  extends Pick<TooltipProps, 'arrow' | 'placement' | 'enterDelay' | 'slotProps'> {
  children: OverflowTooltipChild;
  title: string;
  focusWithinColumnHeader?: boolean;
  /**
   * Allow clicking or tapping the truncated text to pin the full-value tooltip
   * open (including on touch devices), closing on a second tap, tap outside,
   * blur, or Escape without closing a surrounding dialog.
   */
  openOnTap?: boolean;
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
  openOnTap = false,
}: OverflowTooltipProps) {
  const [activeElement, setActiveElement] = useState<HTMLElement | null>(null);
  const [showTooltip, setShowTooltip] = useState(false);
  const [openKind, setOpenKind] = useState<'hover' | 'focus' | 'click' | null>(null);
  const [headerFocused, setHeaderFocused] = useState(false);
  const [dismissed, setDismissed] = useState(false);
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
    if (!openOnTap || openKind !== 'click' || !activeElement) {
      return undefined;
    }

    const ownerDoc = activeElement.ownerDocument;
    const handleOutsidePointer = (event: Event) => {
      const target = event.target;
      if (target instanceof Node && activeElement.contains(target)) {
        return;
      }
      setDismissed(false);
      setOpenKind(null);
      setActiveElement(null);
    };

    ownerDoc.addEventListener('pointerdown', handleOutsidePointer, true);
    ownerDoc.addEventListener('mousedown', handleOutsidePointer, true);
    ownerDoc.addEventListener('touchstart', handleOutsidePointer, true);
    return () => {
      ownerDoc.removeEventListener('pointerdown', handleOutsidePointer, true);
      ownerDoc.removeEventListener('mousedown', handleOutsidePointer, true);
      ownerDoc.removeEventListener('touchstart', handleOutsidePointer, true);
    };
  }, [activeElement, openKind, openOnTap]);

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

  const open = showTooltip && (
    headerFocused
    || openKind === 'click'
    || (openKind === 'focus' && (openOnTap || isFinePointer()))
    || (openKind === 'hover' && isFinePointer())
  );

  const toggleTapTooltip = (target: HTMLElement): boolean => {
    if (!title || !isElementOverflowing(target)) {
      return false;
    }
    if (openKind === 'click') {
      setDismissed(true);
      setOpenKind(null);
      if (!headerFocused) setActiveElement(null);
      return true;
    }
    setDismissed(false);
    setActiveElement(target);
    setShowTooltip(true);
    setOpenKind('click');
    return true;
  };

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
      onClose={openOnTap ? (event) => {
        if (event.type === 'keydown') {
          setDismissed(true);
          setOpenKind(null);
        } else if (openKind !== 'click') {
          setOpenKind(null);
        }
      } : undefined}
    >
      {cloneElement(children, {
        ...(ref ? { ref } : {}),
        onBlur: (event: FocusEvent<HTMLElement>) => {
          setDismissed(false);
          setOpenKind(null);
          if (!headerFocused) setActiveElement(null);
          children.props.onBlur?.(event);
        },
        onClick: (event: MouseEvent<HTMLElement>) => {
          if (openOnTap && toggleTapTooltip(event.currentTarget)) {
            event.stopPropagation();
          }
          children.props.onClick?.(event);
        },
        onFocus: (event: FocusEvent<HTMLElement>) => {
          if (!dismissed) {
            setActiveElement(event.currentTarget);
            setOpenKind(previous => previous ?? 'focus');
            updateTooltipVisibility(event.currentTarget);
          }
          children.props.onFocus?.(event);
        },
        onKeyDown: (event: KeyboardEvent<HTMLElement>) => {
          if (openOnTap) {
            if (event.key === 'Escape' && open) {
              event.stopPropagation();
              setDismissed(true);
              setOpenKind(null);
            } else if ((event.key === 'Enter' || event.key === ' ') && toggleTapTooltip(event.currentTarget)) {
              event.preventDefault();
              event.stopPropagation();
            }
          }
          children.props.onKeyDown?.(event);
        },
        onMouseEnter: (event: MouseEvent<HTMLElement>) => {
          const target = event.currentTarget;
          const activate = () => {
            if (dismissed) return;
            setActiveElement(target);
            setOpenKind(previous => previous ?? 'hover');
            updateTooltipVisibility(target);
          };
          scheduleHoverActivation(target, activate);
          children.props.onMouseEnter?.(event);
        },
        onMouseLeave: (event: MouseEvent<HTMLElement>) => {
          cancelHoverActivation(event.currentTarget);
          setDismissed(false);
          setOpenKind(previous => (previous === 'click' ? previous : null));
          if (!headerFocused && openKind !== 'click') setActiveElement(null);
          children.props.onMouseLeave?.(event);
        },
      })}
    </AppTooltip>
  );
}
