import { useId } from 'react';
import { Box, InputAdornment, Typography } from '@mui/material';
import { visuallyHidden } from '@mui/utils';
import { useTranslation } from '../i18n';

/**
 * The marker of the field that is calculated from the other one (#2662): visible text, not colour,
 * and a description for screen readers. It sits inside the input, so the layout does not move.
 */
export function useCalculatedMarker(calculated: boolean) {
  const { t } = useTranslation('plantingPlans');
  const descriptionId = useId();
  return {
    describedBy: calculated ? descriptionId : undefined,
    endAdornment: calculated ? <InputAdornment position="end" sx={{ ml: 0.5 }}>
      <Typography component="span" variant="caption" color="text.secondary" aria-hidden="true">{t('rows.autoMarker')}</Typography>
      <Box component="span" id={descriptionId} sx={visuallyHidden}>{t('rows.autoDescription')}</Box>
    </InputAdornment> : undefined,
  };
}
