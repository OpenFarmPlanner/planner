import { useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import type Konva from 'konva';

export interface GraphicalPanPoint { x: number; y: number }

export interface GraphicalExplicitPanHandlers {
  /** The workspace focus guard: whether Space pressed on this target may arm the Space pan. */
  acceptsSpace: (target: Element | null) => boolean;
  /** Whether a pan may start on this canvas now. */
  canStart: (locationId: number) => boolean;
  /** Whether the hand tool is on, so a primary drag pans without Space (#2345). */
  handTool: () => boolean;
  onStart: (locationId: number, pointer: GraphicalPanPoint) => void;
  onMove: (locationId: number, pointer: GraphicalPanPoint) => void;
  onEnd: (locationId: number) => void;
}

type PanSource = 'middle' | 'space' | 'hand';
const BUTTON_MASK: Record<PanSource, number> = { middle: 4, space: 1, hand: 1 };
/** Controls that use Space themselves keep it, even inside the workspace. */
const SPACE_OWNERS = 'button, a[href], input, select, textarea, summary, [contenteditable=""], [contenteditable="true"], '
  + '[role="button"], [role="checkbox"], [role="radio"], [role="switch"], [role="tab"], [role="slider"], '
  + '[role="option"], [role="menuitem"], [role="combobox"], [role="treeitem"]';

export function isSpaceKey(event: Pick<KeyboardEvent, 'key' | 'code'>): boolean {
  return event.code === 'Space' || event.key === ' ';
}

export function spaceBelongsToControl(target: Element | null): boolean {
  return Boolean(target?.closest(SPACE_OWNERS));
}

interface Attached { stage: Konva.Stage; detach: () => void }
interface ActivePan { locationId: number; pointerId: number; source: PanSource; container: HTMLElement; content: HTMLElement }

/**
 * Mouse and trackpad pan for Graphic (#2115): middle-button drag, Space + primary drag, or a
 * primary drag with the hand tool on (#2345), also over objects. The pan claims the press in the capture phase on the stage container,
 * so Konva never starts a click, selection, context action or object drag for it.
 * Touch is left to the stage's own one-finger pan and pinch.
 */
export function useGraphicalExplicitPan(handlers: GraphicalExplicitPanHandlers) {
  const handlersRef = useRef(handlers);
  useLayoutEffect(() => { handlersRef.current = handlers; });
  const attached = useRef(new Map<number, Attached>());
  const active = useRef<ActivePan | null>(null);
  const spaceHeld = useRef(false);

  const showCursor = useCallback(() => {
    attached.current.forEach(({ stage }, locationId) => {
      const panning = active.current?.locationId === locationId;
      const ready = spaceHeld.current || handlersRef.current.handTool();
      stage.getContent().style.cursor = panning ? 'grabbing' : ready ? 'grab' : '';
    });
  }, []);

  const end = useCallback(() => {
    const current = active.current;
    if (!current) return;
    active.current = null;
    if (current.container.hasPointerCapture?.(current.pointerId)) current.container.releasePointerCapture(current.pointerId);
    showCursor();
    handlersRef.current.onEnd(current.locationId);
  }, [showCursor]);

  const setSpace = useCallback((held: boolean) => {
    if (spaceHeld.current === held) return;
    spaceHeld.current = held;
    if (!held && active.current?.source === 'space') end();
    showCursor();
  }, [end, showCursor]);

  const attach = useCallback((locationId: number, stage: Konva.Stage) => {
    const container = stage.container();
    const content = stage.getContent();
    const pointerAt = (event: MouseEvent): GraphicalPanPoint => {
      const rect = content.getBoundingClientRect();
      const scaleX = content.clientWidth ? rect.width / content.clientWidth : 1;
      const scaleY = content.clientHeight ? rect.height / content.clientHeight : 1;
      return { x: (event.clientX - rect.left) / (scaleX || 1), y: (event.clientY - rect.top) / (scaleY || 1) };
    };
    const ownsEvent = (event: PointerEvent) => active.current?.container === container
      && active.current.pointerId === event.pointerId;
    const claim = (event: Event) => {
      event.preventDefault();
      event.stopPropagation();
    };
    const onPointerDown = (event: PointerEvent) => {
      if (event.pointerType === 'touch' || active.current) return;
      const source: PanSource | null = event.button === 1 ? 'middle'
        : event.button !== 0 ? null : spaceHeld.current ? 'space' : handlersRef.current.handTool() ? 'hand' : null;
      // Another held button means another gesture already owns the canvas.
      if (!source || event.buttons !== BUTTON_MASK[source] || !handlersRef.current.canStart(locationId)) return;
      claim(event);
      try { container.setPointerCapture(event.pointerId); } catch { /* Synthetic pointers cannot be captured. */ }
      active.current = { locationId, pointerId: event.pointerId, source, container, content };
      showCursor();
      handlersRef.current.onStart(locationId, pointerAt(event));
    };
    const onPointerMove = (event: PointerEvent) => {
      if (!ownsEvent(event)) return;
      claim(event);
      handlersRef.current.onMove(locationId, pointerAt(event));
    };
    const onPointerUp = (event: PointerEvent) => {
      if (!ownsEvent(event)) return;
      claim(event);
      end();
    };
    const onPointerCancel = (event: PointerEvent) => {
      if (ownsEvent(event)) end();
    };
    // The compatibility mouse events of a claimed press, and the browser's middle-click autoscroll.
    const onMouse = (event: MouseEvent) => {
      if (active.current?.container === container) claim(event);
      else if (event.type === 'mousedown' && event.button === 1) event.preventDefault();
    };
    const pointerEvents = ['pointermove', 'pointerup'] as const;
    const mouseEvents = ['mousedown', 'mousemove', 'mouseup', 'auxclick'] as const;
    container.addEventListener('pointerdown', onPointerDown, true);
    pointerEvents.forEach(type => container.addEventListener(type, type === 'pointerup' ? onPointerUp : onPointerMove, true));
    container.addEventListener('pointercancel', onPointerCancel, true);
    container.addEventListener('lostpointercapture', onPointerCancel, true);
    mouseEvents.forEach(type => container.addEventListener(type, onMouse, true));
    return () => {
      container.removeEventListener('pointerdown', onPointerDown, true);
      pointerEvents.forEach(type => container.removeEventListener(type, type === 'pointerup' ? onPointerUp : onPointerMove, true));
      container.removeEventListener('pointercancel', onPointerCancel, true);
      container.removeEventListener('lostpointercapture', onPointerCancel, true);
      mouseEvents.forEach(type => container.removeEventListener(type, onMouse, true));
      content.style.cursor = '';
      if (active.current?.container === container) end();
    };
  }, [end, showCursor]);

  /** Reconciles the listeners with the mounted stages; call after every render. */
  const sync = useCallback((stages: Record<number, Konva.Stage | null>) => {
    attached.current.forEach((entry, locationId) => {
      if (stages[locationId] === entry.stage) return;
      entry.detach();
      attached.current.delete(locationId);
    });
    Object.entries(stages).forEach(([key, stage]) => {
      const locationId = Number(key);
      if (!stage || attached.current.has(locationId)) return;
      attached.current.set(locationId, { stage, detach: attach(locationId, stage) });
    });
    showCursor();
  }, [attach, showCursor]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && active.current) {
        claimKey(event);
        end();
        return;
      }
      if (!isSpaceKey(event) || event.ctrlKey || event.metaKey || event.altKey) return;
      if (spaceHeld.current) {
        event.preventDefault();
        return;
      }
      const target = event.target instanceof Element ? event.target : null;
      if (event.repeat || spaceBelongsToControl(target) || !handlersRef.current.acceptsSpace(target)) return;
      event.preventDefault();
      setSpace(true);
    };
    const onKeyUp = (event: KeyboardEvent) => {
      if (!isSpaceKey(event) || !spaceHeld.current) return;
      event.preventDefault();
      setSpace(false);
    };
    const release = () => {
      setSpace(false);
      end();
    };
    const onVisibility = () => { if (document.visibilityState === 'hidden') release(); };
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('keyup', onKeyUp, true);
    window.addEventListener('blur', release);
    document.addEventListener('visibilitychange', onVisibility);
    const entries = attached.current;
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('keyup', onKeyUp, true);
      window.removeEventListener('blur', release);
      document.removeEventListener('visibilitychange', onVisibility);
      entries.forEach(entry => entry.detach());
      entries.clear();
    };
  }, [end, setSpace]);

  return { sync, isPanning: () => active.current !== null };
}

function claimKey(event: KeyboardEvent) {
  event.preventDefault();
  event.stopPropagation();
}
