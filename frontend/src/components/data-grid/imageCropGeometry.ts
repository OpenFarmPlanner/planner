// Coordinates are fractions of the uncropped image, so rotating the device
// preserves both the displayed selection and the pixels submitted on Save.
export type CropRect = { x: number; y: number; width: number; height: number };
export type CropMode = 'draw' | 'move' | 'nw' | 'n' | 'ne' | 'w' | 'e' | 'sw' | 's' | 'se';
export type CropPoint = { x: number; y: number };
export const FULL_IMAGE: CropRect = { x: 0, y: 0, width: 1, height: 1 };
const MIN_CROP_PX = 24;
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

function dragAxis(start: number, size: number, anchor: number, delta: number, min: number,
  mode: CropMode, near: 'n' | 'w', far: 's' | 'e'): [number, number] {
  const end = start + size;
  if (mode === 'move') return [clamp(start + delta, 0, 1 - size), size];
  if (mode === 'draw') {
    const endpoint = clamp(anchor + delta, 0, 1);
    const length = Math.max(min, Math.abs(endpoint - anchor));
    return [clamp(delta < 0 ? anchor - length : anchor, 0, 1 - length), length];
  }
  if (mode.includes(near)) {
    const next = clamp(start + delta, 0, Math.max(0, end - min));
    return [next, end - next];
  }
  if (mode.includes(far)) return [start, clamp(size + delta, min, 1 - start)];
  return [start, size];
}

export function dragCrop(rect: CropRect, mode: CropMode, anchor: CropPoint, delta: CropPoint,
  bounds: { width: number; height: number }): CropRect {
  const [x, width] = dragAxis(rect.x, rect.width, anchor.x, delta.x, Math.min(1, MIN_CROP_PX / bounds.width), mode, 'w', 'e');
  const [y, height] = dragAxis(rect.y, rect.height, anchor.y, delta.y, Math.min(1, MIN_CROP_PX / bounds.height), mode, 'n', 's');
  return { x, y, width, height };
}
