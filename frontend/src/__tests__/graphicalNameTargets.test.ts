import { describe, expect, it, vi } from 'vitest';
import type Konva from 'konva';
import {
  bedNameHitRect, hitAreaNameTarget, PARCEL_NAME_TOUCH_MIN_PX, parcelNameTouchRect,
  pointInRect, trackGraphicalAreaNameDrag, type AreaNameTarget,
} from '../pages/graphicalNameTargets';
import { BED_DETAIL_ROW_TOP } from '../pages/graphicalBedLabelLayout';

describe('bedNameHitRect', () => {
  it('covers only the drawn text width and stays above detail rows', () => {
    const footprint = { x: 100, y: 50, width: 220, height: 80 };
    const label = { x: 2, y: 2, width: 212, height: 12, fontSize: 12, rotation: 0, compact: false, top: 4 };
    const hit = bedNameHitRect(footprint, label, 36, true, 2);

    expect(hit).not.toBeNull();
    // Text starts at 100 + 2*2 = 104, drawn width 36 -> right <= 142 (far narrower than bed width 220).
    expect(hit!.x).toBe(102);
    expect(hit!.x + hit!.width).toBe(142);
    // Must stay strictly above BED_DETAIL_ROW_TOP (50 + 19 = 69).
    expect(hit!.y + hit!.height).toBeLessThan(footprint.y + BED_DETAIL_ROW_TOP);
    // Point on drawn text hits; point to the right on the same bed does not; point in crop row below does not.
    expect(pointInRect({ x: 120, y: 58 }, hit!)).toBe(true);
    expect(pointInRect({ x: 210, y: 58 }, hit!)).toBe(false);
    expect(pointInRect({ x: 120, y: footprint.y + BED_DETAIL_ROW_TOP + 2 }, hit!)).toBe(false);
  });

  it('clamps measured text width to the available label width', () => {
    const footprint = { x: 10, y: 20, width: 60, height: 24 };
    const label = { x: 4, y: 6, width: 52, height: 11, fontSize: 11, rotation: 0, compact: true, top: 6 };
    const hit = bedNameHitRect(footprint, label, 180, false, 1);

    expect(hit).not.toBeNull();
    expect(hit!.x).toBe(12);
    expect(hit!.x + hit!.width).toBe(68);
  });
});

describe('parcelNameTouchRect', () => {
  it('expands above-parcel outside labels upward without covering the leader line', () => {
    const rect = { x: 100, y: 60, width: 80, height: 20 };
    const leader = [{ x: 140, y: 89 }, { x: 140, y: 80 }] as const;
    const touch = parcelNameTouchRect(rect, leader);

    expect(touch.height).toBeGreaterThanOrEqual(PARCEL_NAME_TOUCH_MIN_PX);
    expect(touch.width).toBe(80);
    expect(touch.y + touch.height).toBe(80);
    // Midpoint of the leader line (y = 84.5) must never be inside the touch target.
    expect(pointInRect({ x: 140, y: 84.5 }, touch)).toBe(false);
    // Center of label and space directly above it are inside.
    expect(pointInRect({ x: 140, y: 70 }, touch)).toBe(true);
    expect(pointInRect({ x: 140, y: 45 }, touch)).toBe(true);
  });

  it('expands below-parcel outside labels downward without covering the leader line', () => {
    const rect = { x: 100, y: 200, width: 80, height: 20 };
    const leader = [{ x: 140, y: 191 }, { x: 140, y: 200 }] as const;
    const touch = parcelNameTouchRect(rect, leader);

    expect(touch.height).toBeGreaterThanOrEqual(PARCEL_NAME_TOUCH_MIN_PX);
    expect(touch.y).toBe(200);
    expect(pointInRect({ x: 140, y: 195 }, touch)).toBe(false);
    expect(pointInRect({ x: 140, y: 235 }, touch)).toBe(true);
  });

  it('expands left-of-parcel and right-of-parcel outside labels away from the leader', () => {
    const leftRect = { x: 40, y: 100, width: 30, height: 20 };
    const leftLeader = [{ x: 79, y: 110 }, { x: 70, y: 110 }] as const;
    const leftTouch = parcelNameTouchRect(leftRect, leftLeader);
    expect(leftTouch.width).toBeGreaterThanOrEqual(PARCEL_NAME_TOUCH_MIN_PX);
    expect(leftTouch.height).toBeGreaterThanOrEqual(PARCEL_NAME_TOUCH_MIN_PX);
    expect(leftTouch.x + leftTouch.width).toBe(70);
    expect(pointInRect({ x: 74, y: 110 }, leftTouch)).toBe(false);

    const rightRect = { x: 200, y: 100, width: 30, height: 20 };
    const rightLeader = [{ x: 191, y: 110 }, { x: 200, y: 110 }] as const;
    const rightTouch = parcelNameTouchRect(rightRect, rightLeader);
    expect(rightTouch.width).toBeGreaterThanOrEqual(PARCEL_NAME_TOUCH_MIN_PX);
    expect(rightTouch.x).toBe(200);
    expect(pointInRect({ x: 195, y: 110 }, rightTouch)).toBe(false);
  });
});

