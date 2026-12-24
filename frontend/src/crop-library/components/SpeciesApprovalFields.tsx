import type { JSX, ReactNode, Ref } from 'react';
import { Box, Stack, TextField, Typography } from '@mui/material';

import {
  REQUIRED_SPECIES_LANGUAGES,
  SPECIES_REGIONAL_NAME_KEYS,
  SPECIES_REGIONAL_NAME_LANGUAGE,
  type RequiredSpeciesLanguage,
  type SpeciesApprovalTranslation,
  type SpeciesApprovalTranslations,
} from '../../crops/cropSpeciesMatching';
import { useTranslation } from '../../i18n';
import { getLanguageDisplayName, type SupportedLanguage } from '../../i18n/languages';

export interface SpeciesLanguageFieldRowProps {
  languageCode: SupportedLanguage;
  languageLabel: string;
  /** Stored common name shown as read-only text; omit or pass null for an editable field. */
  readOnlyCommonName?: string | null;
  commonName?: string;
  onCommonNameChange?: (value: string) => void;
  commonNameRequired?: boolean;
  commonNameError?: string;
  commonNameInputRef?: Ref<HTMLInputElement>;
  synonyms: string;
  onSynonymsChange: (value: string) => void;
  synonymsDisabled?: boolean;
  synonymsHelperText?: string;
  disabled?: boolean;
  children?: ReactNode;
}

/**
 * One language row (heading + name/synonyms pair), shared between the species
 * approval form and the species editor dialog so both keep the same layout
 * and responsive stacking.
 */
export function SpeciesLanguageFieldRow({
  languageCode,
  languageLabel,
  readOnlyCommonName = null,
  commonName = '',
  onCommonNameChange,
  commonNameRequired = false,
  commonNameError,
  commonNameInputRef,
  synonyms,
  onSynonymsChange,
  synonymsDisabled = false,
  synonymsHelperText,
  disabled = false,
  children,
}: SpeciesLanguageFieldRowProps): JSX.Element {
  const { t } = useTranslation('crops');
  const commonNameLabel = t('library.moderation.species.commonNameLabel', { language: languageLabel });
  const synonymsLabel = t('library.speciesEditor.synonymsLabel', { language: languageLabel });

  return (
    <Box data-testid={`species-language-row-${languageCode}`}>
      <Typography variant="subtitle2" sx={{ mb: 1 }}>{languageLabel}</Typography>
      <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1.5} sx={{ alignItems: { sm: 'flex-start' } }}>
        {readOnlyCommonName !== null ? (
          <Box
            sx={{
              flex: 1,
              minWidth: 0,
              px: 1.5,
              py: 1,
              borderRadius: 1,
              border: '1px solid',
              borderColor: 'divider',
              bgcolor: 'action.hover',
              display: 'flex',
              flexDirection: 'column',
              justifyContent: 'center',
              minHeight: { sm: 56 },
            }}
          >
            <Typography variant="caption" color="text.secondary">
              {commonNameLabel}
            </Typography>
            <Typography variant="body1" lang={languageCode} sx={{ fontWeight: 500, overflowWrap: 'anywhere' }}>
              {readOnlyCommonName}
            </Typography>
          </Box>
        ) : (
          <TextField
            inputRef={commonNameInputRef}
            label={commonNameLabel}
            value={commonName}
            required={commonNameRequired}
            error={Boolean(commonNameError)}
            helperText={commonNameError || undefined}
            fullWidth
            disabled={disabled}
            onChange={(event) => onCommonNameChange?.(event.target.value)}
            slotProps={{ htmlInput: { maxLength: 200, lang: languageCode } }}
            sx={{ flex: 1, minWidth: 0 }}
          />
        )}
        <TextField
          label={synonymsLabel}
          value={synonyms}
          fullWidth
          disabled={disabled || synonymsDisabled}
          helperText={synonymsHelperText || undefined}
          onChange={(event) => onSynonymsChange(event.target.value)}
          slotProps={{ htmlInput: { lang: languageCode } }}
          sx={{ flex: 1, minWidth: 0 }}
        />
      </Stack>
      {children}
    </Box>
  );
}

interface SpeciesApprovalFieldsProps {
  translations: SpeciesApprovalTranslations;
  onChange: (languageCode: RequiredSpeciesLanguage, patch: Partial<SpeciesApprovalTranslation>) => void;
  disabled?: boolean;
  /** Missing required names, shown at their fields after a submit (#2711). */
  nameErrors?: Partial<Record<RequiredSpeciesLanguage, string>>;
  nameInputRefFor?: (languageCode: RequiredSpeciesLanguage) => Ref<HTMLInputElement>;
}

/**
 * Name, synonyms and (German only) regional names of a species proposal in
 * every required language. Shared by every place a moderator approves a
 * species, so the review always covers all languages and never drops aliases.
 */
export function SpeciesApprovalFields({
  translations, onChange, disabled = false, nameErrors, nameInputRefFor,
}: SpeciesApprovalFieldsProps): JSX.Element {
  const { t, i18n } = useTranslation('crops');
  const displayLanguage = i18n.resolvedLanguage ?? i18n.language;

  return (
    <Stack spacing={2.5}>
      {REQUIRED_SPECIES_LANGUAGES.map((languageCode) => {
        const language = getLanguageDisplayName(languageCode, displayLanguage);
        const translation = translations[languageCode];
        return (
          <SpeciesLanguageFieldRow
            key={languageCode}
            languageCode={languageCode}
            languageLabel={language}
            commonName={translation.commonName}
            onCommonNameChange={(commonName) => onChange(languageCode, { commonName })}
            commonNameRequired
            commonNameError={nameErrors?.[languageCode]}
            commonNameInputRef={nameInputRefFor?.(languageCode)}
            synonyms={translation.synonyms}
            onSynonymsChange={(synonyms) => onChange(languageCode, { synonyms })}
            disabled={disabled}
          >
            {languageCode === SPECIES_REGIONAL_NAME_LANGUAGE ? (
              <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1.5} sx={{ mt: 1.5 }}>
                {SPECIES_REGIONAL_NAME_KEYS.map((region) => (
                  <TextField
                    key={region}
                    label={t(`library.moderation.species.regionalName.${region}`)}
                    value={translation.regionalNames[region] ?? ''}
                    fullWidth
                    size="small"
                    disabled={disabled}
                    onChange={(event) => onChange(languageCode, {
                      regionalNames: { ...translation.regionalNames, [region]: event.target.value },
                    })}
                    slotProps={{ htmlInput: { lang: languageCode } }}
                  />
                ))}
              </Stack>
            ) : null}
          </SpeciesLanguageFieldRow>
        );
      })}
      <Typography variant="body2" color="text.secondary">
        {t('library.moderation.species.approvalHelper')}
      </Typography>
    </Stack>
  );
}
