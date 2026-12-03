import { useEffect, useId, useRef, useState } from 'react';
import type { KeyboardEvent, PointerEvent } from 'react';
import { Box, Typography } from '@mui/material';
import ArrowForwardIcon from '@mui/icons-material/ArrowForward';
import OpenWithIcon from '@mui/icons-material/OpenWith';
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

const touchLandscape = '@media (any-pointer: coarse) and (orientation: landscape) and (max-height: 500px)';
const angles = { nw: -135, n: -90, ne: -45, w: 180, e: 0, sw: 135, s: 90, se: 45 };
type ImageSource = ImageBitmap | HTMLImageElement;

function CropCanvas({ source, crop, label }: { source: ImageSource; crop?: CropRect; label: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    // The full-resolution decoded source is retained for Save. Bound only the preview backing store.
    const sw = (crop?.width ?? 1) * source.width;
    const sh = (crop?.height ?? 1) * source.height;
    const scale = crop ? 264 / Math.max(sw, sh) : Math.min(1, 1800 / Math.max(sw, sh));
    canvas.width = Math.max(1, Math.round(sw * scale));
    canvas.height = Math.max(1, Math.round(sh * scale));
    canvas.getContext('2d')?.drawImage(source, (crop?.x ?? 0) * source.width, (crop?.y ?? 0) * source.height,
      sw, sh, 0, 0, canvas.width, canvas.height);
  }, [source, crop]);
  return <canvas ref={ref} role="img" aria-label={label}
    style={{ display: 'block', width: '100%', ...(crop ? { height: '100%', objectFit: 'contain' } : { aspectRatio: String(source.width / source.height) }) }} />;
}

