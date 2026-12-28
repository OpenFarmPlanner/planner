import { useEffect, useLayoutEffect, useRef } from 'react';
import { act, renderHook } from '@testing-library/react';
import {
  GRAPHIC_CONTROL_LAYOUT_EVENT,
  GRAPHIC_SMALL_VIEWPORT_HEIGHT_VAR,
  useGraphicControlHeight,
  useGraphicalStageSize,
} from '../pages/useGraphicalStageSize';

function setViewport(width: number, height: number): void {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: width });
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: height });
}
function setScrollY(value: number): void {
  Object.defineProperty(window, 'scrollY', { configurable: true, writable: true, value });
}
function setSmallViewportHeight(value: string | null): void {
  if (value === null) {
    document.documentElement.style.removeProperty(GRAPHIC_SMALL_VIEWPORT_HEIGHT_VAR);
  } else {
    document.documentElement.style.setProperty(GRAPHIC_SMALL_VIEWPORT_HEIGHT_VAR, value);
  }
}
function fullscreen(element: Element | null): void {
  Object.defineProperty(document, 'fullscreenElement', { configurable: true, value: element });
  document.dispatchEvent(new Event('fullscreenchange'));
}
function canvasNode(width: number, height: number, top = 0): HTMLDivElement {
  const node = document.createElement('div');
  Object.defineProperties(node, {
    clientWidth: { configurable: true, value: width },
    clientHeight: { configurable: true, value: height },
    offsetHeight: { configurable: true, value: height },
  });
  node.getBoundingClientRect = () => new DOMRect(0, top, width, height);
  return node;
}

