import type { JSX } from 'react';
import { Stack, TextField } from '@mui/material';

import { EPPO_TAXON_URL_PREFIX, type EppoValidationErrorKey, normalizeEppoCode } from '../../crops/eppoCode';
import { useTranslation } from '../../i18n';

export interface SpeciesEppoFieldsProps {
  eppoCode: string;
  eppoSourceUrl: string;
  onEppoCodeChange: (value: string) => void;
  onEppoSourceUrlChange: (value: string) => void;
  error?: { field: 'eppo_code' | 'eppo_source_url'; errorKey: EppoValidationErrorKey } | null;
  disabled?: boolean;
}

/** Moderator-only EPPO code and matching gd.eppo.int evidence-URL inputs for CropSpecies. */
export function SpeciesEppoFields({
  eppoCode,
  eppoSourceUrl,
  onEppoCodeChange,
  onEppoSourceUrlChange,
  error = null,
  disabled = false,
}: SpeciesEppoFieldsProps): JSX.Element {
  const { t } = useTranslation('crops');
  const normalizedCode = normalizeEppoCode(eppoCode);
  const exampleUrl = `${EPPO_TAXON_URL_PREFIX}${normalizedCode || 'CUMSA'}`;
  const codeErrorText = error?.field === 'eppo_code'
    ? t(`library.moderation.species.eppoErrors.${error.errorKey}`, { exampleUrl })
    : undefined;
  const sourceErrorText = error?.field === 'eppo_source_url'
    ? t(`library.moderation.species.eppoErrors.${error.errorKey}`, { exampleUrl })
    : undefined;

  return (
    <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1.5}>
      <TextField
        label={t('library.moderation.species.eppoCodeLabel')}
        value={eppoCode}
        onChange={(event) => {
          const next = event.target.value.toUpperCase();
          onEppoCodeChange(next);
          if (!next.trim()) {
            onEppoSourceUrlChange('');
          }
        }}
        disabled={disabled}
        error={Boolean(codeErrorText)}
        helperText={codeErrorText ?? t('library.moderation.species.eppoCodeHint')}
        slotProps={{ htmlInput: { maxLength: 6 } }}
        sx={{ minWidth: { sm: 180 }, flex: { sm: '0 0 180px' } }}
      />
      <TextField
        label={t('library.moderation.species.eppoSourceUrlLabel')}
        value={eppoSourceUrl}
        onChange={(event) => onEppoSourceUrlChange(event.target.value)}
        disabled={disabled}
        required={Boolean(normalizedCode)}
        error={Boolean(sourceErrorText)}
        helperText={sourceErrorText ?? t('library.moderation.species.eppoSourceUrlHint', { exampleUrl })}
        placeholder={exampleUrl}
        slotProps={{ htmlInput: { maxLength: 2048 } }}
        fullWidth
      />
    </Stack>
  );
}
