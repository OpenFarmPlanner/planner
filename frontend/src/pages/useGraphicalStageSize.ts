import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';

const MIN_STAGE_SIZE = 1;
const MIN_USABLE_STAGE_HEIGHT = 96;
const FALLBACK_GUTTER = 8;

export function getGraphicalPortalContainer(): HTMLElement {
  return document.fullscreenElement instanceof HTMLElement ? document.fullscreenElement : document.body;
}

export interface GraphicalStageSize {
  stageWidth: number;
  stageHeight: number;
  /** True once the active canvas element has been measured for the current location and fullscreen mode. */
  stageMeasured: boolean;
  /** The location whose canvas is currently fullscreen, or null. */
  fullscreenLocationId: number | null;
  /** Wraps every location canvas; its width sets the stage width when not fullscreen. */
  containerRef: RefObject<HTMLDivElement | null>;
  /** One DOM node per location, assigned in render and read when going fullscreen. */
  locationCanvasRefs: RefObject<Record<number, HTMLDivElement | null>>;
  toggleFullscreen: (locationId: number) => Promise<void>;
}

export const GRAPHIC_CONTROL_LAYOUT_EVENT = 'graphic-control-layout';
export const GRAPHIC_SMALL_VIEWPORT_HEIGHT_VAR = '--graphic-small-viewport-height';

function readSmallViewportHeight(probe: HTMLElement | null): number | null {
  const override = Number.parseFloat(
    getComputedStyle(document.documentElement).getPropertyValue(GRAPHIC_SMALL_VIEWPORT_HEIGHT_VAR).trim(),
  );
  if (Number.isFinite(override) && override > 0) {
    return override;
  }
  const height = probe?.getBoundingClientRect().height ?? 0;
  return height > 0 ? height : null;
}

/** Reserve the measured space of a hint or editor while its element is mounted. */
export function useGraphicControlHeight() {
  const [height, setHeight] = useState(0);
  const observer = useRef<ResizeObserver | null>(null);
  const nodeRef = useRef<HTMLElement | null>(null);
  const measure = useCallback(() => {
    setHeight(nodeRef.current?.offsetHeight ?? 0);
  }, []);
  const ref = useCallback((node: HTMLElement | null) => {
    nodeRef.current?.removeEventListener(GRAPHIC_CONTROL_LAYOUT_EVENT, measure);
    observer.current?.disconnect();
    observer.current = null;
    nodeRef.current = node;
    if (!node) {
      setHeight(0);
      return;
    }
    measure();
    node.addEventListener(GRAPHIC_CONTROL_LAYOUT_EVENT, measure);
    if (typeof ResizeObserver !== 'undefined') {
      observer.current = new ResizeObserver(measure);
      observer.current.observe(node);
    }
  }, [measure]);
  return [height, ref, measure] as const;
}

/**
 * How large the Konva stages are drawn, and which location is fullscreen.
 *
 * The two answers are one concern: entering fullscreen means measuring the
 * fullscreen element instead of the page container, so the resize handler has
 * to re-run whenever that changes. Fullscreen is tracked from the browser's own
 * `fullscreenchange` event rather than from the toggle, so leaving via Escape or
 * the browser chrome is noticed too.
 */