describe('useGraphicalStageSize', () => {
  const originalWidth = window.innerWidth;
  const originalHeight = window.innerHeight;
  beforeEach(() => setViewport(1200, 900));
  afterEach(() => { act(() => { setViewport(originalWidth, originalHeight); fullscreen(null); }); });

  it('starts with viewport dimensions until a canvas is attached', () => {
    const { result } = renderHook(() => useGraphicalStageSize());
    expect(result.current.stageWidth).toBe(1184);
    expect(result.current.stageHeight).toBe(892);
  });

  it('uses the inner canvas width and the actual space below its top edge', () => {
    const { result } = renderHook(() => useGraphicalStageSize(7));
    result.current.containerRef.current = canvasNode(700, 500);
    result.current.locationCanvasRefs.current[7] = canvasNode(640, 480, 120);
    act(() => window.dispatchEvent(new Event('resize')));
    expect(result.current.stageWidth).toBe(640);
    expect(result.current.stageHeight).toBe(772);
  });

  it('fits narrow and short windows without imposing the old 320px minimum', () => {
    setViewport(200, 375);
    const { result } = renderHook(() => useGraphicalStageSize(7));
    result.current.locationCanvasRefs.current[7] = canvasNode(180, 200, 160);
    act(() => window.dispatchEvent(new Event('resize')));
    expect(result.current.stageWidth).toBe(180);
    expect(result.current.stageHeight).toBe(207);
  });

  it('uses tall windows without the old maximum-height cap', () => {
    setViewport(1200, 2000);
    const { result } = renderHook(() => useGraphicalStageSize());
    expect(result.current.stageHeight).toBe(1992);
  });

  it('remeasures when the shared header wraps without a window resize', () => {
    let notify: () => void = () => {};
    const observe = vi.fn();
    const disconnect = vi.fn();
    vi.stubGlobal('ResizeObserver', class {
      constructor(callback: () => void) { notify = callback; }
      observe = observe;
      disconnect = disconnect;
    });
    const header = document.createElement('header');
    document.body.append(header);
    try {
      const canvas = canvasNode(640, 480);
      let top = 100;
      canvas.getBoundingClientRect = () => new DOMRect(0, top, 640, 480);
      const { result, unmount } = renderHook(() => {
        const size = useGraphicalStageSize(7);
        size.containerRef.current = canvas;
        size.locationCanvasRefs.current[7] = canvas;
        return size;
      });
      expect(observe).toHaveBeenCalledWith(header);
      expect(observe).toHaveBeenCalledWith(canvas);
      expect(result.current.stageHeight).toBe(792);
      top = 180;
      act(() => notify());
      expect(result.current.stageHeight).toBe(712);
      unmount();
      expect(disconnect).toHaveBeenCalledOnce();
    } finally { header.remove(); vi.unstubAllGlobals(); }
  });

  it('measures the selected canvas rather than a previously selected node', () => {
    const { result, rerender } = renderHook(({ id }) => {
      const size = useGraphicalStageSize(id);
      size.locationCanvasRefs.current[1] = canvasNode(640, 480, 100);
      size.locationCanvasRefs.current[2] = canvasNode(400, 300, 200);
      return size;
    }, { initialProps: { id: 1 } });
    expect(result.current.stageWidth).toBe(640);
    rerender({ id: 2 });
    expect(result.current.stageWidth).toBe(400);
    expect(result.current.stageHeight).toBe(692);
  });

  it('lets the on-screen keyboard reduce the drawing and restores it when the keyboard closes', () => {
    const viewport = Object.assign(new EventTarget(), { height: 800, offsetTop: 0 });
    vi.stubGlobal('visualViewport', viewport);
    try {
      const canvas = canvasNode(375, 700, 100);
      const { result } = renderHook(() => {
        const size = useGraphicalStageSize(7);
        size.locationCanvasRefs.current[7] = canvas;
        return size;
      });
      expect(result.current.stageHeight).toBe(692);
      act(() => { viewport.height = 420; viewport.dispatchEvent(new Event('resize')); });
      expect(result.current.stageHeight).toBe(312);
      act(() => { viewport.height = 800; viewport.dispatchEvent(new Event('resize')); });
      expect(result.current.stageHeight).toBe(692);
    } finally { vi.unstubAllGlobals(); }
  });

  it('fills fullscreen and returns to the available page space on Escape', () => {
    const { result } = renderHook(() => useGraphicalStageSize(7));
    const canvas = canvasNode(1920, 1080, 100);
    result.current.locationCanvasRefs.current[7] = canvas;
    const workspace = canvasNode(1920, 1080);
    result.current.containerRef.current = workspace;
    act(() => fullscreen(workspace));
    expect(result.current.fullscreenLocationId).toBe(7);
    expect(result.current.stageWidth).toBe(1920);
    expect(result.current.stageHeight).toBe(800);
    act(() => fullscreen(null));
    expect(result.current.fullscreenLocationId).toBeNull();
    expect(result.current.stageHeight).toBe(792);
  });

  it('ignores unrelated fullscreen elements and removes its event handlers', () => {
    const removeWindow = vi.spyOn(window, 'removeEventListener');
    const removeDocument = vi.spyOn(document, 'removeEventListener');
    const { result, unmount } = renderHook(() => useGraphicalStageSize());
    act(() => fullscreen(document.createElement('section')));
    expect(result.current.fullscreenLocationId).toBeNull();
    unmount();
    expect(removeWindow).toHaveBeenCalledWith('resize', expect.any(Function));
    expect(removeDocument).toHaveBeenCalledWith('fullscreenchange', expect.any(Function));
    removeWindow.mockRestore(); removeDocument.mockRestore();
  });

  it('keeps stageHeight unchanged on a scrolled page across resize, visualViewport resize, and ResizeObserver (#3026)', () => {
    let notify: () => void = () => {};
    vi.stubGlobal('ResizeObserver', class {
      constructor(callback: () => void) { notify = callback; }
      observe(): void {}
      disconnect(): void {}
    });
    const viewport = Object.assign(new EventTarget(), { height: 700, offsetTop: 0 });
    vi.stubGlobal('visualViewport', viewport);
    const originalScrollY = window.scrollY;
    try {
      setViewport(412, 700);
      setScrollY(0);
      setSmallViewportHeight('700px');
      const canvas = canvasNode(412, 500);
      const documentTop = 100;
      canvas.getBoundingClientRect = () => new DOMRect(0, documentTop - window.scrollY, 412, 500);
      const { result } = renderHook(() => {
        const size = useGraphicalStageSize(7);
        size.locationCanvasRefs.current[7] = canvas;
        return size;
      });
      const unscrolled = result.current.stageHeight;
      expect(unscrolled).toBe(592);

      setScrollY(120);
      act(() => window.dispatchEvent(new Event('resize')));
      expect(result.current.stageHeight).toBe(unscrolled);

      act(() => viewport.dispatchEvent(new Event('resize')));
      expect(result.current.stageHeight).toBe(unscrolled);

      act(() => notify());
      expect(result.current.stageHeight).toBe(unscrolled);
    } finally {
      setSmallViewportHeight(null);
      setScrollY(originalScrollY);
      vi.unstubAllGlobals();
    }
  });

  it('ignores URL bar hide/show while the page scrolls when small viewport height is fixed (#3026)', () => {
    const viewport = Object.assign(new EventTarget(), { height: 700, offsetTop: 0 });
    vi.stubGlobal('visualViewport', viewport);
    const originalScrollY = window.scrollY;
    try {
      setViewport(412, 700);
      setSmallViewportHeight('700px');
      const canvas = canvasNode(412, 500);
      const documentTop = 100;
      canvas.getBoundingClientRect = () => new DOMRect(0, documentTop - window.scrollY, 412, 500);
      const { result } = renderHook(() => {
        const size = useGraphicalStageSize(7);
        size.locationCanvasRefs.current[7] = canvas;
        return size;
      });
      expect(result.current.stageHeight).toBe(592);

      for (const [h, scrollY] of [[728, 28], [756, 56], [712, 12], [700, 0]] as const) {
        setViewport(412, h);
        viewport.height = h;
        setScrollY(scrollY);
        act(() => {
          window.dispatchEvent(new Event('resize'));
          viewport.dispatchEvent(new Event('resize'));
          viewport.dispatchEvent(new Event('scroll'));
        });
        expect(result.current.stageHeight).toBe(592);
      }
    } finally {
      setSmallViewportHeight(null);
      setScrollY(originalScrollY);
      vi.unstubAllGlobals();
    }
  });

  it('shrinks for the on-screen keyboard and restores to the small viewport height when it closes (#3026)', () => {
    const viewport = Object.assign(new EventTarget(), { height: 756, offsetTop: 0 });
    vi.stubGlobal('visualViewport', viewport);
    try {
      setViewport(412, 756);
      setSmallViewportHeight('700px');
      const canvas = canvasNode(412, 500, 100);
      const { result } = renderHook(() => {
        const size = useGraphicalStageSize(7);
        size.locationCanvasRefs.current[7] = canvas;
        return size;
      });
      expect(result.current.stageHeight).toBe(592);

      act(() => { viewport.height = 420; viewport.dispatchEvent(new Event('resize')); });
      expect(result.current.stageHeight).toBe(312);

      act(() => { viewport.height = 756; viewport.dispatchEvent(new Event('resize')); });
      expect(result.current.stageHeight).toBe(592);
    } finally {
      setSmallViewportHeight(null);
      vi.unstubAllGlobals();
    }
  });

  it('updates stageHeight on rotation when both viewport and small viewport height change (#3026)', () => {
    const viewport = Object.assign(new EventTarget(), { height: 700, offsetTop: 0 });
    vi.stubGlobal('visualViewport', viewport);
    try {
      setViewport(412, 700);
      setSmallViewportHeight('700px');
      const canvas = canvasNode(412, 500, 100);
      const { result } = renderHook(() => {
        const size = useGraphicalStageSize(7);
        size.locationCanvasRefs.current[7] = canvas;
        return size;
      });
      expect(result.current.stageHeight).toBe(592);

      setViewport(700, 360);
      viewport.height = 360;
      setSmallViewportHeight('360px');
      act(() => {
        window.dispatchEvent(new Event('resize'));
        viewport.dispatchEvent(new Event('resize'));
      });
      expect(result.current.stageHeight).toBe(252);
    } finally {
      setSmallViewportHeight(null);
      vi.unstubAllGlobals();
    }
  });

  it('keeps fullscreen sizing based on visualViewport.height without the small viewport cap (#3026)', () => {
    const viewport = Object.assign(new EventTarget(), { height: 800, offsetTop: 0 });
    vi.stubGlobal('visualViewport', viewport);
    try {
      setViewport(412, 800);
      setSmallViewportHeight('700px');
      const { result } = renderHook(() => useGraphicalStageSize(7));
      const canvas = canvasNode(412, 800, 0);
      result.current.locationCanvasRefs.current[7] = canvas;
      result.current.containerRef.current = canvas;
      act(() => fullscreen(canvas));
      expect(result.current.fullscreenLocationId).toBe(7);
      expect(result.current.stageHeight).toBe(800);
    } finally {
      setSmallViewportHeight(null);
      vi.unstubAllGlobals();
    }
  });

  it('updates useGraphicControlHeight synchronously via measure() and GRAPHIC_CONTROL_LAYOUT_EVENT (#3026)', () => {
    const node = document.createElement('div');
    let offsetHeight = 140;
    Object.defineProperty(node, 'offsetHeight', { configurable: true, get: () => offsetHeight });
    const { result } = renderHook(() => useGraphicControlHeight());
    act(() => result.current[1](node));
    expect(result.current[0]).toBe(140);

    offsetHeight = 260;
    act(() => node.dispatchEvent(new Event(GRAPHIC_CONTROL_LAYOUT_EVENT)));
    expect(result.current[0]).toBe(260);

    offsetHeight = 180;
    act(() => result.current[2]());
    expect(result.current[0]).toBe(180);

    act(() => result.current[1](null));
    expect(result.current[0]).toBe(0);
  });

  it('starts unmeasured and waits until the active canvas reports a positive width (#2391)', () => {
    let notify: () => void = () => {};
    vi.stubGlobal('ResizeObserver', class {
      constructor(callback: () => void) { notify = callback; }
      observe(): void {}
      disconnect(): void {}
    });
    try {
      setViewport(1440, 900);
      let width = 0;
      const canvas = canvasNode(0, 600, 120);
      Object.defineProperty(canvas, 'clientWidth', { configurable: true, get: () => width });
      const { result, rerender } = renderHook(({ ready }) => {
        const size = useGraphicalStageSize(7, ready);
        size.locationCanvasRefs.current[7] = canvas;
        return size;
      }, { initialProps: { ready: false } });
      expect(result.current.stageWidth).toBe(1424);
      expect(result.current.stageMeasured).toBe(false);

      rerender({ ready: true });
      expect(result.current.stageWidth).toBe(1424);
      expect(result.current.stageMeasured).toBe(false);

      width = 834;
      act(() => notify());
      expect(result.current.stageWidth).toBe(834);
      expect(result.current.stageMeasured).toBe(true);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('defers a layout-link fit effect until the measured stage width is committed (#2391)', () => {
    setViewport(1440, 900);
    const canvas = canvasNode(834, 600, 120);
    const container = canvasNode(1168, 600, 120);
    const fittedWidths: number[] = [];

    const { rerender } = renderHook(({ ready }) => {
      const size = useGraphicalStageSize(7, ready);
      size.containerRef.current = container;
      size.locationCanvasRefs.current[7] = canvas;
      const handled = useRef(false);
      // Mirrors useEventCallback reading the committed render's stageWidth inside a passive effect.
      const fitRef = useRef(() => {});
      useLayoutEffect(() => {
        fitRef.current = () => {
          fittedWidths.push(size.stageWidth);
        };
      });
      useEffect(() => {
        if (!ready || !size.stageMeasured || handled.current) return;
        handled.current = true;
        fitRef.current();
      }, [ready, size.stageMeasured]);
      return size;
    }, { initialProps: { ready: false } });

    expect(fittedWidths).toEqual([]);
    rerender({ ready: true });
    expect(fittedWidths).toEqual([834]);
  });

  it('resets stageMeasured when readiness drops or the selected location changes (#2391)', () => {
    setViewport(1440, 900);
    const first = canvasNode(834, 600, 120);
    const second = canvasNode(700, 500, 120);
    const { result, rerender } = renderHook(({ id, ready }) => {
      const size = useGraphicalStageSize(id, ready);
      size.locationCanvasRefs.current[1] = first;
      size.locationCanvasRefs.current[2] = second;
      return size;
    }, { initialProps: { id: 1, ready: true } });
    expect(result.current.stageMeasured).toBe(true);
    expect(result.current.stageWidth).toBe(834);

    rerender({ id: 1, ready: false });
    expect(result.current.stageMeasured).toBe(false);

    rerender({ id: 2, ready: true });
    expect(result.current.stageMeasured).toBe(true);
    expect(result.current.stageWidth).toBe(700);
  });

  it('does not treat the outer container fallback as measured when no active canvas is attached (#2391)', () => {
    setViewport(1440, 900);
    const { result } = renderHook(() => {
      const size = useGraphicalStageSize(7, true);
      size.containerRef.current = canvasNode(1168, 600, 120);
      return size;
    });
    expect(result.current.stageWidth).toBe(1168);
    expect(result.current.stageMeasured).toBe(false);
  });
});
