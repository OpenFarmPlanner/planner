import { Alert, Button, Stack, Typography } from '@mui/material';
import type { SuggestedSeason } from '../../../api/types';
import { useTranslation } from '../../../i18n';

/**
 * Lets the user preview the first later season that currently passes all checks.
 */
export function SuggestedSeasonAlert({ season, formatDate, disabled, onChoose, removing = false }: {
  season: SuggestedSeason;
  formatDate: (value: string) => string;
  disabled?: boolean;
  removing?: boolean;
  onChoose: (season: SuggestedSeason) => void;
}) {
  const { t } = useTranslation('hierarchy');
  const choice = (
    <Stack direction={{ xs: 'column', sm: 'row' }} spacing={{ xs: 0.5, sm: 1 }}
      sx={{ alignItems: { xs: 'flex-start', sm: 'center' }, justifyContent: 'space-between' }}>
      <Typography component="span" variant="body2">
        {t(removing ? 'removal.earliestRemoval' : 'removal.suggestedSeason', {
          season: season.label, date: formatDate(season.start_date),
        })}
      </Typography>
      <Button color={removing ? 'primary' : 'inherit'} size="small" disabled={disabled} onClick={() => onChoose(season)}
        sx={{ maxWidth: '100%', flexShrink: 0 }}>
        {t('removal.useSuggestedSeason', { season: season.label })}
      </Button>
    </Stack>
  );
  return removing ? choice : (
    <Alert severity="info" sx={{ '& .MuiAlert-message': { flexGrow: 1 } }}>{choice}</Alert>
  );
}
