import { useMemo, useState } from 'react';
import {
  Autocomplete,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControl,
  FormControlLabel,
  FormLabel,
  Radio,
  RadioGroup,
  Stack,
  TextField,
  Typography,
} from '@mui/material';
import { publicCropAPI } from '../../api/api';
import { extractApiErrorCode } from '../../api/errors';
import type { CropSpecies, CropSpeciesChange, CropSpeciesChangeType } from '../../api/types';
import { DisabledActionTooltip } from '../../components/DisabledActionTooltip';
import { useCompactMobileLayout } from '../../hooks/useCompactMobileLayout';
import {
  getCropSpeciesOptionLabel,
  getCropSpeciesSearchNames,
  isCropSpeciesSearchMatch,
} from '../../crops/cropSpeciesMatching';
import { useCropSpeciesOptions } from '../../crops/useCropSpeciesOptions';
import { useTranslation } from '../../i18n';
import { showGlobalSnackbar } from '../../utils/globalSnackbar';
import { SPECIES_CHANGES_PREFIX } from './cropSpeciesChangeDisplay';

const CHANGE_TYPES: CropSpeciesChangeType[] = ['split', 'merge', 'swap'];
const KNOWN_CREATE_ERRORS = new Set([
  'invalid_species_sets',
  'input_species_not_published',
  'output_species_rejected',
  'input_species_retired',
  'output_species_retired',
  'unknown_crop_species',
]);

/** How many species each side takes: `multiple` means two or more. */
const SIDES: Record<CropSpeciesChangeType, { inputMultiple: boolean; outputMultiple: boolean }> = {
  split: { inputMultiple: false, outputMultiple: true },
  merge: { inputMultiple: true, outputMultiple: false },
  swap: { inputMultiple: false, outputMultiple: false },
};

type FieldErrors = Partial<Record<'input' | 'output', string>>;

function filterSpecies(options: CropSpecies[], inputValue: string): CropSpecies[] {
  const search = inputValue.trim();
  if (!search) return options;
  return options.filter((option) => isCropSpeciesSearchMatch(search, getCropSpeciesSearchNames(option)));
}

interface SpeciesFieldProps {
  label: string;
  multiple: boolean;
  options: CropSpecies[];
  loading: boolean;
  value: CropSpecies[];
  error?: string;
  onChange: (value: CropSpecies[]) => void;
}

function SpeciesField({ label, multiple, options, loading, value, error, onChange }: SpeciesFieldProps) {
  const shared = {
    options,
    loading,
    getOptionLabel: (option: CropSpecies) => getCropSpeciesOptionLabel(option),
    isOptionEqualToValue: (option: CropSpecies, selected: CropSpecies) => option.id === selected.id,
    filterOptions: (list: CropSpecies[], state: { inputValue: string }) => filterSpecies(list, state.inputValue),
    renderInput: (params: object) => (
      <TextField {...params} label={label} error={Boolean(error)} helperText={error} />
    ),
  };
  return multiple ? (
    <Autocomplete<CropSpecies, true>
      {...shared}
      multiple
      value={value}
      onChange={(_, next) => onChange(next)}
    />
  ) : (
    <Autocomplete<CropSpecies, false>
      {...shared}
      value={value[0] ?? null}
      onChange={(_, next) => onChange(next ? [next] : [])}
    />
  );
}

function validate(
  type: CropSpeciesChangeType,
  inputs: CropSpecies[],
  outputs: CropSpecies[],
  t: (key: string) => string,
): FieldErrors {
  const prefix = `${SPECIES_CHANGES_PREFIX}.create.errors`;
  const sides = SIDES[type];
  const errors: FieldErrors = {};
  if (inputs.length === 0 || (sides.inputMultiple && inputs.length < 2)) {
    errors.input = t(sides.inputMultiple ? `${prefix}.inputMultiple` : `${prefix}.inputSingle`);
  }
  if (outputs.length === 0 || (sides.outputMultiple && outputs.length < 2)) {
    errors.output = t(sides.outputMultiple ? `${prefix}.outputMultiple` : `${prefix}.outputSingle`);
  } else if (type !== 'merge' && outputs.some((output) => inputs.some((input) => input.id === output.id))) {
    errors.output = t(`${prefix}.overlap`);
  }
  return errors;
}

export interface CropSpeciesChangeCreateDialogProps {
  onClose: () => void;
  onCreated: (change: CropSpeciesChange) => void;
}

