import { useId, useRef, useState } from 'react';
import { Alert, Button, Dialog, DialogActions, DialogContent, DialogTitle, FormControlLabel, Radio, RadioGroup, Stack, Typography } from '@mui/material';
import { useTranslation } from '../i18n';
import { DisabledActionTooltip } from '../components/DisabledActionTooltip';
import type { CropExportFormat } from '../crops/exportFormatPreference';

interface ScopeOption<S> { value: S; label: string; disabledReason?: string }
interface Props<S extends string, F extends CropExportFormat> {
  open: boolean;
  title: string;
  scopes: ScopeOption<S>[];
  initialScope: S;
  formats: readonly F[];
  readFormat: (fallback?: F) => F;
  saveFormat: (format: F) => boolean;
  onExport: (scope: S, format: F) => Promise<boolean | 'empty'>;
  onClose: () => void;
  /** Label keys under `crops:export.` that replace the default label of a format. */
  formatLabelKeys?: Partial<Record<F, string>>;
}

const FORMAT_KEYS = { ods: 'formatOds', xlsx: 'formatXlsx', csv: 'formatCsv', json: 'formatJson' };

interface SavedFormat<F> { format: F; persisted: boolean }

export function ExportDialog<S extends string, F extends CropExportFormat>(props: Props<S, F>) {
  const [last, remember] = useState<SavedFormat<F>>();
  if (!props.open) return null;
  return <ExportForm key={props.initialScope} {...props} last={last} remember={remember} />;
}

function ExportForm<S extends string, F extends CropExportFormat>({
  title, scopes, initialScope, formats, readFormat, saveFormat, onExport, onClose, last, remember,
  formatLabelKeys,
}: Props<S, F> & { last?: SavedFormat<F>; remember: (choice: SavedFormat<F>) => void }) {
  const { t } = useTranslation(['crops', 'common']);
  const id = useId();
  const [scope, setScope] = useState(initialScope);
  const [format, setFormat] = useState<F>(() => last && !last.persisted ? last.format : readFormat(last?.format));
  const busy = useRef(false);
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState<'empty' | 'error'>();
  const reason = scopes.find(option => option.value === scope)?.disabledReason;

  async function submit() {
    if (busy.current || reason) return;
    busy.current = true;
    setLoading(true);
    setMessage(undefined);
    try {
      const result = await onExport(scope, format);
      if (result !== true) {
        setMessage(result === 'empty' ? 'empty' : 'error');
        return;
      }
      remember({ format, persisted: saveFormat(format) });
      onClose();
    } catch {
      setMessage('error');
    } finally {
      busy.current = false;
      setLoading(false);
    }
  }

  return <Dialog open onClose={() => { if (!busy.current) onClose(); }}
    maxWidth="xs" fullWidth aria-labelledby={id}>
    <DialogTitle id={id}>{title}</DialogTitle>
    <DialogContent aria-busy={loading}>
      <Stack spacing={1.5}>
        <div>
          <Typography id={id + '-scope'} variant="subtitle2">{t('export.scopeLabel')}</Typography>
          <RadioGroup aria-labelledby={id + '-scope'} value={scope} onChange={event => {
            setScope(event.target.value as S); setMessage(undefined);
          }}>
            {scopes.map(option => <FormControlLabel key={option.value} value={option.value} label={option.label}
              disabled={loading || Boolean(option.disabledReason)} control={<Radio size="small" />} />)}
          </RadioGroup>
          {reason && <Typography variant="caption">{reason}</Typography>}
        </div>
        <div>
          <Typography id={id + '-format'} variant="subtitle2">{t('export.formatLabel')}</Typography>
          <RadioGroup aria-labelledby={id + '-format'} value={format} onChange={event => setFormat(event.target.value as F)}>
            {formats.map(value => <FormControlLabel key={value} value={value} disabled={loading}
              label={t('export.' + (formatLabelKeys?.[value] ?? FORMAT_KEYS[value]))} control={<Radio size="small" />} />)}
          </RadioGroup>
        </div>
        {message && <Alert severity={message === 'empty' ? 'info' : 'error'}>{t('common:tableExport.' + message)}</Alert>}
      </Stack>
    </DialogContent>
    {loading && <Typography role="status" variant="body2" sx={{ px: 3 }}>{t('common:messages.loading')}</Typography>}
    <DialogActions>
      <DisabledActionTooltip title={loading ? t('common:disabledReasons.busy') : ''}>
        <Button variant="outlined" disabled={loading} onClick={onClose}>{t('export.cancel')}</Button>
      </DisabledActionTooltip>
      <DisabledActionTooltip title={loading ? t('common:disabledReasons.busy') : reason ?? ''}>
        <Button variant="contained" disabled={loading || Boolean(reason)} onClick={() => void submit()}>{t('export.submit')}</Button>
      </DisabledActionTooltip>
    </DialogActions>
  </Dialog>;
}
