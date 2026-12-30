import { useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import {
  Alert, Box, Button, Checkbox, FormControlLabel, Popover, Stack, TextField, Typography,
} from '@mui/material';
import SettingsOutlinedIcon from '@mui/icons-material/SettingsOutlined';
import type { Location, LocationPathSpacing } from '../api/types';
import { explainGraphicSaveError } from '../api/errors';
import { defaultLocationPathSpacing, getLocationPathSpacing } from '../components/hierarchy/utils/locationPathSpacing';
import { useTranslation } from '../i18n';
import type { Measurements } from '../utils/measurements';
import { focusFirstInvalidField } from '../utils/formValidation';
import { DisabledActionTooltip } from '../components/DisabledActionTooltip';
import { ResponsiveToolbarAction } from '../components/buttons/ResponsiveToolbarAction';
import { useMeasurements } from '../hooks/useMeasurements';
import { useTouchOnly } from '../hooks/useTouchOnly';
import { getGraphicalPortalContainer } from './useGraphicalStageSize';

export type OpenGraphicalSettings = (anchor: HTMLButtonElement, keyboard: boolean) => void;

interface SpacingDraft {
  bed: string;
  parcel: string;
  snap: boolean;
}

const toDraft = (spacing: LocationPathSpacing, measurements: Measurements): SpacingDraft => ({
  bed: measurements.input(spacing.bed_path_spacing_cm, 'smallLength', { maximumSignificantDigits: 17 }),
  parcel: measurements.input(spacing.parcel_path_spacing_cm, 'smallLength', { maximumSignificantDigits: 17 }),
  snap: spacing.snap_to_path_spacing,
});

const isValidSpacing = (value: number | null): value is number =>
  value !== null && Number.isFinite(value) && value >= 0;

export function GraphicalSettingsControl({
  location, onSave, compact, children,
}: {
  location: Location;
  onSave: (id: number, spacing: LocationPathSpacing) => Promise<void>;
  compact: boolean;
  children?: (openSettings: OpenGraphicalSettings) => ReactNode;
}) {
  const { t } = useTranslation(['fields', 'common']);
  const measurements = useMeasurements();
  const stored = getLocationPathSpacing(location);
  const id = useId();
  const touchOnly = useTouchOnly();
  const [openedByKeyboard, setOpenedByKeyboard] = useState(false);
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  const [draft, setDraft] = useState<SpacingDraft>(() => toDraft(stored, measurements));
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const savingRef = useRef(false);
  const bedFieldRef = useRef<HTMLDivElement | null>(null);
  const bedInputRef = useRef<HTMLInputElement | null>(null);
  const parcelFieldRef = useRef<HTMLDivElement | null>(null);
  const parcelInputRef = useRef<HTMLInputElement | null>(null);
  const bed = measurements.parse(draft.bed, 'smallLength', stored.bed_path_spacing_cm);
  const parcel = measurements.parse(draft.parcel, 'smallLength', stored.parcel_path_spacing_cm);

  const open: OpenGraphicalSettings = (trigger, keyboard) => {
    setDraft(toDraft(stored, measurements));
    setSaveError(null);
    setOpenedByKeyboard(keyboard);
    setAnchor(trigger);
  };

  const submit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (savingRef.current || location.id === undefined) return;
    const bedValid = isValidSpacing(bed);
    const parcelValid = isValidSpacing(parcel);
    if (!bedValid || !parcelValid) {
      focusFirstInvalidField([
        !bedValid && { focusTarget: bedInputRef.current, scrollTarget: bedFieldRef.current },
        !parcelValid && { focusTarget: parcelInputRef.current, scrollTarget: parcelFieldRef.current },
      ]);
      return;
    }
    savingRef.current = true;
    setSaving(true);
    setSaveError(null);
    try {
      await onSave(location.id, {
        bed_path_spacing_cm: bed,
        parcel_path_spacing_cm: parcel,
        snap_to_path_spacing: draft.snap,
      });
      setAnchor(null);
    } catch (failure) {
      setSaveError(explainGraphicSaveError(failure, t, {
        fallback: t('graphical.spacing.saveError'),
        unconfirmedFallback: t('graphical.spacing.saveUnconfirmed'),
        operation: 'area_save',
      }).message);
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  return (
    <>
      {!compact && <ResponsiveToolbarAction
        variant="outlined"
        label={t('graphical.settings')}
        iconOnly
        icon={<SettingsOutlinedIcon fontSize="small" />}
        aria-haspopup="dialog"
        aria-expanded={Boolean(anchor)}
        aria-controls={anchor ? id : undefined}
        onClick={event => open(event.currentTarget, event.detail === 0)}
      />}
      {children?.(open)}
      <Popover
        open={Boolean(anchor)}
        anchorEl={anchor}
        onClose={() => { if (!savingRef.current) setAnchor(null); }}
        container={getGraphicalPortalContainer()}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'left' }}
        slotProps={{ paper: {
          id, role: 'dialog', 'aria-modal': true, 'aria-labelledby': `${id}-title`,
          sx: { width: 380, maxWidth: 'calc(100% - 32px)', mt: 0.5 },
        } }}
      >
        <Stack component="form" noValidate spacing={1.5} sx={{ p: 2 }} onSubmit={event => { void submit(event); }}>
          <Typography id={`${id}-title`} component="h2" variant="subtitle1" sx={{ fontWeight: 600 }}>
            {t('graphical.settings')}
          </Typography>
          <Typography component="h3" variant="subtitle2">{t('graphical.spacing.title')}</Typography>
          {(['bed', 'parcel'] as const).map(kind => {
            const valid = isValidSpacing(kind === 'bed' ? bed : parcel);
            return (
              <TextField
                key={kind}
                ref={kind === 'bed' ? bedFieldRef : parcelFieldRef}
                inputRef={kind === 'bed' ? bedInputRef : parcelInputRef}
                autoFocus={kind === 'bed'}
                size="small"
                slotProps={{ htmlInput: { inputMode: 'decimal' } }}
                label={t(`graphical.spacing.${kind}`, { unit: measurements.unit('smallLength') })}
                value={draft[kind]}
                disabled={saving}
                error={!valid}
                helperText={!valid ? t('graphical.spacing.invalid') : undefined}
                onChange={event => {
                  const value = event.target.value;
                  setDraft(current => ({ ...current, [kind]: value }));
                }}
              />
            );
          })}
          <FormControlLabel
            control={<Checkbox checked={draft.snap} disabled={saving}
              onChange={(_, checked) => setDraft(current => ({ ...current, snap: checked }))} />}
            label={t('graphical.spacing.snap')}
          />
          {!touchOnly || openedByKeyboard ? (
            <Typography variant="body2" color="text.secondary">{t('graphical.spacing.bypass')}</Typography>
          ) : null}
          {saveError ? (
            <Alert severity="error" sx={{ '& .MuiAlert-message': { overflowWrap: 'anywhere', whiteSpace: 'pre-line', minWidth: 0 } }}>
              {saveError}
            </Alert>
          ) : null}
          <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.5, justifyContent: 'flex-end' }}>
            <Button type="button" disabled={saving} onClick={() => setDraft(toDraft(defaultLocationPathSpacing, measurements))}>
              {t('graphical.spacing.reset')}
            </Button>
            <Button type="button" disabled={saving} onClick={() => setAnchor(null)}>{t('cancel')}</Button>
            <DisabledActionTooltip title={saving ? t('common:disabledReasons.busy') : ''}>
              <Button
                type="submit"
                variant="contained"
                loading={saving}
                loadingPosition="start"
              >
                <span>
                  {t('graphical.spacing.apply')}
                </span>
              </Button>
            </DisabledActionTooltip>
          </Box>
        </Stack>
      </Popover>
    </>
  );
}
