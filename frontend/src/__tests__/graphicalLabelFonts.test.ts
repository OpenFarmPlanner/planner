import { describe, expect, it } from 'vitest';
import {
  AGGREGATE_TASK_MARKER_HEIGHT,
  annotationLabelHeight,
  AREA_ANNOTATION_FONTS,
  canvasFont,
  createCachedCanvasTextMeasurer,
  createCanvasTextMeasurer,
  layoutLabelFont,
  measureTaskMarker,
  PLANT_LABEL_FONT,
  plantLabelFont,
  plantLabelHeight,
  plantLabelMaxWidth,
  TASK_MARKER_FONT,
  TASK_MARKER_HEIGHT,
  TASK_MARKER_MIN_WIDTH,
} from '../pages/graphicalLabelFonts';

describe('graphicalLabelFonts (#2562)', () => {
  it('gently scales crop-label fonts with zoom and stops at a firm detail cap', () => {
    expect(plantLabelFont(0.4).fontSize).toBe(11);
    expect(plantLabelFont(1.5).fontSize).toBe(11);
    expect(plantLabelFont(2.5).fontSize).toBe(12);
    expect(plantLabelFont(4.5).fontSize).toBe(13);
    expect(plantLabelFont(6).fontSize).toBe(14);
    expect(plantLabelFont(50).fontSize).toBe(14);
    expect(plantLabelFont(Number.NaN)).toBe(PLANT_LABEL_FONT);

    expect(layoutLabelFont(0.5).fontSize).toBe(12);
    expect(layoutLabelFont(1.5).fontSize).toBe(12);
    expect(layoutLabelFont(2.5).fontSize).toBe(13);
    expect(layoutLabelFont(4).fontSize).toBe(14);
    expect(layoutLabelFont(40).fontSize).toBe(14);
    expect(layoutLabelFont(Number.POSITIVE_INFINITY)).toBe(AREA_ANNOTATION_FONTS.layout);
  });

  it('derives label box heights and max widths from the effective font', () => {
    expect(plantLabelHeight(plantLabelFont(1))).toBe(17);
    expect(plantLabelHeight(plantLabelFont(6))).toBe(20);
    expect(plantLabelMaxWidth(plantLabelFont(1))).toBe(185);
    expect(plantLabelMaxWidth(plantLabelFont(6))).toBeGreaterThan(185);

    expect(annotationLabelHeight(layoutLabelFont(1), 4)).toBe(20);
    expect(annotationLabelHeight(layoutLabelFont(3), 4)).toBe(21);
    expect(annotationLabelHeight(layoutLabelFont(5), 4)).toBe(22);
  });

  it('keeps task markers readable and grows width cleanly for multi-digit counts', () => {
    expect(TASK_MARKER_FONT.fontSize).toBeGreaterThanOrEqual(12);
    expect(TASK_MARKER_FONT.fontSize).toBeLessThanOrEqual(13);
    expect(TASK_MARKER_HEIGHT).toBeGreaterThanOrEqual(20);
    expect(TASK_MARKER_HEIGHT).toBeLessThanOrEqual(22);
    expect(AGGREGATE_TASK_MARKER_HEIGHT).toBeGreaterThanOrEqual(20);
    expect(AGGREGATE_TASK_MARKER_HEIGHT).toBeLessThanOrEqual(22);

    const measure = createCanvasTextMeasurer(TASK_MARKER_FONT);
    const single = measureTaskMarker('◷ 3', measure);
    const doubleDigit = measureTaskMarker('◷ 12', measure);
    const tripleDigit = measureTaskMarker('◷ 120', measure);
    expect(single.height).toBe(TASK_MARKER_HEIGHT);
    expect(single.width).toBeGreaterThanOrEqual(TASK_MARKER_MIN_WIDTH);
    expect(doubleDigit.width).toBeGreaterThan(single.width);
    expect(tripleDigit.width).toBeGreaterThan(doubleDigit.width);
  });

  it('caches text measurers per CSS font and scales fallback widths with font size', () => {
    const forFont = createCachedCanvasTextMeasurer();
    const small = forFont(plantLabelFont(1));
    const smallAgain = forFont(plantLabelFont(1));
    const large = forFont(plantLabelFont(6));
    expect(smallAgain).toBe(small);
    expect(canvasFont(TASK_MARKER_FONT)).toBe('bold 13px Arial, sans-serif');
    expect(large('Paprika (Pusztagold)')).toBeGreaterThan(small('Paprika (Pusztagold)'));
  });
});
