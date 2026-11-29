import { useState, type KeyboardEvent } from 'react';
import { Alert, Box, Button, Paper, Stack, TextField, Typography } from '@mui/material';
import OpenWithIcon from '@mui/icons-material/OpenWith';
import { useTranslation } from '../i18n';
import {
  formatLocalizedNumber, formatLocalizedNumberForInput, getActiveFormattingLocale, parseLocalizedNumber,
} from '../utils/numberLocalization';

const NUDGE_M = 1;
const FINE_NUDGE_M = 0.1;
const ARROWS: Record<string, [number, number]> = {
  ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1],
};

const toInput = (value: number | null, locale: string) =>
  value === null ? '' : formatLocalizedNumberForInput(value, locale, { maximumFractionDigits: 2 });

export interface AreaMeasurements {
  name: string;
  lengthM: number | null;
  widthM: number | null;
}

/**
 * The compact measurement form of Graphic: a parcel or bed being created
 * (#1635) with its name, or the length and width of an existing area (#1636).
 * The rectangle on the canvas follows the values before anything is saved; a
 * new area can also be dragged or moved with the arrow keys.
 */
export function GraphicalAreaDraftPanel({
  title, values, nameEditable = true, notice = null, blockedReason, saving, error, unchanged = false,
  testId = 'graphical-area-draft', onChange, onNudge, onSave, onCancel,
}: {
  title: string;
  values: AreaMeasurements;
  /** Only a new area takes its name here. */
  nameEditable?: boolean;
  /** A short explanation above the actions, such as how a resize is anchored. */
  notice?: string | null;
  /** Why the area cannot be placed (an unmeasured parcel), or null. */
  blockedReason: string | null;
  saving: boolean;
  error: string | null;
  /** Nothing to save yet. */
  unchanged?: boolean;
  testId?: string;
  onChange: (values: AreaMeasurements) => void;
  /** Move the draft on screen, in meters; absent for an existing area. */
  onNudge?: (dxM: number, dyM: number) => void;
  onSave: () => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation(['fields', 'hierarchy', 'common']);
  const locale = getActiveFormattingLocale();
  const [length, setLength] = useState(() => toInput(values.lengthM, locale));
  const [width, setWidth] = useState(() => toInput(values.widthM, locale));
  const parse = (value: string) => {
    const parsed = parseLocalizedNumber(value, locale);
    return parsed !== null && parsed > 0 ? parsed : null;
  };
  // Values changed elsewhere, by the resize handles (#1636), replace what the inputs show.
  const [shown, setShown] = useState({ lengthM: values.lengthM, widthM: values.widthM });
  if (shown.lengthM !== values.lengthM || shown.widthM !== values.widthM) {
    setShown({ lengthM: values.lengthM, widthM: values.widthM });
    if (values.lengthM !== null && parse(length) !== values.lengthM) setLength(toInput(values.lengthM, locale));
    if (values.widthM !== null && parse(width) !== values.widthM) setWidth(toInput(values.widthM, locale));
  }
  const lengthM = parse(length);
  const widthM = parse(width);
  const measured = lengthM !== null && widthM !== null;
  const canSave = (!nameEditable || values.name.trim() !== '') && measured && !blockedReason && !saving && !unchanged;

  const update = (changed: Partial<AreaMeasurements>) => onChange({ name: values.name, lengthM, widthM, ...changed });
  const nudge = (event: KeyboardEvent<HTMLElement>) => {
    const arrow = ARROWS[event.key];
    if (!arrow || !onNudge) return;
    event.preventDefault();
    const step = event.shiftKey ? FINE_NUDGE_M : NUDGE_M;
    onNudge(arrow[0] * step, arrow[1] * step);
  };

  return (
    <Paper component="section" aria-label={title} data-graphical-annotation-obstacle data-testid={testId}
      elevation={4}
      onKeyDown={event => {
        if (event.key !== 'Escape') return;
        event.preventDefault();
        event.stopPropagation();
        onCancel();
      }}
      sx={{
        position: 'absolute', zIndex: 3, top: 48, left: 12, width: 'min(340px, calc(100% - 88px))', p: 1.5,
        // Short phone landscape: the form scrolls instead of hiding Save below the canvas.
        maxHeight: 'calc(100% - 56px)', overflowY: 'auto', overscrollBehavior: 'contain',
      }}>
      <Stack spacing={1.25} component="form" noValidate onSubmit={event => {
        event.preventDefault();
        if (canSave) onSave();
      }}>
        <Typography component="h2" variant="subtitle2" sx={{ overflowWrap: 'anywhere' }}>{title}</Typography>
        {nameEditable && <TextField size="small" required autoFocus label={t('graphical.draft.name')} value={values.name}
          onChange={event => update({ name: event.target.value })} />}
        <Stack direction="row" spacing={1}>
          <TextField size="small" required autoFocus={!nameEditable} label={t('hierarchy:columns.length')} value={length}
            slotProps={{ htmlInput: { inputMode: 'decimal' } }}
            onChange={event => { setLength(event.target.value); update({ lengthM: parse(event.target.value) }); }} />
          <TextField size="small" required label={t('hierarchy:columns.width')} value={width}
            slotProps={{ htmlInput: { inputMode: 'decimal' } }}
            onChange={event => { setWidth(event.target.value); update({ widthM: parse(event.target.value) }); }} />
        </Stack>
        <Typography variant="body2" role="status">
          {measured ? t('graphical.draft.area', {
            area: formatLocalizedNumber(lengthM * widthM, locale, { maximumFractionDigits: 2 }),
          }) : t('graphical.draft.enterDimensions')}
        </Typography>
        {notice && <Typography variant="caption" color="text.secondary" component="p"
          sx={{ '@media (max-height: 500px)': { display: 'none' } }}>{notice}</Typography>}
        {blockedReason ? <Alert severity="info">{blockedReason}</Alert> : onNudge && (
          <Box>
            <Button size="small" variant="outlined" startIcon={<OpenWithIcon fontSize="small" />} disabled={!measured}
              onKeyDown={nudge} aria-keyshortcuts="ArrowLeft ArrowRight ArrowUp ArrowDown Shift+ArrowLeft"
              aria-description={t('graphical.draft.moveHint')} sx={{ minHeight: 44 }}>
              {t('graphical.draft.move')}
            </Button>
            <Typography variant="caption" color="text.secondary" component="p" sx={{
              mt: 0.5, display: { xs: 'none', sm: 'block' }, '@media (max-height: 500px)': { display: 'none' },
            }}>{t('graphical.draft.moveHint')}</Typography>
          </Box>
        )}
        {error && <Alert severity="error">{error}</Alert>}
        <Stack direction="row" spacing={1} sx={{ justifyContent: 'flex-end' }}>
          <Button onClick={onCancel} sx={{ minHeight: 44 }}>{t('common:actions.cancel')}</Button>
          <Button type="submit" variant="contained" disabled={!canSave} sx={{ minHeight: 44 }}>
            {t('common:actions.save')}</Button>
        </Stack>
      </Stack>
    </Paper>
  );
}

/**
 * The instruction shown while a parcel or bed is drawn on the canvas (#1635),
 * with the live metric size of the rectangle and a way out.
 */
export function GraphicalDrawingBanner({ title, sizeLabel, onCancel }: {
  title: string;
  /** The live length, width and area of the rectangle, once drawing has started. */
  sizeLabel: string | null;
  onCancel: () => void;
}) {
  const { t } = useTranslation(['fields', 'common']);
  return (
    <Paper component="section" aria-label={title} data-graphical-annotation-obstacle data-testid="graphical-draw-banner"
      elevation={4}
      sx={{ position: 'absolute', zIndex: 3, top: 48, left: 12, width: 'min(340px, calc(100% - 88px))', px: 1.5, py: 1 }}>
      <Stack direction={{ xs: 'column', sm: 'row' }} spacing={{ xs: 0.5, sm: 1 }} sx={{ alignItems: { xs: 'stretch', sm: 'center' } }}>
        <Box sx={{ flex: 1, minWidth: 0 }}>
          <Typography component="h2" variant="subtitle2" sx={{ overflowWrap: 'anywhere' }}>{title}</Typography>
          {/* Short phone landscape keeps the canvas free: the hint is also in the action name. */}
          <Typography variant="body2" color="text.secondary"
            sx={{ '@media (max-height: 500px)': { display: 'none' } }}>{t('graphical.draw.hint')}</Typography>
          <Typography variant="body2" role="status" aria-live="polite" sx={{ minHeight: '1.5em' }}>{sizeLabel}</Typography>
        </Box>
        <Button autoFocus onClick={onCancel} sx={{ minHeight: 44, flexShrink: 0, alignSelf: { xs: 'flex-end', sm: 'center' } }}>
          {t('common:actions.cancel')}</Button>
      </Stack>
    </Paper>
  );
}