export function ImageCropStage({ source, rect, onChange }: {
  source: ImageSource;
  rect: CropRect;
  onChange: (rect: CropRect) => void;
}) {
  const { t } = useTranslation('common');
  const hintId = useId();
  const stageRef = useRef<HTMLDivElement>(null);
  const selectionRef = useRef<HTMLDivElement>(null);
  const [precision, setPrecision] = useState(false);
  const drag = useRef<{ id: number; mode: CropMode; anchor: CropPoint; initial: CropRect;
    start: CropPoint; bounds: DOMRect } | null>(null);

  function checkTargetSize() {
    // Keep the stage stationary through a drag. Recheck on release, rotation or Reset.
    if (drag.current || !selectionRef.current) return;
    const bounds = selectionRef.current.getBoundingClientRect();
    setPrecision(bounds.width < 132 || bounds.height < 132);
  }
  useEffect(() => {
    const selection = selectionRef.current;
    if (!selection || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(checkTargetSize);
    observer.observe(selection);
    return () => observer.disconnect();
  }, []);

  function pointerDown(event: PointerEvent<HTMLDivElement>) {
    if (event.button !== 0 || !event.isPrimary || drag.current || !stageRef.current) return;
    const stage = stageRef.current;
    const bounds = stage.getBoundingClientRect();
    const mode = (event.target as HTMLElement).dataset.cropMode as CropMode | undefined;
    drag.current = { id: event.pointerId, mode: mode ?? 'draw', initial: rect, start: { x: event.clientX, y: event.clientY }, bounds, anchor: {
      x: (event.clientX - bounds.left) / bounds.width, y: (event.clientY - bounds.top) / bounds.height,
    } };
    event.preventDefault();
    stage.focus({ preventScroll: true });
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function pointerMove(event: PointerEvent<HTMLDivElement>) {
    const active = drag.current;
    if (!active || active.id !== event.pointerId) return;
    const delta = {
      x: (event.clientX - active.start.x) / active.bounds.width,
      y: (event.clientY - active.start.y) / active.bounds.height,
    };
    onChange(dragCrop(active.initial, active.mode, active.anchor, delta, active.bounds));
  }

  function finish(event: PointerEvent<HTMLDivElement>) {
    if (drag.current?.id !== event.pointerId) return;
    drag.current = null;
    checkTargetSize();
  }
  const pointerHandlers = { onPointerDown: pointerDown, onPointerMove: pointerMove, onPointerUp: finish, onPointerCancel: finish, onLostPointerCapture: finish };

  function keyDown(event: KeyboardEvent<HTMLDivElement>) {
    const arrows: Record<string, CropPoint> = {
      ArrowLeft: { x: -1, y: 0 }, ArrowRight: { x: 1, y: 0 },
      ArrowUp: { x: 0, y: -1 }, ArrowDown: { x: 0, y: 1 },
    };
    const step = arrows[event.key];
    if (!step || event.ctrlKey || event.metaKey || event.altKey) return;
    event.preventDefault();
    event.stopPropagation();
    const bounds = event.currentTarget.getBoundingClientRect();
    onChange(dragCrop(rect, event.shiftKey ? 'se' : 'move', rect, { x: step.x / bounds.width, y: step.y / bounds.height }, bounds));
  }

  return <>
    <Typography variant="body2" sx={{ mb: 1 }}>{t('notesDrawer.cropInstructions')}</Typography>
    <Box sx={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 1,
      position: 'relative', [touchLandscape]: { minHeight: 160 },
    }}>
      <Box ref={stageRef} data-testid="crop-stage" role="group" aria-label={t('notesDrawer.cropDialogTitle')} aria-describedby={hintId} tabIndex={0}
        onContextMenu={event => event.preventDefault()} onKeyDown={keyDown} {...pointerHandlers}
        sx={{ position: 'relative', maxWidth: '100%', minWidth: 0,
          '--crop-height': 'min(420px, max(96px, calc(100dvh - 190px)))',
          width: `min(100%, calc(var(--crop-height) * ${source.width / source.height}))`, overflow: 'hidden', touchAction: 'none', userSelect: 'none', WebkitTouchCallout: 'none',
          [touchLandscape]: { maxWidth: 'max(132px, calc(100% - 288px))' },
          '--hit': '16px', '@media (any-pointer: coarse)': { '--hit': '44px' },
          '&:focus-visible': { outline: '3px solid', outlineColor: 'primary.main', outlineOffset: 2 },
          '&:focus-visible + span': { display: 'block' },
        }}>
        <CropCanvas source={source} label={t('notesDrawer.cropSourceAlt')} />
          <Box ref={selectionRef} data-testid="crop-selection" sx={{ position: 'absolute', pointerEvents: 'none', boxSizing: 'border-box',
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
      </Box>
      <Typography component="span" id={hintId} variant="caption" sx={{ display: 'none' }}>
        {t('notesDrawer.cropKeyboard')}
      </Typography>
      {precision && <Box data-testid="crop-large-handles" sx={{ display: 'none', '@media (any-pointer: coarse)': { display: 'block' },
        textAlign: 'center', flexShrink: 0, maxWidth: 160,
        [touchLandscape]: { position: 'absolute', right: 0, width: 140 } }}>
        <Typography variant="caption">{t('notesDrawer.cropLargeHandles')}</Typography>
        <Box {...pointerHandlers} onContextMenu={event => event.preventDefault()} sx={{ position: 'relative', width: 132, height: 132, mx: 'auto',
          bgcolor: 'grey.800', touchAction: 'none', userSelect: 'none', WebkitTouchCallout: 'none' }}>
          <CropCanvas source={source} crop={rect} label={t('notesDrawer.cropDialogTitle')} />
          <Box aria-hidden="true" sx={{ position: 'absolute', inset: 0, display: 'grid', gridTemplateColumns: 'repeat(3, 44px)', gridTemplateRows: 'repeat(3, 44px)' }}>
            {cells.map(mode => <Box key={mode} data-crop-mode={mode} sx={{ display: 'grid', placeItems: 'center',
              '& svg': { pointerEvents: 'none', p: 0.375, borderRadius: '50%', color: 'common.white', bgcolor: theme => alpha(theme.palette.common.black, 0.7), fontSize: 24 } }}>
              {mode === 'move' ? <OpenWithIcon /> : <ArrowForwardIcon sx={{ transform: `rotate(${angles[mode]}deg)` }} />}
            </Box>)}
          </Box>
        </Box>
      </Box>}
    </Box>
  </>;
}