describe('hitAreaNameTarget', () => {
  const outsideParcel: AreaNameTarget = {
    key: 'field:1', kind: 'field', id: 1,
    rect: { x: 100, y: 60, width: 80, height: 20 },
    touchRect: { x: 100, y: 36, width: 80, height: 44 },
    outside: true,
  };
  const insideParcel: AreaNameTarget = {
    key: 'field:2', kind: 'field', id: 2,
    rect: { x: 300, y: 100, width: 70, height: 20 },
    touchRect: { x: 300, y: 88, width: 70, height: 44 },
    outside: false,
  };
  const bed: AreaNameTarget = {
    key: 'bed:10', kind: 'bed', id: 10,
    rect: { x: 105, y: 105, width: 42, height: 16 },
  };
  const targets = [outsideParcel, insideParcel, bed];

  it('prefers exact visual parcel names over bed names and ignores expanded touch rects on mouse', () => {
    expect(hitAreaNameTarget({ x: 120, y: 70 }, targets, { touch: false, allowExpandedInside: true })?.key).toBe('field:1');
    expect(hitAreaNameTarget({ x: 120, y: 112 }, targets, { touch: false, allowExpandedInside: true })?.key).toBe('bed:10');
    // Expanded area above outsideParcel does not hit on mouse.
    expect(hitAreaNameTarget({ x: 120, y: 45 }, targets, { touch: false, allowExpandedInside: true })).toBeNull();
  });

  it('uses expanded touch targets on touch while protecting inside beds/plantings', () => {
    // Outside parcel expanded touch area always hits on touch, even if allowExpandedInside is false.
    expect(hitAreaNameTarget({ x: 120, y: 45 }, targets, { touch: true, allowExpandedInside: false })?.key).toBe('field:1');
    // Inside parcel expanded touch area only hits when allowExpandedInside is true.
    expect(hitAreaNameTarget({ x: 320, y: 92 }, targets, { touch: true, allowExpandedInside: false })).toBeNull();
    expect(hitAreaNameTarget({ x: 320, y: 92 }, targets, { touch: true, allowExpandedInside: true })?.key).toBe('field:2');
  });
});

describe('trackGraphicalAreaNameDrag', () => {
  function mockStage(scale = 2, offsetX = 10, offsetY = 20): Konva.Stage {
    const content = {
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 400, height: 300 }),
    };
    const transform = {
      copy: () => ({
        invert: () => ({
          point: ({ x, y }: { x: number; y: number }) => ({
            x: (x - offsetX) / scale,
            y: (y - offsetY) / scale,
          }),
        }),
      }),
    };
    return {
      width: () => 400,
      height: () => 300,
      getContent: () => content,
      getAbsoluteTransform: () => transform,
    } as unknown as Konva.Stage;
  }

  it('does not start a drag for a short mouse click', () => {
    const start = vi.fn(() => true);
    const move = vi.fn();
    const end = vi.fn();
    const cancel = vi.fn();

    trackGraphicalAreaNameDrag(mockStage(), new MouseEvent('mousedown', { button: 0, clientX: 50, clientY: 60 }), {
      start, move, end, cancel,
    });
    window.dispatchEvent(new MouseEvent('mousemove', { buttons: 1, clientX: 53, clientY: 62 }));
    window.dispatchEvent(new MouseEvent('mouseup', { button: 0, clientX: 53, clientY: 62 }));

    expect(start).not.toHaveBeenCalled();
    expect(move).not.toHaveBeenCalled();
    expect(end).toHaveBeenCalledWith(null, expect.any(MouseEvent));
    expect(cancel).not.toHaveBeenCalled();
  });

  it('starts, tracks and finishes a mouse drag past the drag distance threshold', () => {
    const start = vi.fn(() => true);
    const move = vi.fn();
    const end = vi.fn();
    const cancel = vi.fn();

    trackGraphicalAreaNameDrag(mockStage(2, 10, 20), new MouseEvent('mousedown', { button: 0, clientX: 50, clientY: 60 }), {
      start, move, end, cancel,
    });
    window.dispatchEvent(new MouseEvent('mousemove', { buttons: 1, clientX: 70, clientY: 80 }));
    window.dispatchEvent(new MouseEvent('mousemove', { buttons: 1, clientX: 90, clientY: 100 }));
    window.dispatchEvent(new MouseEvent('mouseup', { button: 0, clientX: 90, clientY: 100 }));

    expect(start).toHaveBeenCalledWith({ x: 20, y: 20 }, { x: 30, y: 30 }, expect.any(MouseEvent));
    expect(move).toHaveBeenCalledWith({ x: 40, y: 40 }, expect.any(MouseEvent));
    expect(end).toHaveBeenCalledWith({ x: 40, y: 40 }, expect.any(MouseEvent));
    expect(cancel).not.toHaveBeenCalled();
  });

  it('cancels on Escape during an active drag', () => {
    const start = vi.fn(() => true);
    const move = vi.fn();
    const end = vi.fn();
    const cancel = vi.fn();

    trackGraphicalAreaNameDrag(mockStage(), new MouseEvent('mousedown', { button: 0, clientX: 50, clientY: 60 }), {
      start, move, end, cancel,
    });
    window.dispatchEvent(new MouseEvent('mousemove', { buttons: 1, clientX: 70, clientY: 80 }));
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));

    expect(start).toHaveBeenCalledTimes(1);
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(end).not.toHaveBeenCalled();
  });

  it('cancels immediately when a second touch starts (pinch zoom)', () => {
    const start = vi.fn(() => true);
    const move = vi.fn();
    const end = vi.fn();
    const cancel = vi.fn();
    const touch1 = { identifier: 1, clientX: 50, clientY: 60 } as Touch;
    const touch2 = { identifier: 2, clientX: 90, clientY: 60 } as Touch;
    const initial = new Event('touchstart') as TouchEvent;
    Object.defineProperty(initial, 'touches', { value: [touch1] });

    trackGraphicalAreaNameDrag(mockStage(), initial, { start, move, end, cancel });

    const pinch = new Event('touchstart') as TouchEvent;
    Object.defineProperty(pinch, 'touches', { value: [touch1, touch2] });
    window.dispatchEvent(pinch);

    expect(start).not.toHaveBeenCalled();
    expect(cancel).toHaveBeenCalledTimes(1);
  });
});
