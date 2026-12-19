import type { JSX, Ref } from 'react';
import { Link, Stack, TextField } from '@mui/material';

import { getEppoTaxonUrl } from '../../crops/eppoCode';
import { useTranslation } from '../../i18n';

export interface SpeciesEppoFieldsProps {
  eppoCode: string;
  onEppoCodeChange: (value: string) => void;
  invalid?: boolean;
  disabled?: boolean;
  inputRef?: Ref<HTMLInputElement>;
}

/**
 * Moderator-only EPPO code input for a CropSpecies. The evidence URL is never
 * typed: it follows from the code, so the field offers a link to check the
 * code in the EPPO database instead.
 */
export function SpeciesEppoFields({
  eppoCode,
  onEppoCodeChange,
  invalid = false,
  disabled = false,
  inputRef,
}: SpeciesEppoFieldsProps): JSX.Element {
  const { t } = useTranslation('crops');
  const taxonUrl = getEppoTaxonUrl(eppoCode);

  return (
    <Stack spacing={0.5}>
      <TextField
        inputRef={inputRef}
        label={t('library.moderation.species.eppoCodeLabel')}
        value={eppoCode}
        onChange={(event) => onEppoCodeChange(event.target.value.toUpperCase())}
        disabled={disabled}
        error={invalid}
        helperText={invalid
          ? t('library.moderation.species.eppoErrors.invalidCode')
          : t('library.moderation.species.eppoCodeHint')}
        slotProps={{ htmlInput: { maxLength: 6 } }}
        fullWidth
      />
      {taxonUrl ? (
        <Link
          href={taxonUrl}
          target="_blank"
          rel="noopener noreferrer"
          variant="body2"
          underline="hover"
          sx={{ alignSelf: 'flex-start' }}
        >
          {t('library.moderation.species.eppoCheckLink')}
        </Link>
      ) : null}
    </Stack>
  );
}
