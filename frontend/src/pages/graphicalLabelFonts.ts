/**
 * Text styles of Graphic name labels. Labels are measured and drawn with the same style,
 * so a measured name always fits its box (#2347).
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

/** The CSS font shorthand Konva builds from the same style. */
export function canvasFont({ fontSize, fontFamily, fontStyle }: GraphicalLabelFont): string {
  return `${fontStyle === 'bold' ? 'bold ' : ''}${fontSize}px ${fontFamily}`;
}

export function createCanvasTextMeasurer(font: GraphicalLabelFont): (value: string) => number {
  const context = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(1, 1).getContext('2d')
    : typeof CanvasRenderingContext2D !== 'undefined' ? document.createElement('canvas').getContext('2d') : null;
  if (context) context.font = canvasFont(font);
  return (value: string) => context?.measureText(value).width ?? Array.from(value).length * 6.5;
}
