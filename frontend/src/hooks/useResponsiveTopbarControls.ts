import { useEffect, useLayoutEffect, useRef, useState } from 'react';

function cssPixels(value: string): number {
  return Number.parseFloat(value) || 0;
}

/** Rendered width of a node with its margins, or its content width if the layout squeezed it. */
function outerWidth(node: Element): number {
  const style = getComputedStyle(node);
  return Math.max(node.getBoundingClientRect().width, node.scrollWidth)
    + cssPixels(style.marginLeft) + cssPixels(style.marginRight);
}

/** Single-line width of the page title, capped by its own max-width. */
function titleWidth(title: HTMLElement): number {
  // The calendar title may wrap below `md`; measure it unwrapped so the result
  // does not depend on how much space the current layout leaves it.
  const { whiteSpace } = title.style;
  title.style.whiteSpace = 'nowrap';
  const natural = title.scrollWidth;
  title.style.whiteSpace = whiteSpace;
  const maxWidth = Number.parseFloat(getComputedStyle(title).maxWidth);
  return Number.isFinite(maxWidth) ? Math.min(natural, maxWidth) : natural;
}

/**
 * Width a flex row needs to show its visible children side by side at their
 * natural size, including its own padding. A group that moves between the
 * topbar rows keeps the same padding and child margins in both, so the result
 * does not depend on where the group currently is.
 */
export function naturalRowWidth(
  row: HTMLElement | null,
  measureChild: (node: Element) => number = outerWidth,
  exclude: Element | null = null,
): number {
  if (!row) return 0;
  const children = Array.from(row.children)
    .filter(node => node !== exclude && node.getBoundingClientRect().width > 0);
  if (children.length === 0) return 0;
  const style = getComputedStyle(row);
  return children.reduce((width, node) => width + measureChild(node), 0)
    + (children.length - 1) * cssPixels(style.columnGap)
    + cssPixels(style.paddingLeft) + cssPixels(style.paddingRight);
}

export interface TopbarRowWidths {
  /** Inner width of the first topbar row. */
  available: number;
  /** Toolbar gap between its groups. */
  gap: number;
  navigation: number;
  /** Title and page help. */
  titleGroup: number;
  /** Space between the title group and inline title controls. */
  titleControlsSpacing: number;
  /** View switches and workspace controls beside the title. */
  titleControls: number;
  pageActions: number;
  globalControls: number;
}

/**
 * Whether the title controls and page actions must leave the first row. Only
 * these groups can move, so a view without them never wraps.
 */
export function needsActionRow(widths: TopbarRowWidths): boolean {
  if (widths.titleControls + widths.pageActions <= 0) return false;
  const required = (widths.navigation > 0 ? widths.navigation + widths.gap : 0)
    + widths.titleGroup
    + (widths.titleControls > 0 ? widths.titleControlsSpacing + widths.titleControls : 0)
    + widths.gap + widths.pageActions + widths.globalControls;
  return required > widths.available;
}

/**
 * Index of the focused title control or page action, or of the trigger whose
 * menu is open, among the group's buttons; -1 when focus is elsewhere.
 */
export function focusedActionIndex(group: HTMLElement | null): number {
  if (!group) return -1;
  const active = document.activeElement;
  const trigger = active && group.contains(active)
    ? active.closest('button')
    : group.querySelector<HTMLButtonElement>('button[aria-expanded="true"]');
  return trigger ? Array.from(group.querySelectorAll('button')).indexOf(trigger) : -1;
}

/**
 * Measures the shared topbar's first row against the actual widths of its
 * groups. When the title controls and page actions do not fit beside the
 * navigation, title, help and global controls, `wrapped` asks for a second
 * row. The compact phone topbar always uses that row for workspace controls.
 *
 * `titleControlsSpacing` is the margin the title controls get beside the
 * title only; it is passed in because the second row does not render it.
 */
export function useResponsiveTopbarControls(
  enabled: boolean,
  compact: boolean,
  compactWidth: number,
  titleControlsSpacing = 0,
) {
  const toolbarRef = useRef<HTMLDivElement | null>(null);
  const titleGroupRef = useRef<HTMLDivElement | null>(null);
  const titleRef = useRef<HTMLHeadingElement | null>(null);
  const controlsRef = useRef<HTMLDivElement | null>(null);
  const pageActionsRef = useRef<HTMLDivElement | null>(null);
  const globalControlsRef = useRef<HTMLDivElement | null>(null);
  const [wrapped, setWrapped] = useState(false);
  const [narrow, setNarrow] = useState(false);
  const wrappedRef = useRef(false);
  const refocusRef = useRef<{ group: typeof controlsRef; index: number; wrapped: boolean } | null>(null);

  useLayoutEffect(() => {
    if (!enabled || !toolbarRef.current) return;
    const toolbar = toolbarRef.current;
    const applyWrapped = (next: boolean) => {
      if (next === wrappedRef.current) return;
      wrappedRef.current = next;
      refocusRef.current = null;
      for (const group of [controlsRef, pageActionsRef]) {
        const index = focusedActionIndex(group.current);
        if (index >= 0) {
          refocusRef.current = { group, index, wrapped: next };
          break;
        }
      }
      setWrapped(next);
    };
    const measure = () => {
      setNarrow(toolbar.clientWidth < compactWidth);
      if (compact) {
        applyWrapped(true);
        return;
      }
      const style = getComputedStyle(toolbar);
      const title = titleRef.current;
      const navigation = toolbar.firstElementChild?.tagName === 'BUTTON' ? toolbar.firstElementChild : null;
      const titleGroup = titleGroupRef.current;
      applyWrapped(needsActionRow({
        available: toolbar.clientWidth - cssPixels(style.paddingLeft) - cssPixels(style.paddingRight),
        gap: cssPixels(style.columnGap),
        navigation: navigation ? outerWidth(navigation) : 0,
        titleGroup: naturalRowWidth(
          titleGroup,
          node => (title && node.contains(title) ? titleWidth(title) : outerWidth(node)),
          controlsRef.current,
        ),
        titleControlsSpacing: (titleGroup ? cssPixels(getComputedStyle(titleGroup).columnGap) : 0)
          + titleControlsSpacing,
        titleControls: naturalRowWidth(controlsRef.current),
        pageActions: naturalRowWidth(pageActionsRef.current),
        globalControls: globalControlsRef.current ? outerWidth(globalControlsRef.current) : 0,
      }));
    };
    measure();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    const nodes = [toolbar, titleGroupRef.current, titleRef.current, controlsRef.current,
      pageActionsRef.current, globalControlsRef.current];
    for (const node of nodes) {
      if (node) observer?.observe(node);
    }
    window.addEventListener('resize', measure);
    return () => { observer?.disconnect(); window.removeEventListener('resize', measure); };
  });

  // Moving the title controls and page actions between the rows remounts
  // their buttons, so focus (and an open menu's focus return) would fall back
  // to the page body. Hand it to the moved copy once the new row is rendered
  // and any menu has closed.
  useEffect(() => {
    const pending = refocusRef.current;
    if (!pending || pending.wrapped !== wrapped) return;
    refocusRef.current = null;
    pending.group.current?.querySelectorAll('button')[pending.index]?.focus();
  });

  return {
    wrapped: enabled && wrapped,
    narrow,
    toolbarRef,
    titleGroupRef,
    titleRef,
    controlsRef,
    pageActionsRef,
    globalControlsRef,
  };
}
