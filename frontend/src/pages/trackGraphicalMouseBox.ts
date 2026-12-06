import type Konva from 'konva';
import { GRAPHICAL_DRAG_DISTANCE } from './useGraphicalObjectInteraction';

type Point = { x: number; y: number };

/** Konva's mouse events stop at its content. Track just this eligible press on the window. */
export function trackGraphicalMouseBox(stage: Konva.Stage, press: MouseEvent, immediate: boolean, handlers: {
  start: () => void;
  move: (point: Point) => void;
  end: (point: Point | null) => void;
  cancel: () => void;
}) {
  const events = new AbortController();
  const options = { capture: true, signal: events.signal };
  let dragging = immediate;
  const cancel = () => {
    events.abort();
    handlers.cancel();
  };
  const pointAt = (event: MouseEvent) => {
    const rect = stage.getContent().getBoundingClientRect();
    const x = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width)) * stage.width();
    const y = Math.max(0, Math.min(1, (event.clientY - rect.top) / rect.height)) * stage.height();
    return stage.getAbsoluteTransform().copy().invert().point({ x, y });
  };
  const updateDrag = (event: MouseEvent) => {
    if (!dragging && Math.hypot(event.clientX - press.clientX, event.clientY - press.clientY) > GRAPHICAL_DRAG_DISTANCE) {
      dragging = true;
      handlers.start();
    }
  };
  window.addEventListener('mousemove', event => {
    if (!(event.buttons & 1)) { cancel(); return; }
    updateDrag(event);
    if (dragging) {
      event.preventDefault();
      handlers.move(pointAt(event));
    }
  }, options);
  window.addEventListener('mouseup', event => {
    if (event.button !== 0) return;
    updateDrag(event);
    events.abort();
    if (dragging) {
      event.preventDefault();
      // Konva must not synthesize a click or finish the same box a second time.
      event.stopPropagation();
      // The browser may still emit a DOM click on the shared ancestor of the press and release.
      const suppressClick = (click: MouseEvent) => {
        if (click.detail === 0) return;
        click.preventDefault();
        click.stopImmediatePropagation();
      };
      window.addEventListener('click', suppressClick, { capture: true, once: true });
      window.setTimeout(() => window.removeEventListener('click', suppressClick, true), 0);
    }
    handlers.end(dragging ? pointAt(event) : null);
  }, options);
  const cancelPointer = (event: PointerEvent) => {
    if (event.pointerType !== 'touch' && event.isPrimary !== false) cancel();
  };
  window.addEventListener('pointercancel', cancelPointer, options);
  window.addEventListener('lostpointercapture', cancelPointer, options);
  window.addEventListener('blur', cancel, { signal: events.signal });
  document.addEventListener('visibilitychange', () => { if (document.hidden) cancel(); }, options);
  window.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    event.stopImmediatePropagation();
    cancel();
  }, options);
  if (immediate) handlers.start();
  return cancel;
}
