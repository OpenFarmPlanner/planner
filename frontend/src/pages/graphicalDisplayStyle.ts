import { alpha, type Theme } from '@mui/material/styles';
import { getGanttPhaseColors } from '../utils/colorContrast';
import type { OutlineKind } from './graphicalAreaGeometry';

export const GRAPHICAL_GEOMETRY_OUTLINES = ['outside', 'overlap', 'shortGap'] as const satisfies readonly OutlineKind[];

export function graphicalGeometryOutline(theme: Theme, kind: OutlineKind): { stroke: string; strokeWidth: number; dash: [number, number] } {
  switch (kind) {
    case 'outside': return { stroke: theme.palette.warning.dark, strokeWidth: 2.5, dash: [9, 4] };
    case 'overlap': return { stroke: theme.palette.error.dark, strokeWidth: 2.5, dash: [4, 2] };
    case 'shortGap': return { stroke: theme.palette.secondary.dark, strokeWidth: 2.5, dash: [2, 4] };
  }
}

export function graphicalCropPhaseColor(theme: Theme, phase: 'growth' | 'harvest' | 'occupancy', color?: string | null) {
  const colors = getGanttPhaseColors(color && /^#[\da-f]{6}$/i.test(color) ? color : theme.palette.success.main);
  return colors[phase === 'harvest' ? 'harvest' : 'growth'];
}

export function graphicalBedCropFill(theme: Theme, phase: 'growth' | 'harvest' | 'occupancy' | null, color?: string | null) {
  return phase ? alpha(graphicalCropPhaseColor(theme, phase, color), 0.45) : alpha(theme.palette.grey[700], 0.22);
}

export function graphicalPlantColors(
  theme: Theme, phaseColor?: string, taskColors?: { fill: string; glyph: string } | null, neutralCrop = false,
) {
  const coloredInk = taskColors?.glyph ?? phaseColor;
  return {
    stem: coloredInk ?? theme.palette.text.primary,
    canopyFill: taskColors?.fill ?? alpha(phaseColor ?? (neutralCrop ? theme.palette.grey[700] : theme.palette.success.main), 0.15),
    canopyOutline: alpha(coloredInk ?? (neutralCrop ? theme.palette.grey[700] : theme.palette.success.dark), coloredInk ? 0.65 : 0.36),
  };
}

const HATCH_TILE_SIZE = 14;
const hatchTileCache = new Map<string, HTMLCanvasElement>();

export function graphicalPlaceholderParcelStyle(theme: Theme) {
  const isDark = theme.palette.mode === 'dark';
  return {
    baseFill: isDark ? alpha(theme.palette.grey[700], 0.22) : '#F8FAFC',
    hatchStroke: isDark ? alpha(theme.palette.common.white, 0.18) : alpha('#475569', 0.2),
    outlineStroke: isDark ? theme.palette.grey[400] : '#475569',
    outlineDash: [8, 5] as [number, number],
    chipFill: isDark ? '#334155' : '#E2E8F0',
    chipBorder: isDark ? '#64748B' : '#94A3B8',
    chipText: isDark ? '#F8FAFC' : '#1E293B',
  };
}

/** Cached diagonal hatch tile for Konva placeholder parcels (safe in SSR/jsdom). */
export function getPlaceholderHatchTile(baseFill: string, hatchStroke: string): HTMLCanvasElement | undefined {
  if (typeof document === 'undefined') return undefined;
  const cacheKey = `${baseFill}|${hatchStroke}`;
  const cached = hatchTileCache.get(cacheKey);
  if (cached) return cached;
  const canvas = document.createElement('canvas');
  canvas.width = HATCH_TILE_SIZE;
  canvas.height = HATCH_TILE_SIZE;
  const ctx = canvas.getContext('2d');
  if (!ctx) return undefined;
  ctx.fillStyle = baseFill;
  ctx.fillRect(0, 0, HATCH_TILE_SIZE, HATCH_TILE_SIZE);
  ctx.strokeStyle = hatchStroke;
  ctx.lineWidth = 1.25;
  ctx.beginPath();
  ctx.moveTo(-HATCH_TILE_SIZE, HATCH_TILE_SIZE);
  ctx.lineTo(HATCH_TILE_SIZE, -HATCH_TILE_SIZE);
  ctx.moveTo(0, HATCH_TILE_SIZE);
  ctx.lineTo(HATCH_TILE_SIZE, 0);
  ctx.moveTo(0, HATCH_TILE_SIZE * 2);
  ctx.lineTo(HATCH_TILE_SIZE * 2, 0);
  ctx.stroke();
  hatchTileCache.set(cacheKey, canvas);
  return canvas;
}
