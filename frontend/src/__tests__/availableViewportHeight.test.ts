import { afterEach, describe, expect, it } from 'vitest';
import { measureAvailableViewportHeight } from '../utils/availableViewportHeight';

function setWindowValue(key: 'innerHeight' | 'scrollY', value: number): void {
  Object.defineProperty(window, key, {
    writable: true,
    configurable: true,
    value,
  });
}

function elementAtDocumentTop(documentTop: number): HTMLElement {
  const element = document.createElement('div');
  element.getBoundingClientRect = () => ({
    top: documentTop - window.scrollY,
  }) as DOMRect;
  return element;
}

describe('measureAvailableViewportHeight', () => {
  const originalInnerHeight = window.innerHeight;
  const originalScrollY = window.scrollY;

  afterEach(() => {
    setWindowValue('innerHeight', originalInnerHeight);
    setWindowValue('scrollY', originalScrollY);
  });

  it('measures remaining viewport height below an unscrolled element', () => {
    setWindowValue('innerHeight', 900);
    setWindowValue('scrollY', 0);

    expect(
      measureAvailableViewportHeight(elementAtDocumentTop(200), { minHeight: 120, bottomMargin: 24 }),
    ).toBe(676);
  });

  it('ignores page scroll offset when re-measuring on a scrolled page', () => {
    setWindowValue('innerHeight', 430);
    const element = elementAtDocumentTop(233);

    setWindowValue('scrollY', 0);
    const unscrolled = measureAvailableViewportHeight(element, { minHeight: 0, bottomMargin: 24 });

    setWindowValue('scrollY', 111);
    const scrolled = measureAvailableViewportHeight(element, { minHeight: 0, bottomMargin: 24 });

    expect(unscrolled).toBe(173);
    expect(scrolled).toBe(unscrolled);
  });

  it('tracks URL bar height changes without adding scroll offset', () => {
    const element = elementAtDocumentTop(233);

    setWindowValue('innerHeight', 374);
    setWindowValue('scrollY', 111);
    expect(measureAvailableViewportHeight(element, { minHeight: 0, bottomMargin: 24 })).toBe(117);

    setWindowValue('innerHeight', 430);
    expect(measureAvailableViewportHeight(element, { minHeight: 0, bottomMargin: 24 })).toBe(173);
  });

  it('clamps to minHeight when little viewport height remains', () => {
    setWindowValue('innerHeight', 400);
    setWindowValue('scrollY', 0);

    expect(
      measureAvailableViewportHeight(elementAtDocumentTop(380), { minHeight: 280, bottomMargin: 24 }),
    ).toBe(280);
  });
});
