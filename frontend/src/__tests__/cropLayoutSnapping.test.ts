import { describe, expect, it } from 'vitest';
import type { PlantLayout } from '../api/types';
import { cropLayoutSnapFrame, resizeCropRow, snapCropLayout, type CropLayoutSnapScene } from '../pages/cropLayoutSnapping';
import { layoutRect, rowFootprint } from '../planting-plans/plantLayouts';
import { metreGrid } from '../utils/metreGrid';

const orchard: CropLayoutSnapScene = {
  bounds: { x: 0, y: 0, width: 12, height: 10 },
  excluded: [],
  neighbors: [],
  stems: [],
  screenPixelsPerMetre: { x: 30, y: 30 },
};

const apple: PlantLayout = { kind: 'rows', x_m: 3, y_m: 3, width_m: 4, length_m: 4,
  direction: 'along_length', procedural: true, plant_diameter_m: 1 };
const subject = { id: -1, layout: apple, spacing: { in_row_m: 2, row_m: 2 } };

describe('snapping a planting layout in its metric frame', () => {
  it('aligns both edges at an orchard corner, keeping the footprint dimensions', () => {
    const raw = { x: 0.14, y: 0.12, width: 4, height: 4 };
    const result = snapCropLayout(raw, subject, { kind: 'move' }, orchard);
    expect(result.rect).toEqual({ ...raw, x: 0, y: 0 });
    expect(result.guides.map(guide => [guide.orientation, guide.value])).toEqual([['vertical', 0], ['horizontal', 0]]);
  });

  it('uses the same screen distance across zoom levels and remains free outside it', () => {
    const raw = { ...layoutRect(apple), x: 0.2 };
    expect(snapCropLayout(raw, subject, { kind: 'move' }, orchard).rect.x).toBe(0);
    const zoomed = { ...orchard, screenPixelsPerMetre: { x: 80, y: 80 } };
    expect(snapCropLayout(raw, subject, { kind: 'move' }, zoomed).rect.x).toBe(0.2);
  });

  it('accepts a corner snap only when the combined position fits', () => {
    const raw = { ...layoutRect(apple), x: -0.07, y: -0.09 };
    const snapped = snapCropLayout(raw, subject, { kind: 'move' }, orchard);
    expect(snapped.rect).toEqual({ ...raw, x: 0, y: 0 });
    expect(snapped.guides).toHaveLength(2);
  });

  it('aligns a resized edge to a neighbor while retaining all inactive edges', () => {
    const raw = { x: 2, y: 0.1, width: 3.88, height: 3 };
    const peer = { id: 8, layout: { ...apple, x_m: 6, y_m: 2 } };
    const result = snapCropLayout(raw, subject, { kind: 'resize', x: 'far' }, { ...orchard, neighbors: [peer] });
    expect(result.rect).toEqual({ ...raw, width: 4 });
    expect(result.guides).toHaveLength(1);
    expect(result.guides[0].value).toBe(6);
  });

  it('drops a candidate that enters an excluded bed', () => {
    const raw = { x: 2, y: 2, width: 3.85, height: 3 };
    const peer = { id: 8, layout: { ...apple, x_m: 6, y_m: 2 } };
    const result = snapCropLayout(raw, subject, { kind: 'resize', x: 'far' }, {
      ...orchard, neighbors: [peer], excluded: [{ x: 5.9, y: 2.5, width: 0.2, height: 1 }],
    });
    expect(result).toEqual({ rect: raw, guides: [] });
  });

  it('uses a hidden occupancy footprint for validation without offering its edges as targets', () => {
    const raw = { x: 2, y: 2, width: 3.85, height: 3 };
    const visible = { id: 8, layout: { ...apple, x_m: 6, y_m: 2 } };
    const hidden = { id: 9, layout: { ...apple, x_m: 5.9, y_m: 2 }, reference: false };
    const result = snapCropLayout(raw, subject, { kind: 'resize', x: 'far' }, {
      ...orchard, neighbors: [visible, hidden],
    });
    expect(result).toEqual({ rect: raw, guides: [] });
  });

  it('aligns the nearest row using its effective pitch and a manual zero margin', () => {
    const layout = { ...apple, margin_width_m: 0 };
    const raw = { ...layoutRect(layout), x: 4.08, y: 2.3 };
    const result = snapCropLayout(raw, { ...subject, layout }, { kind: 'move' }, {
      ...orchard, stems: [{ key: 'stem', point: { x: 2.1, y: 4 } }],
    });
    expect(result.rect.x).toBe(4.1);
    expect(result.guides[0].gapCm).toBe(200);
    expect(result.guides[0].start).toBeCloseTo(2.1);
    expect(result.guides[0].end).toBeCloseTo(4.1);
  });

  it('aligns plant centres between adjacent layouts when the footprint edges are offset', () => {
    const raw = { x: 2, y: 1.55, width: 4, height: 3 };
    const peer = { id: 8, layout: { ...apple, x_m: 7, y_m: 2 }, spacing: subject.spacing };
    const result = snapCropLayout(raw, subject, { kind: 'move' }, { ...orchard, neighbors: [peer] });
    expect(result.rect).toEqual({ ...raw, y: 1.5 });
    expect(result.guides).toMatchObject([{ target: 'y:row:8:0', value: 3 }]);
  });

  it('extends an orthogonal row to an edge without moving the opposite endpoint', () => {
    const row = { ...apple, width_m: 0.4, angle_deg: 90 };
    const initial = { x: 1, y: 2, width: 0.4, height: 4 };
    const raw = resizeCropRow(initial, 90, 1, { x: 0.90, y: 0.1 });
    const peer = { id: 8, layout: { ...apple, x_m: 6, y_m: 2 } };
    const result = snapCropLayout(raw, { ...subject, layout: row }, { kind: 'endpoint', end: 1 }, {
      ...orchard, neighbors: [peer],
    });
    expect(result.rect).toEqual({ ...initial, height: 5 });
    const start = (rect: typeof initial) => rowFootprint(rect, 90).project(rect.x + rect.width / 2, rect.y);
    expect(start(result.rect)).toEqual(start(initial));
  });

  it('projects guide axes and physical capture scale through a turned parent', () => {
    const frame = cropLayoutSnapFrame(orchard.bounds, { x: 10, y: 20, width: 200, height: 240 }, 90, 2);
    expect(frame.screenPixelsPerMetre).toEqual({ x: 40, y: 40 });
    const [guide] = frame.projectGuides([{ target: 'x:edge', orientation: 'vertical', value: 3, start: 2, end: 4 }]);
    expect(guide).toEqual({ target: 'x:edge', orientation: 'horizontal', value: 80, start: 130, end: 170 });
  });
});

describe('snapping in feet (#3231)', () => {
  it('ends exactly at the edges of a bed of 2.5 ft and keeps the size of a layout', () => {
    const bed = { ...orchard, bounds: { x: 0, y: 0, width: 0.762, height: 30.48 }, screenPixelsPerMetre: { x: 300, y: 300 } };
    const layout = { ...apple, x_m: 0.1, y_m: 1, width_m: 0.381, length_m: 3.048, plant_diameter_m: 0.1 };
    const moved = snapCropLayout({ x: 0.37, y: 1, width: 0.381, height: 3.048 },
      { ...subject, layout, spacing: { in_row_m: 0.1016, row_m: 0.127 } }, { kind: 'move' }, bed, [], undefined, metreGrid('us_customary'));
    expect(moved.rect).toMatchObject({ x: 0.381, width: 0.381, height: 3.048 });
  });
});
