import { cloneElement, useId, useLayoutEffect, useRef, useState, type HTMLAttributes, type ReactElement, type SyntheticEvent } from 'react';
import { Tooltip, type TooltipProps } from '@mui/material';
import useEventCallback from '@mui/utils/useEventCallback';
import { useContextMenuOpenSnapshot } from './contextMenu/contextMenuOpenState';
import { claimGridTooltip, dismissGridTooltip, isCurrentGridTooltipRequest, registerGridCellPreview, useGridTooltipScope } from './data-grid/gridTooltipState';

export const EXPLANATORY_HOVER_DELAY = 600;

type AppTooltipProps = TooltipProps & {
  explanatory?: boolean;
  cellHasFocus?: boolean;
  allowedDuringEdit?: boolean;
  isEligible?: (anchor: HTMLElement) => boolean;
};

const NoPopper = () => null;

/**
 * MUI keeps the popup mounted while it fades out, so a title that becomes empty
 * removes only its text node, which crashes on a translated page
 * (docs/i18n.md, "Browser translation"). Drop the whole popup instead.
 */
function withoutEmptyPopup(props: TooltipProps): TooltipProps['slots'] {
  return props.title || props.title === 0 ? props.slots : { ...props.slots, popper: NoPopper };
}

export function AppTooltip({ allowedDuringEdit, isEligible, ...received }: AppTooltipProps) {
  const scope = useGridTooltipScope();
  const props = { ...received, slots: withoutEmptyPopup(received) };
  return scope
    ? <GridAppTooltip {...props} scope={scope} allowedDuringEdit={allowedDuringEdit} isEligible={isEligible} />
    : <StandaloneAppTooltip {...props} />;
}

/**
 * The app's tooltip. Use this everywhere instead of MUI's `Tooltip` (enforced
 * by the `no-restricted-imports` rule in eslint.config.js) — it behaves
 * exactly like MUI's, including all delays, but is suppressed while any
 * context menu is open so a tooltip can never cover the menu.
 *
 * Suppression is real, not visual: an open tooltip closes, MUI's hover/focus/
 * touch listeners are disabled, and a tooltip whose enter delay elapses while
 * the menu is open never opens. An uncontrolled tooltip remembers *which*
 * menu generation it was opened in (`openSequence`), so a menu opening
 * invalidates it for good — closing the menu leaves no stale tooltip behind,
 * and the next hover, focus or long press opens one again as usual.
 */
function StandaloneAppTooltip({
  open,
  onOpen,
  onClose,
  disableHoverListener,
  disableFocusListener,
  disableTouchListener,
  explanatory,
  cellHasFocus = false,
  enterDelay,
  enterNextDelay,
  ...props
}: Omit<AppTooltipProps, 'allowedDuringEdit' | 'isEligible'>) {
  const { open: contextMenuOpen, openSequence } = useContextMenuOpenSnapshot();
  const [openedInSequence, setOpenedInSequence] = useState<number | null>(null);

  const hasTitle = Boolean(props.title || props.title === 0);
  const uncontrolledOpen = cellHasFocus || openedInSequence === openSequence;
  const effectiveOpen = contextMenuOpen || !hasTitle ? false : (open ?? uncontrolledOpen);

  return (
    <Tooltip
      {...props}
      open={effectiveOpen}
      enterDelay={enterDelay ?? (explanatory ? EXPLANATORY_HOVER_DELAY : undefined)}
      enterNextDelay={enterNextDelay ?? (explanatory ? EXPLANATORY_HOVER_DELAY : undefined)}
      onOpen={(event) => {
        // Never persist openedInSequence for an empty title: MUI suppresses onClose while !title,
        // so the tooltip would otherwise pop open later when title becomes non-empty (#3036).
        if (contextMenuOpen || !hasTitle) {
          return;
        }
        setOpenedInSequence(openSequence);
        onOpen?.(event);
      }}
      onClose={(event) => {
        setOpenedInSequence(null);
        onClose?.(event);
      }}
      disableHoverListener={contextMenuOpen || disableHoverListener}
      disableFocusListener={contextMenuOpen || disableFocusListener}
      disableTouchListener={contextMenuOpen || disableTouchListener}
    />
  );
}

