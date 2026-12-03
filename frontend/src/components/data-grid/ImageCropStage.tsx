import { useEffect, useId, useRef } from 'react';
import type { KeyboardEvent, PointerEvent } from 'react';
import { Box, Typography } from '@mui/material';
import { alpha } from '@mui/material/styles';
import { useTranslation } from '../../i18n';
import { dragCrop } from './imageCropGeometry';
import type { CropMode, CropPoint, CropRect } from './imageCropGeometry';

const cells = ['nw', 'n', 'ne', 'w', 'move', 'e', 'sw', 's', 'se'] as const;
const cursors = { nw: 'nwse', n: 'ns', ne: 'nesw', w: 'ew', e: 'ew', sw: 'nesw', s: 'ns', se: 'nwse' } as const;

// Two outside tracks receive no hits. Each boundary can extend into the dimmed
// area, but covers at most one third of the selection inward. This keeps the
// middle draggable even for a 24px selection against an image edge.
function hitTracks(start: number, size: number): string {
  function boundary(gap: number) {
    const outside = `max(0px, calc(${100 * gap}% - max(var(--hit) / 2, var(--hit) - ${100 * size / 3}%)))`;
    const handle = `min(var(--hit), calc(${100 * (gap + size / 3)}% - ${outside}))`;
    return { outside, handle };
  }
  const near = boundary(start);
  const far = boundary(1 - start - size);
  return `${near.outside} ${near.handle} 1fr ${far.handle} ${far.outside}`;
}

export function ImageCropStage({ file, aspectRatio, rect, onChange, onImageSize }: {
  file: File;
  aspectRatio?: number;
  rect: CropRect | null;
  onChange: (rect: CropRect) => void;
  onImageSize: (width: number, height: number) => void;
}) {
  const { t } = useTranslation('common');
  const hintId = useId();
  const drag = useRef<{ id: number; mode: CropMode; anchor: CropPoint; initial: CropRect } | null>(null);

  const imageRef = useRef<HTMLImageElement>(null);
  useEffect(() => {
    const image = imageRef.current;
    if (!image) return;
    const url = URL.createObjectURL(file);
    image.src = url;
    return () => URL.revokeObjectURL(url);
  }, [file]);

  function pointerDown(event: PointerEvent<HTMLDivElement>) {
    if (!rect || event.button !== 0 || !event.isPrimary || drag.current) return;
    const stage = event.currentTarget;
    const bounds = stage.getBoundingClientRect();
    const mode = (event.target as HTMLElement).dataset.cropMode as CropMode | undefined;
    drag.current = { id: event.pointerId, mode: mode ?? 'draw', initial: rect, anchor: {
      x: (event.clientX - bounds.left) / bounds.width, y: (event.clientY - bounds.top) / bounds.height,
    } };
    event.preventDefault();
    stage.focus({ preventScroll: true });
    stage.setPointerCapture(event.pointerId);
  }

  function pointerMove(event: PointerEvent<HTMLDivElement>) {
    const active = drag.current;
    if (!active || active.id !== event.pointerId) return;
    const bounds = event.currentTarget.getBoundingClientRect();
    const delta = {
      x: (event.clientX - bounds.left) / bounds.width - active.anchor.x,
      y: (event.clientY - bounds.top) / bounds.height - active.anchor.y,
    };
    onChange(dragCrop(active.initial, active.mode, active.anchor, delta, bounds));
  }

  function finish(event: PointerEvent<HTMLDivElement>) {
    if (drag.current?.id === event.pointerId) drag.current = null;
  }

  function keyDown(event: KeyboardEvent<HTMLDivElement>) {
    const arrows: Record<string, CropPoint> = {
      ArrowLeft: { x: -1, y: 0 }, ArrowRight: { x: 1, y: 0 },
      ArrowUp: { x: 0, y: -1 }, ArrowDown: { x: 0, y: 1 },
    };
    const step = arrows[event.key];
    if (!rect || !step || event.ctrlKey || event.metaKey || event.altKey) return;
    event.preventDefault();
    event.stopPropagation();
    const bounds = event.currentTarget.getBoundingClientRect();
    onChange(dragCrop(rect, event.shiftKey ? 'se' : 'move', rect, { x: step.x / bounds.width, y: step.y / bounds.height }, bounds));
  }

  return <>
    <Typography variant="body2" sx={{ mb: 1 }}>{t('notesDrawer.cropInstructions')}</Typography>
    <Box sx={{ display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
      <Box data-testid="crop-stage" role="group" aria-label={t('notesDrawer.cropDialogTitle')} aria-describedby={hintId} tabIndex={0}
        onContextMenu={event => event.preventDefault()} onKeyDown={keyDown} onPointerDown={pointerDown} onPointerMove={pointerMove}
        onPointerUp={finish} onPointerCancel={finish} onLostPointerCapture={finish}
        sx={{ position: 'relative', maxWidth: '100%', minWidth: 0,
          '--crop-height': 'min(420px, max(96px, calc(100dvh - 190px)))',
          width: aspectRatio ? `min(100%, calc(var(--crop-height) * ${aspectRatio}))` : undefined, overflow: 'hidden', touchAction: 'none', userSelect: 'none', WebkitTouchCallout: 'none',
          '--hit': '16px', '@media (any-pointer: coarse)': { '--hit': '44px' },
          '&:focus-visible': { outline: '3px solid', outlineColor: 'primary.main', outlineOffset: 2 },
          '&:focus-visible + span': { display: 'block' },
        }}>
        <img ref={imageRef} draggable={false} alt={t('notesDrawer.cropSourceAlt')} onLoad={({ currentTarget }) => onImageSize(currentTarget.naturalWidth, currentTarget.naturalHeight)}
          style={{ display: 'block', width: '100%', maxHeight: 'var(--crop-height)' }} />
        {rect && <>
          <Box data-testid="crop-selection" sx={{ position: 'absolute', pointerEvents: 'none', boxSizing: 'border-box',
            left: rect.x * 100 + '%', top: rect.y * 100 + '%', width: rect.width * 100 + '%', height: rect.height * 100 + '%',
            boxShadow: theme => `0 0 0 9999px ${alpha(theme.palette.common.black, 0.55)}`, border: '2px solid white',
          }}>
            {['nw', 'ne', 'sw', 'se'].map(corner => <Box key={corner} sx={{
              position: 'absolute', [corner.includes('n') ? 'top' : 'bottom']: 0, [corner.includes('w') ? 'left' : 'right']: 0,
              width: 10, height: 10, bgcolor: 'primary.main', border: '1px solid white', borderRadius: '50%',
            }} />)}
          </Box>
          <Box sx={{ position: 'absolute', inset: 0, display: 'grid', pointerEvents: 'none',
            gridTemplateColumns: hitTracks(rect.x, rect.width), gridTemplateRows: hitTracks(rect.y, rect.height),
          }}>
            {cells.map((mode, index) => <Box key={mode} data-crop-mode={mode} data-testid={`crop-handle-${mode}`}
              sx={{ gridColumn: 2 + index % 3, gridRow: 2 + Math.floor(index / 3), pointerEvents: 'auto',
                cursor: mode === 'move' ? mode : `${cursors[mode]}-resize` }} />)}
          </Box>
        </>}
      </Box>
      <Typography component="span" id={hintId} variant="caption" sx={{ display: 'none' }}>
        {t('notesDrawer.cropKeyboard')}
      </Typography>
    </Box>
  </>;
}
