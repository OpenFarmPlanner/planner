import type Konva from 'konva';
import type { KonvaEventObject } from 'konva/lib/Node';
import { BED_DETAIL_ROW_TOP, type BedLabelGeometry } from './graphicalBedLabelLayout';
import type { Point } from './graphicalFieldsGeometry';
import type { Position, Rect } from './graphicalLayoutUtils';
import { GRAPHICAL_DRAG_DISTANCE } from './useGraphicalObjectInteraction';

/** Minimum touch target dimension in CSS pixels for parcel name labels (#2742). */
export const PARCEL_NAME_TOUCH_MIN_PX = 44;
/** Only the drawn bed name text counts — never the full bed width or rows below (#2742). */
const BED_NAME_HIT_PAD_PX = 0;

export interface AreaNameTarget {
  key: string;
  kind: 'field' | 'bed';
  id: number;
  /** Exact visual box of the drawn name in stage screen pixels. */
  rect: Rect;
  /** Expanded touch target in stage screen pixels (parcel names only, never covering a leader line). */
  touchRect?: Rect;
  /** True when the parcel name is placed outside its parcel with a leader line. */
  outside?: boolean;
}

export function pointInRect(point: Point, rect: Rect): boolean {
  return point.x >= rect.x && point.x <= rect.x + rect.width
    && point.y >= rect.y && point.y <= rect.y + rect.height;
}

/**
 * Exact screen-pixel hit box of a bed's drawn name text (#2742).
 * Only the measured drawn text counts — never the full bed width and never the crop/task rows below it.
 */
export function bedNameHitRect(
  footprint: Rect,
  label: NonNullable<BedLabelGeometry['name']>,
  measuredTextWidth: number,
  hasRows: boolean,
  scale: number,
): Rect | null {
  const drawnWidth = Math.min(label.width, Math.ceil(measuredTextWidth));
  if (!(drawnWidth > 0) || !(label.height > 0)) return null;
  const textX = footprint.x + label.x * scale;
  const textY = footprint.y + label.top;
  const left = Math.max(footprint.x, textX - BED_NAME_HIT_PAD_PX);
  const right = Math.min(footprint.x + footprint.width, textX + drawnWidth + BED_NAME_HIT_PAD_PX);
  const top = Math.max(footprint.y, textY - BED_NAME_HIT_PAD_PX);
  const bottomLimit = hasRows
    ? Math.min(footprint.y + footprint.height, footprint.y + BED_DETAIL_ROW_TOP - 1)
    : footprint.y + footprint.height;
  const bottom = Math.min(bottomLimit, textY + label.height + BED_NAME_HIT_PAD_PX);
  const width = right - left;
  const height = bottom - top;
  return width > 0 && height > 0 ? { x: left, y: top, width, height } : null;
}

/**
 * Expands a parcel name pill to at least 44×44 px for touch without changing how it looks (#2742).
 * When a leader line is present, expansion goes away from the leader edge so the leader line is never a target.
 */
export function parcelNameTouchRect(
  rect: Rect,
  leader?: readonly [Position, Position],
): Rect {
  const extraW = Math.max(0, PARCEL_NAME_TOUCH_MIN_PX - rect.width);
  const extraH = Math.max(0, PARCEL_NAME_TOUCH_MIN_PX - rect.height);
  if (!extraW && !extraH) return rect;
  if (!leader) {
    return {
      x: rect.x - extraW / 2,
      y: rect.y - extraH / 2,
      width: rect.width + extraW,
      height: rect.height + extraH,
    };
  }
  const [start, end] = leader;
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  if (Math.abs(dy) >= Math.abs(dx)) {
    // Leader attaches to the bottom edge (label above parcel, dy < 0) or top edge (label below parcel, dy > 0).
    const aboveParcel = dy < 0;
    return {
      x: rect.x - extraW / 2,
      y: aboveParcel ? rect.y - extraH : rect.y,
      width: rect.width + extraW,
      height: rect.height + extraH,
    };
  }
  // Leader attaches to the right edge (label left of parcel, dx < 0) or left edge (label right of parcel, dx > 0).
  const leftOfParcel = dx < 0;
  return {
    x: leftOfParcel ? rect.x - extraW : rect.x,
    y: rect.y - extraH / 2,
    width: rect.width + extraW,
    height: rect.height + extraH,
  };
}

