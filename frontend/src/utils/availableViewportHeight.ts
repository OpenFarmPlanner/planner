export interface AvailableViewportHeightOptions {
  minHeight: number;
  bottomMargin: number;
}

/**
 * Computes the height remaining below `element` from its document-relative top
 * edge (`getBoundingClientRect().top + window.scrollY`) so re-measuring on a
 * scrolled page never adds the scroll offset back into the available height.
 */
export function measureAvailableViewportHeight(
  element: HTMLElement,
  { minHeight, bottomMargin }: AvailableViewportHeightOptions,
): number {
  const documentTop = element.getBoundingClientRect().top + window.scrollY;
  return Math.max(minHeight, window.innerHeight - documentTop - bottomMargin);
}
