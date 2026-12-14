/**
 * Text styles of Graphic name labels and task markers. Labels and markers are measured
 * and drawn with the same style, so measured text always fits its box (#2347, #2562).
 */
export interface GraphicalLabelFont {
  fontSize: number;
  fontFamily: string;
  fontStyle: 'normal' | 'bold';
}

const FONT_FAMILY = 'Arial, sans-serif';

export const AREA_ANNOTATION_FONTS = {
  location: { fontSize: 12, fontFamily: FONT_FAMILY, fontStyle: 'normal' },
  field: { fontSize: 12, fontFamily: FONT_FAMILY, fontStyle: 'bold' },
  layout: { fontSize: 12, fontFamily: FONT_FAMILY, fontStyle: 'normal' },
} as const satisfies Record<string, GraphicalLabelFont>;

export const PLANT_LABEL_FONT: GraphicalLabelFont = { fontSize: 11, fontFamily: FONT_FAMILY, fontStyle: 'normal' };

/** Readable task-count marker typography kept broadly stable in screen pixels across zoom levels (#2562). */
export const TASK_MARKER_FONT: GraphicalLabelFont = { fontSize: 13, fontFamily: FONT_FAMILY, fontStyle: 'bold' };
export const TASK_MARKER_HEIGHT = 21;
export const AGGREGATE_TASK_MARKER_HEIGHT = 22;
export const TASK_MARKER_PADDING_X = 7;
export const TASK_MARKER_MIN_WIDTH = 28;
export const AGGREGATE_COUNT_FONT: GraphicalLabelFont = { fontSize: 12, fontFamily: FONT_FAMILY, fontStyle: 'bold' };

export const PLANT_LABEL_PADDING_X = 5;
export const PLANT_LABEL_PADDING_Y = 3;
export const PLANT_LABEL_BASE_MAX_WIDTH = 185;

/** Gently scale individual-plant crop labels from 11 px at overview to a firm 14 px detail cap (#2562). */
export function plantLabelFont(scale: number): GraphicalLabelFont {
  const fontSize = !Number.isFinite(scale) || scale <= 1.5 ? 11
    : scale < 3.5 ? 12
    : scale < 6 ? 13
    : 14;
  return fontSize === PLANT_LABEL_FONT.fontSize
    ? PLANT_LABEL_FONT
    : { fontSize, fontFamily: FONT_FAMILY, fontStyle: 'normal' };
}

/** Gently scale crop-layout labels from 12 px at overview to a firm 14 px detail cap (#2562). */
export function layoutLabelFont(scale: number): GraphicalLabelFont {
  const fontSize = !Number.isFinite(scale) || scale <= 1.5 ? 12
    : scale < 4 ? 13
    : 14;
  return fontSize === AREA_ANNOTATION_FONTS.layout.fontSize
    ? AREA_ANNOTATION_FONTS.layout
    : { fontSize, fontFamily: FONT_FAMILY, fontStyle: 'normal' };
}

export function plantLabelHeight(font: GraphicalLabelFont): number {
  return font.fontSize + 2 * PLANT_LABEL_PADDING_Y;
}

export function plantLabelMaxWidth(font: GraphicalLabelFont): number {
  return Math.round(PLANT_LABEL_BASE_MAX_WIDTH * (font.fontSize / PLANT_LABEL_FONT.fontSize));
}

export function annotationLabelHeight(font: GraphicalLabelFont, insetY: number): number {
  return font.fontSize + 2 * insetY;
}

/** Measure a task-count pill (`symbol count`) in screen pixels so multi-digit counts never clip (#2562). */
export function measureTaskMarker(
  text: string,
  measure: (value: string) => number,
  height = TASK_MARKER_HEIGHT,
): { width: number; height: number } {
  const width = Math.max(TASK_MARKER_MIN_WIDTH, Math.ceil(measure(text)) + 2 * TASK_MARKER_PADDING_X);
  return { width, height };
}

/** The CSS font shorthand Konva builds from the same style. */
export function canvasFont({ fontSize, fontFamily, fontStyle }: GraphicalLabelFont): string {
  return `${fontStyle === 'bold' ? 'bold ' : ''}${fontSize}px ${fontFamily}`;
}

function fallbackTextWidth(value: string, font: GraphicalLabelFont): number {
  const perChar = font.fontSize * (font.fontStyle === 'bold' ? 0.62 : 0.59);
  return Array.from(value).length * perChar;
}

let sharedMeasureContext: OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D | null | undefined;

function getMeasureContext(): OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D | null {
  if (sharedMeasureContext !== undefined) return sharedMeasureContext;
  sharedMeasureContext = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(1, 1).getContext('2d')
    : typeof CanvasRenderingContext2D !== 'undefined' ? document.createElement('canvas').getContext('2d') : null;
  return sharedMeasureContext;
}

export function createCanvasTextMeasurer(font: GraphicalLabelFont): (value: string) => number {
  const cssFont = canvasFont(font);
  return (value: string) => {
    const context = getMeasureContext();
    if (!context) return fallbackTextWidth(value, font);
    context.font = cssFont;
    return context.measureText(value).width;
  };
}

export function createCachedCanvasTextMeasurer(): (font: GraphicalLabelFont) => (value: string) => number {
  const cache = new Map<string, (value: string) => number>();
  return (font: GraphicalLabelFont) => {
    const key = canvasFont(font);
    const cached = cache.get(key);
    if (cached) return cached;
    const measurer = createCanvasTextMeasurer(font);
    cache.set(key, measurer);
    return measurer;
  };
}
