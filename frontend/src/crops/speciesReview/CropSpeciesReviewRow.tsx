import { useRef, useState } from 'react';
import {
  Alert,
  Box,
  Checkbox,
  Chip,
  FormControlLabel,
  MenuItem,
  Stack,
  TextField,
  Typography,
} from '@mui/material';
import type { CropSpecies, CropSpeciesReviewItem, CropSpeciesReviewOption } from '../../api/types';
import { formatPublicCropFieldChanges } from '../../crop-library/components/publicCropLibrary/formatters';
import { useTranslation } from '../../i18n';
import { CropSpeciesPicker } from '../CropSpeciesPicker';
import {
  selectedOption,
  type SpeciesReviewChoiceValue,
  type SpeciesReviewRowError,
  type SpeciesReviewRowState,
} from './speciesReviewModel';
import { useMeasurements } from '../../hooks/useMeasurements';

const PREFIX = 'speciesReview';

interface CropSpeciesReviewRowProps {
  item: CropSpeciesReviewItem;
  row: SpeciesReviewRowState;
  busy: boolean;
  /** The row's field error, set once a submit was attempted. */
  error: SpeciesReviewRowError | null;
  species: CropSpecies[];
  speciesLoading: boolean;
  /** Updates the row from its latest state, so late responses never overwrite newer input. */
  onChange: (update: (row: SpeciesReviewRowState) => SpeciesReviewRowState) => void;
  /** Loads what moving the crop to any other species would change. */
  onPickOther: (species: CropSpecies) => Promise<CropSpeciesReviewOption | null>;
}

function LeftBehindWarning({ item, option, error }: {
  item: CropSpeciesReviewItem;
  option: CropSpeciesReviewOption;
  error: boolean;
}) {
  const { t } = useTranslation(['crops', 'common']);
  const measurements = useMeasurements();
  if (option.left_behind_varieties.length === 0) return null;
  return (
    <Alert severity={error ? 'error' : 'warning'} data-testid={`species-review-left-behind-${item.crop_id}`}>
      <Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>
        {t(`${PREFIX}.leftBehind`, {
          species: item.crop_species?.display_name ?? '',
          names: option.left_behind_varieties.map((variety) => variety.display_name).join(', '),
        })}
      </Typography>
      {option.left_behind_varieties
        .filter((variety) => variety.changed_values.length > 0)
        .map((variety) => (
          <Typography key={variety.crop_id} variant="body2" sx={{ overflowWrap: 'anywhere' }}>
            {t(`${PREFIX}.leftBehindValues`, {
              name: variety.display_name,
              changes: formatPublicCropFieldChanges(variety.changed_values, t, measurements),
            })}
          </Typography>
        ))}
      {error ? (
        <Typography variant="body2" sx={{ fontWeight: 500 }}>{t(`${PREFIX}.decideLeftBehind`)}</Typography>
      ) : null}
    </Alert>
  );
}

function OptionDetails({ item, option }: { item: CropSpeciesReviewItem; option: CropSpeciesReviewOption }) {
  const { t } = useTranslation(['crops', 'common']);
  const measurements = useMeasurements();
  if (option.blocked_reason) {
    return (
      <Alert severity="warning" data-testid={`species-review-blocked-${item.crop_id}`}>
        {t(`${PREFIX}.blocked.${option.blocked_reason}`, { species: option.species.display_name })}
      </Alert>
    );
  }
  const lines: string[] = [];
  if (item.is_variety) {
    lines.push(option.general_crop
      ? t(`${PREFIX}.generalCrop.${option.general_crop.source}`, { name: option.general_crop.name })
      : t(`${PREFIX}.generalCrop.none`));
    const changes = formatPublicCropFieldChanges(option.changed_values, t, measurements);
    lines.push(changes
      ? t(`${PREFIX}.changedValues`, { changes })
      : t(`${PREFIX}.noChangedValues`));
  }
  return (
    <>
      {lines.map((line) => (
        <Typography key={line} variant="body2" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>
          {line}
        </Typography>
      ))}
    </>
  );
}

/**
 * One affected crop: what the library did, the decision (apply an offered
 * species, choose another one, keep, or decide later), and for an applied
 * species the rename, the general crop it inherits from afterwards and the
 * values that change.
 */
