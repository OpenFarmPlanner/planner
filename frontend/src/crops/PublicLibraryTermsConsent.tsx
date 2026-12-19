import { useId, type RefObject } from 'react';
import { Box, Checkbox, FormControlLabel, FormHelperText, Link, Typography } from '@mui/material';
import { Link as RouterLink } from 'react-router';
import { useTranslation } from '../i18n';
import { usePublicPagePath } from '../seo/usePublicPagePath';

/** The contribution consent used before any project value becomes public. */
export function PublicLibraryTermsConsent({
  checked,
  onChange,
  disabled = false,
  error,
  inputRef,
  containerRef,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
  error?: string | null;
  inputRef?: RefObject<HTMLInputElement | null>;
  containerRef?: RefObject<HTMLDivElement | null>;
}) {
  const { t } = useTranslation('crops');
  const privacyPath = usePublicPagePath('privacy');
  const termsPath = usePublicPagePath('terms');
  const id = useId();
  const errorId = `${id}-error`;
  const linksId = `${id}-links`;
  const hasError = Boolean(error);

  return (
    <Box
      ref={containerRef}
      data-invalid-scroll-target={hasError ? 'true' : undefined}
      sx={{
        border: '1px solid',
        borderColor: hasError ? 'error.main' : 'divider',
        borderRadius: 1,
        p: 1.5,
      }}
    >
      <FormControlLabel
        control={(
          <Checkbox
            checked={checked}
            onChange={(event) => onChange(event.target.checked)}
            disabled={disabled}
            slotProps={{
              input: {
                ref: inputRef,
                'aria-invalid': hasError ? 'true' : undefined,
                'aria-describedby': hasError ? `${errorId} ${linksId}` : linksId,
              },
            }}
          />
        )}
        label={t('library.publishConfirm.acceptLicense')}
      />
      {hasError ? (
        <FormHelperText id={errorId} error sx={{ mx: 0, mt: 0.5 }}>
          {error}
        </FormHelperText>
      ) : null}
      <Typography id={linksId} variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>
        {t('library.publishConfirm.linkPrefix')}
        <Link component={RouterLink} to={privacyPath} target="_blank" rel="noopener">{t('library.publishConfirm.privacyLinkLabel')}</Link>
        {t('library.publishConfirm.linkMiddle')}
        <Link component={RouterLink} to={termsPath} target="_blank" rel="noopener">{t('library.publishConfirm.termsLinkLabel')}</Link>
        {t('library.publishConfirm.linkSuffix')}
      </Typography>
    </Box>
  );
}