export function useGraphicalStageSize(selectedLocationId?: number | null, ready = true): GraphicalStageSize {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const locationCanvasRefs = useRef<Record<number, HTMLDivElement | null>>({});
  const [fullscreen, setFullscreen] = useState(false);
  const fullscreenLocationId = fullscreen ? selectedLocationId ?? null : null;
  const currentLocationId = selectedLocationId ?? null;
  const isFullscreen = fullscreenLocationId !== null;
  const [stageWidth, setStageWidth] = useState(() => Math.max(MIN_STAGE_SIZE, window.innerWidth - FALLBACK_GUTTER * 2));
  const [stageHeight, setStageHeight] = useState(() => Math.max(MIN_USABLE_STAGE_HEIGHT, window.innerHeight - FALLBACK_GUTTER * 2));
  const [measured, setMeasured] = useState<{ locationId: number | null; fullscreen: boolean } | null>(null);
  if (!ready && measured !== null) setMeasured(null);
  const stageMeasured = ready && measured !== null
    && measured.locationId === currentLocationId
    && measured.fullscreen === isFullscreen;

  useLayoutEffect(() => {
    if (!ready) return;
    const getCanvas = () => (selectedLocationId == null ? null : locationCanvasRefs.current[selectedLocationId])
      ?? Object.values(locationCanvasRefs.current).find(node => node !== null);
    const container = containerRef.current;
    const canvas = getCanvas();
    const header = document.querySelector('header');
    const main = container?.closest('main');
    let svhProbe: HTMLDivElement | null = null;
    if (!isFullscreen) {
      svhProbe = document.createElement('div');
      svhProbe.setAttribute('aria-hidden', 'true');
      svhProbe.style.position = 'fixed';
      svhProbe.style.top = '0';
      svhProbe.style.left = '0';
      svhProbe.style.width = '0';
      svhProbe.style.height = `var(${GRAPHIC_SMALL_VIEWPORT_HEIGHT_VAR}, 100svh)`;
      svhProbe.style.visibility = 'hidden';
      svhProbe.style.pointerEvents = 'none';
      document.body.appendChild(svhProbe);
    }
    const measure = (): void => {
      const fullscreenCanvas = fullscreenLocationId === null ? null : locationCanvasRefs.current[fullscreenLocationId];
      const activeCanvas = fullscreenCanvas ?? getCanvas();
      const target = activeCanvas ?? containerRef.current;
      const width = target?.clientWidth || window.innerWidth - FALLBACK_GUTTER * 2;
      const viewport = window.visualViewport;
      const borders = target ? Math.max(0, target.offsetHeight - target.clientHeight) : 0;
      setStageWidth(Math.max(MIN_STAGE_SIZE, Math.floor(width)));
      if (fullscreenCanvas) {
        const top = Math.max(0, fullscreenCanvas.getBoundingClientRect().top - (viewport?.offsetTop ?? 0));
        const available = viewport?.height ?? window.innerHeight;
        setStageHeight(Math.max(MIN_STAGE_SIZE, Math.floor(available - top - borders)));
      } else {
        const top = Math.max(0, Math.round((target?.getBoundingClientRect().top ?? 0) + window.scrollY));
        const dynamicHeight = viewport?.height ?? window.innerHeight;
        const smallHeight = readSmallViewportHeight(svhProbe);
        const available = smallHeight === null ? dynamicHeight : Math.min(smallHeight, dynamicHeight);
        const bottomGutter = main ? Number.parseFloat(getComputedStyle(main).paddingBottom) || FALLBACK_GUTTER : FALLBACK_GUTTER;
        setStageHeight(Math.max(MIN_USABLE_STAGE_HEIGHT, Math.floor(available - top - bottomGutter - borders)));
      }
      if (activeCanvas && activeCanvas.clientWidth > 0) {
        setMeasured(current => (
          current?.locationId === currentLocationId && current.fullscreen === isFullscreen
            ? current
            : { locationId: currentLocationId, fullscreen: isFullscreen }
        ));
      }
    };
    measure();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    for (const node of new Set([container, canvas, main, header, svhProbe])) if (node) observer?.observe(node);
    window.addEventListener('resize', measure);
    window.visualViewport?.addEventListener('resize', measure);
    if (isFullscreen) {
      window.visualViewport?.addEventListener('scroll', measure);
    }
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', measure);
      window.visualViewport?.removeEventListener('resize', measure);
      if (isFullscreen) {
        window.visualViewport?.removeEventListener('scroll', measure);
      }
      svhProbe?.remove();
    };
  }, [currentLocationId, fullscreenLocationId, isFullscreen, ready, selectedLocationId]);

  useEffect(() => {
    const handleFullscreenChange = (): void => {
      setFullscreen(Boolean(containerRef.current && document.fullscreenElement === containerRef.current));
    };

    document.addEventListener('fullscreenchange', handleFullscreenChange);
    return () =>
      document.removeEventListener('fullscreenchange', handleFullscreenChange);
  }, []);

  const toggleFullscreen = useCallback(async (locationId: number): Promise<void> => {
    const canvas = locationCanvasRefs.current[locationId];
    const target = containerRef.current ?? canvas;
    if (!target) {
      return;
    }

    try {
      if (document.fullscreenElement === target) {
        await document.exitFullscreen();
        return;
      }

      if (!document.fullscreenElement && target.requestFullscreen) {
        await target.requestFullscreen();
      }
    } catch (fullscreenError) {
      console.error('Failed to toggle fullscreen', fullscreenError);
    }
  }, []);

  return {
    stageWidth,
    stageHeight,
    stageMeasured,
    fullscreenLocationId,
    containerRef,
    locationCanvasRefs,
    toggleFullscreen,
  };
}
