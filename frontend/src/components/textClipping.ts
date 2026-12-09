/**
 * Whether `element` overflows its box in either direction.
 */
export const isElementOverflowing = (element: HTMLElement): boolean =>
  element.scrollWidth > element.clientWidth || element.scrollHeight > element.clientHeight;

/**
 * Whether any text in `element` is cut off: the element itself overflows, or
 * a clipping descendant (an ellipsised prefix or name in a multi-part path)
 * does. Measured on each hover/focus, so resizing, zoom and locale changes
 * are always reflected (#2373).
 */
export const isTextClipped = (element: HTMLElement): boolean => {
  if (isElementOverflowing(element)) return true;
  const view = element.ownerDocument.defaultView;
  return Array.from(element.querySelectorAll<HTMLElement>('*')).some(child => (
    child.clientWidth > 0
    && child.scrollWidth > child.clientWidth
    && view?.getComputedStyle(child).overflowX !== 'visible'
  ));
};
