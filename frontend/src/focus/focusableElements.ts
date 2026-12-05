/** Surfaces that own their focus order: Tab cycles inside them, so a move
 * past their last field continues at the first one. Everything else on the
 * page follows the document's focus order, which Tab is allowed to leave. */
export const MODAL_FOCUS_SCOPE_SELECTOR = '[role="dialog"], [role="alertdialog"], .MuiPopover-paper';

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
  '[contenteditable="true"]',
].join(', ');

const isVisible = (element: Element): boolean => {
  if (!(element instanceof HTMLElement)) {
    return false;
  }
  const style = window.getComputedStyle(element);
  return style.display !== 'none' && style.visibility !== 'hidden';
};

/** Elements the browser skips even though they match the selector above: MUI
 * renders a hidden `<input tabindex="-1" aria-hidden>` next to every Select,
 * and roving-tabindex widgets park `tabindex="-1"` on their inactive items.
 * Content-editable hosts are checked by attribute — jsdom does not implement
 * contenteditable, so their `tabIndex` reads as -1 in tests. */
const isTabbable = (element: HTMLElement): boolean => (
  (element.tabIndex >= 0 || element.getAttribute('contenteditable') === 'true')
  && element.getAttribute('aria-hidden') !== 'true'
);

/** Focusable descendants of `container`, in DOM (reading) order. Used to
 * find the first element an `F6`-focused region should land on and the
 * neighbours a programmatic Tab move hands focus to. */
export function getFocusableElements(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR))
    .filter((element) => isVisible(element) && isTabbable(element));
}

export function getFirstFocusable(container: HTMLElement): HTMLElement | null {
  return getFocusableElements(container)[0] ?? null;
}

interface TabbableNeighbourOptions {
  /** Close the cycle at the container's edges, the way a modal focus trap
   * does. Off for containers Tab is allowed to leave (e.g. a page form). */
  wrap?: boolean;
}

/** Where Tab (`direction: 1`) or Shift+Tab (`direction: -1`) would land when
 * starting from `origin`, without leaving `container`. Returns `null` when the
 * move would leave the container and `wrap` is off. */
export function getTabbableNeighbour(
  container: HTMLElement,
  origin: HTMLElement,
  direction: 1 | -1,
  { wrap = false }: TabbableNeighbourOptions = {},
): HTMLElement | null {
  const tabbable = getFocusableElements(container);
  const currentIndex = tabbable.indexOf(origin);
  if (currentIndex === -1) {
    return null;
  }

  const nextIndex = currentIndex + direction;
  if (nextIndex >= 0 && nextIndex < tabbable.length) {
    return tabbable[nextIndex];
  }
  if (!wrap) {
    return null;
  }

  return direction === 1 ? tabbable[0] : tabbable[tabbable.length - 1];
}

const isOutside = (container: HTMLElement, element: HTMLElement): boolean => (
  element !== container && !container.contains(element)
);

// A modal surface, or the MUI modal root around one (which also holds the
// focus trap's tabbable sentinels).
const OVERLAY_SELECTOR = `${MODAL_FOCUS_SCOPE_SELECTOR}, .MuiModal-root`;

const getOverlay = (element: Element | null): Element | null => element?.closest(OVERLAY_SELECTOR) ?? null;

/** Where Tab (`direction: 1`) or Shift+Tab (`direction: -1`) lands when it
 * leaves `widget` as a whole — the first tabbable element after it (or the
 * last one before it) in document order. Inside a modal surface the move
 * stays in that surface and wraps at its edges, the way MUI's focus trap
 * does; elsewhere it never wraps and returns `null` at the page's edge.
 * Controls in another surface, such as a preview popover the widget opened
 * in a portal, are not part of its focus order and are skipped. */
export function getTabbableBeyond(widget: HTMLElement, direction: 1 | -1): HTMLElement | null {
  const modalScope = widget.parentElement?.closest<HTMLElement>(MODAL_FOCUS_SCOPE_SELECTOR) ?? null;
  const scope = modalScope ?? widget.ownerDocument.body;
  const widgetOverlay = getOverlay(widget.parentElement);
  const outside = getFocusableElements(scope).filter((element) => (
    isOutside(widget, element) && getOverlay(element) === widgetOverlay
  ));
  const followsWidget = (element: HTMLElement): boolean => Boolean(
    widget.compareDocumentPosition(element) & Node.DOCUMENT_POSITION_FOLLOWING,
  );

  const target = direction === 1
    ? outside.find(followsWidget)
    : outside.filter((element) => !followsWidget(element)).at(-1);
  if (target || !modalScope) {
    return target ?? null;
  }

  return (direction === 1 ? outside[0] : outside.at(-1)) ?? null;
}