/** Starts a draft: the kind of change, the species on each side and why. */
export default function CropSpeciesChangeCreateDialog({ onClose, onCreated }: CropSpeciesChangeCreateDialogProps) {
  const { t } = useTranslation(['crops', 'common']);
  // Phone portrait and short phone landscape both get the full screen.
  const fullScreen = useCompactMobileLayout();
  const prefix = `${SPECIES_CHANGES_PREFIX}.create`;
  const { species, loading } = useCropSpeciesOptions(true, true);
  const [type, setType] = useState<CropSpeciesChangeType>('split');
  const [inputs, setInputs] = useState<CropSpecies[]>([]);
  const [outputs, setOutputs] = useState<CropSpecies[]>([]);
  const [reason, setReason] = useState('');
  const [errors, setErrors] = useState<FieldErrors>({});
  const [busy, setBusy] = useState(false);

  // Only a published species can be changed; a proposed one can still become an output.
  const inputOptions = useMemo(() => species.filter((option) => option.status === 'published'), [species]);
  const sides = SIDES[type];

  const changeType = (next: CropSpeciesChangeType): void => {
    setType(next);
    // Keep what fits the new kind of change instead of clearing the moderator's picks.
    if (!SIDES[next].inputMultiple) setInputs((previous) => previous.slice(0, 1));
    if (!SIDES[next].outputMultiple) setOutputs((previous) => previous.slice(0, 1));
    setErrors({});
  };

  const submit = async (): Promise<void> => {
    if (busy) return;
    const nextErrors = validate(type, inputs, outputs, t);
    setErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0) return;
    setBusy(true);
    try {
      const response = await publicCropAPI.createSpeciesChange({
        change_type: type,
        input_species: inputs.map((option) => option.id),
        output_species: outputs.map((option) => option.id),
        reason: reason.trim(),
      });
      onCreated(response.data);
    } catch (error) {
      const code = extractApiErrorCode(error);
      showGlobalSnackbar({
        message: t(code && KNOWN_CREATE_ERRORS.has(code) ? `${prefix}.errors.${code}` : `${prefix}.error`),
        severity: 'error',
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open onClose={busy ? undefined : onClose} fullWidth maxWidth="sm" fullScreen={fullScreen}>
      <DialogTitle>{t(`${prefix}.title`)}</DialogTitle>
      <DialogContent>
        <Stack spacing={2} sx={{ mt: 1 }}>
          <FormControl>
            <FormLabel id="crop-species-change-type">{t(`${prefix}.type`)}</FormLabel>
            <RadioGroup
              aria-labelledby="crop-species-change-type"
              value={type}
              onChange={(event) => changeType(event.target.value as CropSpeciesChangeType)}
            >
              {CHANGE_TYPES.map((option) => (
                <FormControlLabel
                  key={option}
                  value={option}
                  control={<Radio size="small" />}
                  label={(
                    <Stack>
                      <Typography variant="body2">{t(`${SPECIES_CHANGES_PREFIX}.types.${option}`)}</Typography>
                      <Typography variant="caption" color="text.secondary">
                        {t(`${prefix}.typeHelp.${option}`)}
                      </Typography>
                    </Stack>
                  )}
                  sx={{ alignItems: 'flex-start', mb: 0.5, '& .MuiRadio-root': { pt: 0.25 } }}
                />
              ))}
            </RadioGroup>
          </FormControl>
          <SpeciesField
            label={t(sides.inputMultiple ? `${prefix}.inputMultiple` : `${prefix}.inputSingle`)}
            multiple={sides.inputMultiple}
            options={inputOptions}
            loading={loading}
            value={inputs}
            error={errors.input}
            onChange={setInputs}
          />
          <SpeciesField
            label={t(sides.outputMultiple ? `${prefix}.outputMultiple` : `${prefix}.outputSingle`)}
            multiple={sides.outputMultiple}
            options={species}
            loading={loading}
            value={outputs}
            error={errors.output}
            onChange={setOutputs}
          />
          <TextField
            label={t(`${prefix}.reason`)}
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            multiline
            minRows={2}
            slotProps={{ htmlInput: { maxLength: 2000 } }}
          />
        </Stack>
      </DialogContent>
      <DialogActions sx={{ flexWrap: 'wrap', gap: 1, '& > :not(style) ~ :not(style)': { ml: 0 } }}>
        <Button onClick={onClose} disabled={busy}>{t('library.moderation.cancel')}</Button>
        <DisabledActionTooltip title={busy ? t('common:disabledReasons.busy') : ''}>
          <Button variant="contained" disabled={busy} onClick={() => void submit()}>
            {busy ? t('library.moderation.saving') : t(`${prefix}.submit`)}
          </Button>
        </DisabledActionTooltip>
      </DialogActions>
    </Dialog>
  );
}
