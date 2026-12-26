import { describe, expect, it } from 'vitest';
import { layoutAreaAnnotations, type AreaAnnotationSubject } from '../pages/graphicalAnnotationLayout';
import { rectsOverlap, type Rect } from '../pages/graphicalLayoutUtils';

const viewport = { width: 400, height: 300 };
const subject = (footprint: Rect, options: Partial<AreaAnnotationSubject> = {}): AreaAnnotationSubject => ({
  key: 'field:1', testId: 'field-label-1', kind: 'field', texts: [{ text: 'North plot', width: 54 }], footprint, gaps: [],
  ...options,
});
/** Crop and variety, then the crop alone, measured at 6 px per character. */
const cropTexts = (...texts: string[]) => texts.map(text => ({ text, width: text.length * 6 }));

describe('growing-area annotations', () => {
  it('uses an unobstructed interior and follows panning without resizing the text or the plot', () => {
    const footprint = { x: 90, y: 70, width: 150, height: 110 };
    const plot = subject(Object.freeze(footprint));
    const [initial] = layoutAreaAnnotations([plot], [], viewport);
    expect(initial).toMatchObject({ placement: 'inside', rect: { x: 96, y: 76, width: 67, height: 20 } });
    const [panned] = layoutAreaAnnotations([subject({ ...footprint, x: 105, y: 80 })], [], viewport);
    expect(panned.rect).toEqual({ ...initial.rect, x: 111, y: 86 });
    const [zoomed] = layoutAreaAnnotations([subject({ x: 80, y: 60, width: 200, height: 160 })], [], viewport);
    expect(zoomed.rect).toEqual({ ...initial.rect, x: 86, y: 66 });
    expect(plot.footprint).toEqual({ x: 90, y: 70, width: 150, height: 110 });
  });

  it('places each crop name outside the rows and clears tree markers and other crop names', () => {
    const rows = { x: 100, y: 120, width: 140, height: 54 };
    const crop = subject(rows, { key: 'layout:1', kind: 'layout', texts: [{ text: 'Karotte · Nantaise', width: 54 }] });
    const succession = { ...crop, key: 'layout:2' };
    const marker = { x: 150, y: 95, width: 40, height: 22 };
    const labels = layoutAreaAnnotations([crop, succession], [{ rect: marker }], viewport);
    expect(labels.map(label => label.subject.key)).toEqual([crop.key, succession.key]);
    for (const label of labels) {
      expect(label.placement).toBe('outside');
      expect(rectsOverlap(label.rect, rows)).toBe(false);
      expect(rectsOverlap(label.rect, marker)).toBe(false);
    }
    expect(rectsOverlap(labels[0].rect, labels[1].rect)).toBe(false);
  });

  it('anchors the crop name to the visible span of a row that extends past both sides of the phone', () => {
    const crop = subject({ x: -1800, y: 120, width: 2200, height: 72 }, { key: 'layout:1', kind: 'layout' });
    const [label] = layoutAreaAnnotations([crop], [], { width: 320, height: 250 });
    expect(label).toMatchObject({ placement: 'outside', leader: [{ x: 160, y: 120 }, { x: 160, y: 111 }] });
  });

  it('uses measured free space between beds when the ordinary interior candidates are occupied', () => {
    const footprint = { x: 80, y: 50, width: 220, height: 190 };
    const gap = { x: 80, y: 94, width: 220, height: 36 };
    const beds = [{ x: 80, y: 50, width: 220, height: 44 }, { x: 80, y: 130, width: 220, height: 110 }];
    const [label] = layoutAreaAnnotations([subject(footprint, { gaps: [gap] })], beds.map(rect => ({ rect })), viewport);
    expect(label).toMatchObject({ placement: 'gap', rect: { x: 84, y: 98 } });
    expect(beds.every(bed => !rectsOverlap(label.rect, bed))).toBe(true);
  });

  it('places a packed parcel just outside with a short leader starting at its true boundary', () => {
    const footprint = { x: 100, y: 90, width: 100, height: 100 };
    const [label] = layoutAreaAnnotations([subject(footprint)], [{ rect: footprint }], viewport);
    expect(label).toMatchObject({ placement: 'outside', leader: [{ x: 150, y: 90 }, { x: 150, y: 81 }] });
    expect(rectsOverlap(label.rect, footprint)).toBe(false);
  });

  it('suppresses crowded neighbors and names that cannot fit whole or have no visible footprint', () => {
    const left = { x: 0, y: 0, width: 85, height: 70 };
    const right = { x: 85, y: 0, width: 85, height: 70 };
    const crowded = [subject(left), subject(right, { key: 'field:2' })];
    expect(layoutAreaAnnotations(crowded, [{ rect: left }, { rect: right }], { width: 170, height: 70 })).toEqual([]);
    const translated = subject({ x: 90, y: 60, width: 130, height: 90 }, {
      texts: [{ text: 'Äußerst langes Gewächshaus · 도시 농업 연구소의 두 번째 밭', width: 395 }],
    });
    expect(layoutAreaAnnotations([translated], [], viewport)).toEqual([]);
    expect(layoutAreaAnnotations([subject({ x: 395, y: 20, width: 3, height: 100 })], [], viewport)).toEqual([]);
  });

  it('avoids markers, controls and other area names with deterministic location priority', () => {
    const footprint = { x: 75, y: 56, width: 235, height: 143 };
    const field = subject(footprint);
    const location = subject({ x: 37, y: 27, width: 330, height: 235 }, { key: 'location:1', kind: 'location' });
    const control = { x: 36, y: 24, width: 120, height: 38 };
    const marker = { x: 80, y: 64, width: 16, height: 16 };
    const obstacles = [{ rect: footprint, owner: field.key }, { rect: control }, { rect: marker }];
    const placements = layoutAreaAnnotations([field, location], obstacles, viewport);
    expect(placements.map(label => label.subject.key)).toEqual([location.key, field.key]);
    expect(placements.every(({ rect }) => !rectsOverlap(rect, control) && !rectsOverlap(rect, marker))).toBe(true);
    expect(rectsOverlap(placements[0].rect, placements[1].rect)).toBe(false);
    expect(layoutAreaAnnotations([location, field], obstacles, viewport)).toEqual(placements);
  });

  it('shows the crop and variety, then the crop alone, then no label as a layout shrinks, and back (#2347)', () => {
    const texts = cropTexts('Karotte (Nantaise)', 'Karotte');
    const crop = (scale: number) => subject({ x: 60, y: 90, width: 40 * scale, height: 12 * scale },
      { key: 'layout:7', kind: 'layout', texts });
    const shownText = (scale: number) => layoutAreaAnnotations([crop(scale)], [], viewport).map(label => label.text);
    // A full label of 122 × 20 px needs a visible footprint of at least that area.
    expect(shownText(3)).toEqual(['Karotte (Nantaise)']);
    expect(shownText(1.6)).toEqual(['Karotte']);
    expect(shownText(0.8)).toEqual([]);
    expect(shownText(1.6)).toEqual(['Karotte']);
    expect(shownText(3)).toEqual(['Karotte (Nantaise)']);
    for (const scale of [3, 1.6]) {
      const [label] = layoutAreaAnnotations([crop(scale)], [], viewport);
      expect(label.rect.width).toBe(label.text.length * 6 + 13);
    }
  });

  it('falls back to the crop alone or hides it between dense neighbours instead of overlapping them (#2347)', () => {
    // A packed 3 × 3 grid of beds leaves no room outside any layout.
    const footprints = Array.from({ length: 9 }, (_, index) => ({
      x: 4 + (index % 3) * 132, y: 4 + Math.floor(index / 3) * 98, width: 128, height: 94,
    }));
    const crops = footprints.map((footprint, index) => subject(footprint, {
      key: `layout:${index + 1}`, kind: 'layout', texts: cropTexts('Rote Rübe (Tondo di Chioggia)', 'Rote Rübe'),
    }));
    const obstacles = footprints.map((rect, index) => ({ rect, owner: `layout:${index + 1}` }));
    const labels = layoutAreaAnnotations(crops, obstacles, viewport);
    expect(labels.length).toBeGreaterThan(0);
    expect(labels.every(label => label.text === 'Rote Rübe')).toBe(true);
    for (const label of labels) {
      footprints.forEach((footprint, index) => {
        if (label.subject.key !== `layout:${index + 1}`) expect(rectsOverlap(label.rect, footprint)).toBe(false);
      });
    }
    for (const [index, label] of labels.entries()) {
      for (const other of labels.slice(index + 1)) expect(rectsOverlap(label.rect, other.rect)).toBe(false);
    }
    expect(layoutAreaAnnotations([...crops].reverse(), obstacles, viewport)).toEqual(labels);
  });

  it('lets site and parcel names claim their space before crop labels (#2347)', () => {
    const location = subject({ x: 20, y: 20, width: 360, height: 260 }, { key: 'location:1', kind: 'location' });
    const field = subject({ x: 40, y: 40, width: 300, height: 220 }, { key: 'field:9' });
    const crop = subject({ x: 40, y: 40, width: 300, height: 220 }, {
      key: 'layout:1', kind: 'layout', texts: cropTexts('Salat (Maikönig)', 'Salat'),
    });
    const labels = layoutAreaAnnotations([crop, field, location], [], viewport);
    expect(labels.map(label => label.subject.key)).toEqual([location.key, field.key, crop.key]);
    for (const [index, label] of labels.entries()) {
      for (const other of labels.slice(index + 1)) expect(rectsOverlap(label.rect, other.rect)).toBe(false);
    }
  });

  it.each([
    ['de', 'Rote Rübe (Tondo di Chioggia)', 'Rote Rübe'],
    ['en', 'Beetroot (Tondo di Chioggia)', 'Beetroot'],
    ['fr', 'Betterave potagère (Tondo di Chioggia)', 'Betterave potagère'],
    ['es', 'Remolacha de mesa (Tondo di Chioggia)', 'Remolacha de mesa'],
    ['it', 'Barbabietola da orto (Tondo di Chioggia)', 'Barbabietola da orto'],
    ['pt', 'Beterraba de mesa (Tondo di Chioggia)', 'Beterraba de mesa'],
    ['nl', 'Kroot (Tondo di Chioggia)', 'Kroot'],
  ])('shows a %s crop name whole or not at all as the layout narrows (#2347)', (_, full, crop) => {
    const texts = cropTexts(full, crop);
    for (const width of [400, 260, 180, 120, 80, 40]) {
      const layout = subject({ x: 0, y: 150, width, height: 60 }, { key: 'layout:3', kind: 'layout', texts });
      for (const label of layoutAreaAnnotations([layout], [], viewport)) {
        expect([full, crop]).toContain(label.text);
        expect(label.rect.width).toBe(label.text.length * 6 + 13);
        expect(label.rect.width * label.rect.height).toBeLessThanOrEqual(width * 60);
      }
    }
  });

  it('uses the effective detail font height and clears enlarged task markers (#2562)', () => {
    const detailFont = { fontSize: 14, fontFamily: 'Arial, sans-serif', fontStyle: 'normal' as const };
    const rows = { x: 100, y: 120, width: 150, height: 60 };
    const crop = subject(rows, {
      key: 'layout:9', kind: 'layout', font: detailFont,
      texts: [{ text: 'Wassermelone', width: 84 }],
    });
    const taskMarker = { x: 155, y: 89, width: 42, height: 21 };
    const [label] = layoutAreaAnnotations([crop], [{ rect: taskMarker }], viewport);
    expect(label.rect.height).toBe(22);
    expect(rectsOverlap(label.rect, taskMarker)).toBe(false);
  });

  it('gives a selected layout placement priority without forcing overlap or clipping (#2562)', () => {
    const footprint = { x: 100, y: 120, width: 140, height: 54 };
    const first = subject(footprint, { key: 'layout:1', kind: 'layout', texts: cropTexts('Paprika (Pusztagold)', 'Paprika') });
    const selected = subject(footprint, {
      key: 'layout:2', kind: 'layout', selected: true, texts: cropTexts('Wassermelone (Sugar Baby)', 'Wassermelone'),
    });
    const labels = layoutAreaAnnotations([first, selected], [], { width: 280, height: 200 });
    expect(labels[0].subject.key).toBe('layout:2');
    for (const [index, label] of labels.entries()) {
      for (const other of labels.slice(index + 1)) expect(rectsOverlap(label.rect, other.rect)).toBe(false);
    }
    // Even when selected, an oversized label is never forced into insufficient space.
    const tinySelected = subject({ x: 100, y: 120, width: 20, height: 12 }, {
      key: 'layout:3', kind: 'layout', selected: true, texts: cropTexts('Wassermelone (Sugar Baby)', 'Wassermelone'),
    });
    expect(layoutAreaAnnotations([tinySelected], [], viewport)).toEqual([]);
  });

  it('accounts for an inline placeholder chip width in parcel annotation layout (#2631)', () => {
    const footprint = { x: 100, y: 120, width: 220, height: 100 };
    const plain = subject(footprint, { key: 'field:1', kind: 'field', texts: [{ text: 'Nord', width: 32 }] });
    const withChip = subject(footprint, {
      key: 'field:1',
      kind: 'field',
      texts: [{ text: 'Nord', width: 32 }],
      badge: { text: 'ohne Maße', width: 64, testId: 'field-placeholder-chip-1' },
    });
    const [plainLabel] = layoutAreaAnnotations([plain], [], viewport);
    const [chipLabel] = layoutAreaAnnotations([withChip], [], viewport);
    expect(chipLabel.rect.width).toBeGreaterThan(plainLabel.rect.width + 60);
    expect(chipLabel.subject.badge?.text).toBe('ohne Maße');
  });

  it('steps English crop labels through full name, crop only and hidden at effective fonts (#2426)', () => {
    const texts = cropTexts('Beetroot (Tondo di Chioggia)', 'Beetroot');
    const crop = (scale: number) => subject({ x: 40, y: 80, width: 48 * scale, height: 14 * scale }, {
      key: 'layout:11', kind: 'layout', texts,
    });
    const shown = (scale: number) => layoutAreaAnnotations([crop(scale)], [], viewport).map(label => label.text);
    // Full label area is (28 * 6 + 13) * 20 = 3620 px²; crop-only is (8 * 6 + 13) * 20 = 1220 px².
    expect(shown(3)).toEqual(['Beetroot (Tondo di Chioggia)']);
    expect(shown(1.6)).toEqual(['Beetroot']);
    expect(shown(0.8)).toEqual([]);
    expect(shown(1.6)).toEqual(['Beetroot']);
    expect(shown(3)).toEqual(['Beetroot (Tondo di Chioggia)']);
  });

  it('keeps selected layout labels inside a 375px phone viewport without overlap (#2426)', () => {
    const phoneViewport = { width: 375, height: 667 };
    const left = subject({ x: 8, y: 120, width: 170, height: 54 }, {
      key: 'layout:21', kind: 'layout', selected: true,
      texts: cropTexts('Beetroot (Tondo di Chioggia)', 'Beetroot'),
    });
    const right = subject({ x: 186, y: 120, width: 170, height: 54 }, {
      key: 'layout:22', kind: 'layout',
      texts: cropTexts('Carrot (Nantaise)', 'Carrot'),
    });
    const obstacles = [
      { rect: left.footprint, owner: left.key },
      { rect: right.footprint, owner: right.key },
    ];
    const labels = layoutAreaAnnotations([left, right], obstacles, phoneViewport);
    expect(labels.length).toBeGreaterThan(0);
    expect(labels[0].subject.key).toBe('layout:21');
    for (const label of labels) {
      expect(label.rect.x).toBeGreaterThanOrEqual(0);
      expect(label.rect.y).toBeGreaterThanOrEqual(0);
      expect(label.rect.x + label.rect.width).toBeLessThanOrEqual(phoneViewport.width);
      expect(label.rect.y + label.rect.height).toBeLessThanOrEqual(phoneViewport.height);
    }
    for (const [index, label] of labels.entries()) {
      for (const other of labels.slice(index + 1)) expect(rectsOverlap(label.rect, other.rect)).toBe(false);
    }
  });
});