/**
 * Resolves a stage screen-pixel point against drawn parcel and bed names (#2742).
 * Pass 1 checks exact visual rects (parcel names above bed names).
 * Pass 2 (touch only) checks expanded parcel-name touch targets, keeping inside/gap expansion
 * from stealing taps that land on beds or plantings.
 */
export function hitAreaNameTarget(
  point: Point,
  targets: readonly AreaNameTarget[],
  options: { touch: boolean; allowExpandedInside: boolean },
): AreaNameTarget | null {
  for (const target of targets) {
    if (target.kind === 'field' && pointInRect(point, target.rect)) return target;
  }
  for (const target of targets) {
    if (target.kind === 'bed' && pointInRect(point, target.rect)) return target;
  }
  if (!options.touch) return null;
  for (const target of targets) {
    if (target.kind !== 'field' || !target.touchRect) continue;
    if (!target.outside && !options.allowExpandedInside) continue;
    if (pointInRect(point, target.touchRect)) return target;
  }
  return null;
}

/** Screen-pixel pointer position on the Konva stage from a mouse or touch Konva event. */
export function stagePointerFromEvent(event: KonvaEventObject<MouseEvent | TouchEvent>): Point | null {
  const stage = event.target?.getStage?.();
  if (!stage) return null;
  if (typeof stage.getContent === 'function' && event.evt) {
    const native = event.evt;
    const source = 'touches' in native ? (native.touches[0] ?? native.changedTouches[0]) : native;
    if (source && typeof source.clientX === 'number' && typeof source.clientY === 'number') {
      const rect = stage.getContent()?.getBoundingClientRect?.();
      if (rect && rect.width > 0 && rect.height > 0 && typeof stage.width === 'function' && typeof stage.height === 'function') {
        return {
          x: ((source.clientX - rect.left) / rect.width) * stage.width(),
          y: ((source.clientY - rect.top) / rect.height) * stage.height(),
        };
      }
    }
  }
  return typeof stage.getPointerPosition === 'function' ? stage.getPointerPosition() : null;
}

/**
 * Tracks a press that started on a parcel name in Edit areas across window events (#2742),
 * matching `trackGraphicalMouseBox` for mouse and adding single-touch tracking that cancels on pinch.
 */