export function CropSpeciesReviewRow({
  item, row, busy, error, species, speciesLoading, onChange, onPickOther,
}: CropSpeciesReviewRowProps) {
  const { t } = useTranslation(['crops', 'common']);
  const [otherInput, setOtherInput] = useState('');
  const [otherSpecies, setOtherSpecies] = useState<CropSpecies | null>(null);
  const latestPick = useRef<number | null>(null);
  const currentSpecies = item.crop_species?.display_name ?? '';
  const option = selectedOption(item, row);
  const choices: { value: SpeciesReviewChoiceValue; label: string }[] = [
    { value: '', label: t(`${PREFIX}.choices.undecided`) },
    ...item.options.map((offered) => ({
      value: `species:${offered.species.id}` as const,
      label: t(
        offered.species.id === item.suggested_species_id ? `${PREFIX}.choices.suggested` : `${PREFIX}.choices.apply`,
        { species: offered.species.display_name },
      ),
    })),
    { value: 'other', label: t(`${PREFIX}.choices.other`) },
    { value: 'keep', label: t(`${PREFIX}.choices.keep`, { species: currentSpecies }) },
  ];
  const kindText = t(`${PREFIX}.kind.${item.kind}`, {
    entry: item.library_entry.display_name,
    species: item.kind === 'moved'
      ? item.options.find((offered) => offered.species.id === item.suggested_species_id)?.species.display_name ?? ''
      : currentSpecies,
  });

  const pickOther = async (picked: CropSpecies | null): Promise<void> => {
    setOtherSpecies(picked);
    latestPick.current = picked?.id ?? null;
    onChange((current) => ({ ...current, otherOption: null }));
    if (!picked) return;
    const loaded = await onPickOther(picked);
    // A slower answer for an earlier pick must not replace the species shown now.
    if (latestPick.current !== picked.id) return;
    onChange((current) => ({ ...current, otherOption: loaded }));
  };

  return (
    <Box
      component="li"
      sx={{ border: 1, borderColor: 'divider', borderRadius: 1, p: 1.5 }}
      data-testid={`species-review-row-${item.crop_id}`}
    >
      <Stack
        direction={{ xs: 'column', md: 'row' }}
        spacing={1.5}
        sx={{ justifyContent: 'space-between', alignItems: { xs: 'stretch', md: 'flex-start' } }}
      >
        <Box sx={{ minWidth: 0, flex: 1 }}>
          <Stack direction="row" spacing={1} useFlexGap sx={{ alignItems: 'center', flexWrap: 'wrap', rowGap: 0.5 }}>
            <Typography variant="subtitle2" sx={{ overflowWrap: 'anywhere' }}>{item.display_name}</Typography>
            <Chip
              size="small"
              variant="outlined"
              label={t(item.is_variety ? `${PREFIX}.variety` : `${PREFIX}.general`)}
            />
          </Stack>
          <Typography variant="body2" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>
            {t(`${PREFIX}.currentSpecies`, { species: currentSpecies })}
          </Typography>
          <Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>{kindText}</Typography>
        </Box>
        <TextField
          select
          size="small"
          label={t(`${PREFIX}.decision`)}
          value={row.choice}
          disabled={busy}
          onChange={(event) => {
            const choice = event.target.value as SpeciesReviewChoiceValue;
            onChange((current) => ({ ...current, choice }));
          }}
          sx={{ width: { xs: '100%', md: 360 }, flexShrink: 0 }}
          slotProps={{
            select: { displayEmpty: true },
            inputLabel: { shrink: true },
            htmlInput: { 'data-testid': `species-review-choice-${item.crop_id}` },
          }}
        >
          {choices.map((choice) => (
            <MenuItem key={choice.value || 'undecided'} value={choice.value}>{choice.label}</MenuItem>
          ))}
        </TextField>
      </Stack>
      {row.choice === 'other' ? (
        <Box sx={{ mt: 1.5 }}>
          <CropSpeciesPicker
            species={species}
            loading={speciesLoading}
            value={otherSpecies}
            onChange={(picked) => void pickOther(picked)}
            inputValue={otherInput}
            onInputValueChange={setOtherInput}
            proposalName={null}
            onProposalNameChange={() => undefined}
            allowProposal={false}
            label={t(`${PREFIX}.otherSpecies`)}
            errorText={error === 'chooseSpecies' ? t(`${PREFIX}.chooseSpecies`) : undefined}
            disabled={busy}
          />
        </Box>
      ) : null}
      {option ? (
        <Stack spacing={0.5} sx={{ mt: 1 }}>
          <OptionDetails item={item} option={option} />
          {!option.blocked_reason ? (
            <LeftBehindWarning item={item} option={option} error={error === 'groupUndecided'} />
          ) : null}
          {!option.blocked_reason ? (
            <FormControlLabel
              control={(
                <Checkbox
                  size="small"
                  checked={row.rename && !option.rename_conflict}
                  disabled={busy || option.rename_conflict}
                  onChange={(event) => {
                    const rename = event.target.checked;
                    onChange((current) => ({ ...current, rename }));
                  }}
                />
              )}
              label={(
                <Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>
                  {t(`${PREFIX}.rename`, { name: option.new_display_name })}
                  {option.rename_conflict ? ` ${t(`${PREFIX}.renameConflict`)}` : ''}
                </Typography>
              )}
            />
          ) : null}
          {!option.blocked_reason && item.group_varieties.length > 0 ? (
            <FormControlLabel
              control={(
                <Checkbox
                  size="small"
                  checked={row.varietyIds.length > 0}
                  disabled={busy}
                  onChange={(event) => {
                    const varietyIds = event.target.checked ? item.group_varieties.map((variety) => variety.crop_id) : [];
                    onChange((current) => ({ ...current, varietyIds }));
                  }}
                />
              )}
              label={(
                <Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>
                  {t(`${PREFIX}.moveVarieties`, {
                    names: item.group_varieties.map((variety) => variety.display_name).join(', '),
                  })}
                </Typography>
              )}
            />
          ) : null}
        </Stack>
      ) : null}
    </Box>
  );
}
