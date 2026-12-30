import { useId, useState, type FormEvent } from 'react';
import {
  Alert, Button, Dialog, DialogActions, DialogContent, DialogTitle, Stack, TextField, Typography,
} from '@mui/material';
import { useTranslation } from '../i18n';
import { useMetreDisplay } from '../hooks/useMetreDisplay';
import type { MetreDisplay } from '../utils/metreDisplay';
import { formatLocalizedNumberForInput, getActiveFormattingLocale } from '../utils/numberLocalization';
import { getGraphicalPortalContainer } from './useGraphicalStageSize';

type Position = { x: number; y: number };

function parsePosition(value: string, locale: string, metres: MetreDisplay, stored: number): number | null {
  const raw = value.trim();
  if (!/^[+-]?(?:\d+(?:[.,]\d{1,2})?|[.,]\d{1,2})$/.test(raw)) return null;
  if (raw.includes(',') && !formatLocalizedNumberForInput(0.5, locale).includes(',')) return null;
  const parsed = metres.parse(raw, 2, [stored]);
  return parsed !== null && Number.isFinite(parsed) ? parsed : null;
}

export function GraphicalAreaPositionDialog({
  name, kind, position, error, saving, onInputChange, onApply, onClose, onReload,
}: {
  name: string;
  kind: 'bed' | 'field';
  position: Position;
  error?: string;
  saving: boolean;
  onInputChange: () => void;
  onApply: (position: Position) => void;
  onClose: () => void;
  onReload?: () => void;
}) {
  const { t } = useTranslation(['fields', 'common']);
  const titleId = useId();
  const referenceId = useId();
  const locale = getActiveFormattingLocale();
  const metres = useMetreDisplay('extent');
  const [values, setValues] = useState(() => ({
    x: metres.input(position.x, { maximumFractionDigits: 2 }),
    y: metres.input(position.y, { maximumFractionDigits: 2 }),
  }));
  const [attempted, setAttempted] = useState(false);
  const x = parsePosition(values.x, locale, metres, position.x);
  const y = parsePosition(values.y, locale, metres, position.y);
  const invalid = x === null || y === null;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (saving) return;
    setAttempted(true);
    if (invalid) return;
    onApply({ x, y });
  };
  return (
    <Dialog open onClose={saving ? undefined : onClose} container={getGraphicalPortalContainer()}
      aria-labelledby={titleId} aria-describedby={referenceId} maxWidth="xs" fullWidth
      slotProps={{ paper: { sx: { m: { xs: 2, sm: 4 }, width: { xs: 'calc(100% - 32px)' } } } }}>
      <form onSubmit={submit} noValidate>
        <DialogTitle id={titleId}>{t('graphical.position.title')}</DialogTitle>
        <DialogContent>
          <Typography variant="subtitle2" sx={{ overflowWrap: 'anywhere' }}>{name}</Typography>
          <Typography id={referenceId} variant="body2" color="text.secondary" sx={{ mb: 2 }}>
            {t(kind === 'bed' ? 'graphical.position.parcelOrigin' : 'graphical.position.locationOrigin')}
          </Typography>
          <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2}>
            {(['x', 'y'] as const).map(axis => (
              <TextField key={axis} label={t(`graphical.position.${axis}`, { unit: metres.unit })} value={values[axis]}
                autoFocus={axis === 'x'} fullWidth disabled={saving}
                slotProps={{ htmlInput: { inputMode: 'decimal', autoComplete: 'off' } }}
                sx={{ '& .MuiInputBase-root': { minHeight: 44 } }}
                error={attempted && (axis === 'x' ? x : y) === null}
                onChange={event => {
                  const value = event.target.value;
                  setValues(previous => ({ ...previous, [axis]: value }));
                  onInputChange();
                }} />
            ))}
          </Stack>
          {attempted && invalid && <Alert severity="error" sx={{ mt: 2 }}>{t('graphical.position.invalid')}</Alert>}
          {error && <Alert severity="error" sx={{
            mt: 2,
            '& .MuiAlert-message': { overflowWrap: 'anywhere', whiteSpace: 'pre-line', minWidth: 0 },
          }} action={onReload
            ? <Button color="inherit" disabled={saving} onClick={onReload}
                sx={{ minHeight: 44 }}>{t('graphical.position.reload')}</Button>
            : undefined}>{error}</Alert>}
        </DialogContent>
        <DialogActions sx={{ flexWrap: 'wrap' }}>
          <Button disabled={saving} onClick={onClose} sx={{ minHeight: 44 }}>{t('common:actions.cancel')}</Button>
          <Button type="submit" disabled={saving} variant="contained"
            sx={{ minHeight: 44 }}>{t('graphical.position.apply')}</Button>
        </DialogActions>
      </form>
    </Dialog>
  );
}