function GridAppTooltip({
  scope,
  open,
  onOpen,
  onClose,
  title,
  children,
  explanatory,
  cellHasFocus,
  allowedDuringEdit = false,
  isEligible,
  enterDelay,
  enterNextDelay,
  disableHoverListener,
  disableFocusListener,
  disableTouchListener,
  slotProps,
  ...props
}: AppTooltipProps & { scope: NonNullable<ReturnType<typeof useGridTooltipScope>> }) {
  const id = useId();
  const anchorRef = useRef<HTMLDivElement>(null);
  const wasControlledOpen = useRef(false);
  const [intent, setIntent] = useState<'idle' | 'pending' | 'open'>('idle');
  const child = children as ReactElement<HTMLAttributes<HTMLElement>>;
  const openFromFocus = open !== false && (cellHasFocus || open === true);
  const previewsOnCellFocus = cellHasFocus !== undefined && !disableFocusListener;
  // A passive cell preview (one that also opens on cell focus) waits like an
  // explanation, so moving the pointer across a table opens nothing (#2373).
  const hoverDelay = enterDelay ?? (explanatory || cellHasFocus !== undefined ? EXPLANATORY_HOVER_DELAY : undefined);

  const revoke = useEventCallback((event: SyntheticEvent | Event | null) => {
    setIntent('idle');
    if (event) onClose?.(event);
  });
  const request = (anchor: HTMLElement, event?: Event) => (
    (isEligible ? isEligible(anchor) : Boolean(title) || title === 0)
    && claimGridTooltip({ id, scope, anchor, allowedDuringEdit, event, dismiss: revoke })
  );
  const requestFromFocus = useEventCallback((fromCell = false) => {
    const anchor = anchorRef.current;
    const focused = anchor?.ownerDocument.activeElement;
    if (!anchor || !focused || open === false || (scope.isRestoringFocus() && !allowedDuringEdit)) return false;
    const cell = anchor.closest('[role="gridcell"], [role="columnheader"]');
    if (focused === cell || anchor.contains(focused)) {
      if ((fromCell || cellHasFocus || allowedDuringEdit || focused.matches(':focus-visible')) && request(anchor)) {
        setIntent('open');
        return true;
      }
    }
    return false;
  });
  useLayoutEffect(() => {
    if (!openFromFocus || disableFocusListener || requestFromFocus()) return;
    // The grid may focus the owning cell in its own layout effect.
    let current = true;
    queueMicrotask(() => { if (current) requestFromFocus(); });
    return () => { current = false; };
  }, [disableFocusListener, openFromFocus, requestFromFocus]);
  useLayoutEffect(() => {
    const anchor = anchorRef.current;
    if (!previewsOnCellFocus || !anchor) return;
    // Programmatic focus can move to a grid cell without changing the grid's
    // logical focus model. The native focusin still identifies its preview.
    return registerGridCellPreview(anchor, () => requestFromFocus(true));
  }, [previewsOnCellFocus, requestFromFocus]);
  useLayoutEffect(() => {
    if (wasControlledOpen.current && open === false) dismissGridTooltip(id, null);
    wasControlledOpen.current = open === true;
  }, [id, open]);
  useLayoutEffect(() => () => dismissGridTooltip(id, null), [id]);

  const acceptsInteraction = (event: SyntheticEvent, anchor: HTMLElement): boolean => {
    if (event.type === 'mouseover' && event.nativeEvent instanceof MouseEvent) {
      return !scope.isStationaryHover(event.nativeEvent, anchor);
    }
    return event.type !== 'focus' || !scope.isRestoringFocus() || allowedDuringEdit;
  };
  const reserve = (event: SyntheticEvent<HTMLElement>): void => {
    if (acceptsInteraction(event, event.currentTarget) && request(event.currentTarget, event.nativeEvent)) {
      setIntent(previous => previous === 'idle' ? 'pending' : previous);
    }
  };
  const effectiveOpen = intent !== 'idle' && (open ?? intent === 'open');
  return (
    <Tooltip
      {...props}
      ref={anchorRef}
      title={title}
      open={effectiveOpen}
      enterDelay={hoverDelay}
      enterNextDelay={enterNextDelay ?? hoverDelay}
      disableHoverListener={disableHoverListener}
      disableFocusListener={disableFocusListener}
      disableTouchListener={disableTouchListener}
      onOpen={event => {
        const anchor = anchorRef.current;
        if (!isCurrentGridTooltipRequest(id, event.nativeEvent)) {
          // A synchronous opening can claim its live trigger event. Delayed
          // callbacks have no currentTarget and need the original request.
          if (!anchor || event.currentTarget !== anchor || !acceptsInteraction(event, anchor)
              || !request(anchor, event.nativeEvent)) return;
        }
        setIntent('open');
        onOpen?.(event);
      }}
      onClose={event => dismissGridTooltip(id, event)}
      slotProps={{
        ...slotProps,
        popper: ownerState => {
          const popper = typeof slotProps?.popper === 'function' ? slotProps.popper(ownerState) : slotProps?.popper;
          return {
            ...popper,
            'data-ofp-grid-tooltip': id,
            // MUI leaves the portal mounted while the exit transition runs.
            style: { ...popper?.style, ...(effectiveOpen ? {} : { visibility: 'hidden' }) },
          };
        },
      }}
    >
      {cloneElement(child, {
        // Managed tooltips use the MUI popup and its aria description.
        ...(props.describeChild && { title: undefined }),
        onMouseOver: event => {
          if (!disableHoverListener) reserve(event);
          child.props.onMouseOver?.(event);
        },
        onMouseLeave: event => {
          if (!effectiveOpen) dismissGridTooltip(id, event);
          child.props.onMouseLeave?.(event);
        },
        onFocus: event => {
          if (!disableFocusListener && event.target.matches(':focus-visible')) reserve(event);
          child.props.onFocus?.(event);
        },
        onBlur: event => {
          if (!effectiveOpen) dismissGridTooltip(id, event);
          child.props.onBlur?.(event);
        },
        onTouchStart: event => {
          if (!disableTouchListener) reserve(event);
          child.props.onTouchStart?.(event);
        },
        onClick: event => {
          // Some controlled previews (for example a carried-over plan's
          // season) deliberately open on a click or touch.
          if (open !== undefined && child.props.onClick) reserve(event);
          child.props.onClick?.(event);
        },
      })}
    </Tooltip>
  );
}
