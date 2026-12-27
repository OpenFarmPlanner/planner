import { type Ref } from 'react';
import {
  Checkbox,
  FormControl,
  FormControlLabel,
  FormGroup,
  FormHelperText,
  FormLabel,
  Stack,
  TextField,
  Typography,
} from '@mui/material';
import { wideStackedFieldSx } from '../../components/forms/formLayout';
import { SUPPORTED_LANGUAGES } from '../../i18n/languages';
import { useTranslation } from '../../i18n';

export const MODERATOR_TEAM_NAME_MAX_LENGTH = 255;

export interface ModeratorTeamFieldsProps {
  teamName: string;
  languages: string[];
  teamNameError?: string;
  languagesError?: string;
  teamNameRef?: Ref<HTMLInputElement>;
  languagesRef?: Ref<HTMLInputElement>;
  disabled?: boolean;
  onTeamNameChange: (value: string) => void;
  onLanguagesChange: (value: string[]) => void;
}

/**
 * Shared fields for a moderator's team display name and moderation languages (#3166).
 * Used when applying, accepting an invitation, and editing the profile in account settings.
 */
export function ModeratorTeamFields({
  teamName,
  languages,
  teamNameError = '',
  languagesError = '',
  teamNameRef,
  languagesRef,
  disabled = false,
  onTeamNameChange,
  onLanguagesChange,
}: ModeratorTeamFieldsProps) {
  const { t } = useTranslation('account');

  const toggleLanguage = (code: string): void => {
    if (languages.includes(code)) {
      onLanguagesChange(languages.filter((entry) => entry !== code));
    } else {
      onLanguagesChange([...languages, code]);
    }
  };

  return (
    <Stack spacing={1.5}>
      <TextField
        label={t('moderatorRequest.team.nameLabel')}
        value={teamName}
        onChange={(event) => onTeamNameChange(event.target.value)}
        error={Boolean(teamNameError)}
        helperText={teamNameError || undefined}
        inputRef={teamNameRef}
        disabled={disabled}
        required
        sx={wideStackedFieldSx}
        slotProps={{ htmlInput: { maxLength: MODERATOR_TEAM_NAME_MAX_LENGTH } }}
      />
      <FormControl
        component="fieldset"
        variant="standard"
        error={Boolean(languagesError)}
        required
        disabled={disabled}
      >
        <FormLabel component="legend">
          {t('moderatorRequest.team.languagesLabel')}
        </FormLabel>
        <FormGroup
          row
          sx={{ gap: { xs: 0.5, sm: 1 }, mt: 0.5 }}
          data-testid="moderator-team-languages"
        >
          {SUPPORTED_LANGUAGES.map((language, index) => (
            <FormControlLabel
              key={language.code}
              data-testid={`moderator-lang-${language.code}`}
              control={(
                <Checkbox
                  size="small"
                  checked={languages.includes(language.code)}
                  onChange={() => toggleLanguage(language.code)}
                  slotProps={{ input: index === 0 ? { ref: languagesRef } : undefined }}
                />
              )}
              label={language.label}
            />
          ))}
        </FormGroup>
        {languagesError ? (
          <FormHelperText>{languagesError}</FormHelperText>
        ) : null}
      </FormControl>
      <Typography variant="caption" color="text.secondary" data-testid="moderator-team-hint">
        {t('moderatorRequest.team.visibilityHint')}
      </Typography>
    </Stack>
  );
}