export function trackGraphicalAreaNameDrag(
  stage: Konva.Stage,
  press: MouseEvent | TouchEvent,
  handlers: {
    start: (worldStart: Point, worldCurrent: Point, event: MouseEvent | TouchEvent) => boolean;
    move: (worldCurrent: Point, event: MouseEvent | TouchEvent) => void;
    end: (worldCurrent: Point | null, event: MouseEvent | TouchEvent) => void;
    cancel: () => void;
  },
): () => void {
  const isTouch = 'touches' in press;
  const startTouch = isTouch ? press.touches[0] : null;
  const touchId = startTouch?.identifier ?? null;
  const startClient = isTouch
    ? (startTouch ? { x: startTouch.clientX, y: startTouch.clientY } : null)
    : { x: press.clientX, y: press.clientY };
  if (!startClient) return () => undefined;

  const events = new AbortController();
  const options = { capture: true, signal: events.signal };
  let dragging = false;
  let finished = false;

  const worldPointAt = (clientX: number, clientY: number): Point | null => {
    const rect = stage.getContent().getBoundingClientRect();
    if (!(rect.width > 0 && rect.height > 0)) return null;
    const x = ((clientX - rect.left) / rect.width) * stage.width();
    const y = ((clientY - rect.top) / rect.height) * stage.height();
    return stage.getAbsoluteTransform().copy().invert().point({ x, y });
  };
  const worldStart = worldPointAt(startClient.x, startClient.y);
  if (!worldStart) return () => undefined;

  const abort = () => {
    if (finished) return;
    finished = true;
    events.abort();
  };
  const cancel = () => {
    if (finished) return;
    abort();
    handlers.cancel();
  };

  const suppressNextClick = () => {
    const suppressClick = (click: MouseEvent) => {
      if (click.detail === 0) return;
      click.preventDefault();
      click.stopImmediatePropagation();
    };
    window.addEventListener('click', suppressClick, { capture: true, once: true });
    window.setTimeout(() => window.removeEventListener('click', suppressClick, true), 0);
  };

  const maybeStart = (clientX: number, clientY: number, event: MouseEvent | TouchEvent): boolean => {
    if (dragging) return true;
    if (Math.hypot(clientX - startClient.x, clientY - startClient.y) <= GRAPHICAL_DRAG_DISTANCE) return false;
    const current = worldPointAt(clientX, clientY);
    if (!current || !handlers.start(worldStart, current, event)) {
      cancel();
      return false;
    }
    dragging = true;
    return true;
  };

  if (isTouch) {
    const findTouch = (list: TouchList): Touch | null => {
      for (let i = 0; i < list.length; i += 1) {
        if (list[i].identifier === touchId) return list[i];
      }
      return null;
    };
    window.addEventListener('touchstart', event => {
      if (event.touches.length > 1) cancel();
    }, options);
    window.addEventListener('touchmove', event => {
      if (event.touches.length > 1) {
        cancel();
        return;
      }
      const touch = findTouch(event.touches);
      if (!touch) return;
      // Prevent native page scroll on the very first touchmove so the browser does not cancel the drag (#2742).
      if (event.cancelable) event.preventDefault();
      if (!dragging) {
        maybeStart(touch.clientX, touch.clientY, event);
        return;
      }
      const current = worldPointAt(touch.clientX, touch.clientY);
      if (current) handlers.move(current, event);
    }, { capture: true, passive: false, signal: events.signal });
    window.addEventListener('touchend', event => {
      const touch = findTouch(event.changedTouches);
      if (!touch) return;
      abort();
      if (dragging) {
        if (event.cancelable) event.preventDefault();
        suppressNextClick();
      }
      handlers.end(dragging ? worldPointAt(touch.clientX, touch.clientY) : null, event);
    }, options);
    window.addEventListener('touchcancel', cancel, options);
  } else {
    window.addEventListener('mousemove', event => {
      if (!(event.buttons & 1)) {
        cancel();
        return;
      }
      if (!dragging) {
        if (!maybeStart(event.clientX, event.clientY, event)) return;
        event.preventDefault();
        return;
      }
      event.preventDefault();
      const current = worldPointAt(event.clientX, event.clientY);
      if (current) handlers.move(current, event);
    }, options);
    window.addEventListener('mouseup', event => {
      if (event.button !== 0) return;
      if (!dragging) maybeStart(event.clientX, event.clientY, event);
      abort();
      if (dragging) {
        event.preventDefault();
        event.stopPropagation();
        suppressNextClick();
      }
      handlers.end(dragging ? worldPointAt(event.clientX, event.clientY) : null, event);
    }, options);
  }

  const cancelPointer = (event: PointerEvent) => {
    if ((isTouch ? event.pointerType === 'touch' : event.pointerType !== 'touch') && event.isPrimary !== false) {
      cancel();
    }
  };
  window.addEventListener('pointercancel', cancelPointer, options);
  window.addEventListener('blur', cancel, { signal: events.signal });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) cancel();
  }, options);
  window.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    event.stopImmediatePropagation();
    cancel();
  }, options);

  return abort;
}
