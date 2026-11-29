import { Alert, Button, Stack } from '@mui/material';
import type { SuggestedSeason } from '../../../api/types';
import { useTranslation } from '../../../i18n';

/**
 * Names the first later season from which a blocked retirement or removal is
 * possible and lets the user check it there (#1774); nothing changes until
 * that new preview is confirmed.
 */
export function SuggestedSeasonAlert({ season, formatDate, disabled, onChoose }: {
  season: SuggestedSeason;
  formatDate: (value: string) => string;
  disabled?: boolean;
  onChoose: (season: SuggestedSeason) => void;
}) {
  const { t } = useTranslation('hierarchy');
  return (
    // The button sits below the text on phones, so the text keeps the full width.
    <Alert severity="info" sx={{ '& .MuiAlert-message': { flexGrow: 1 } }}>
      <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1}
        sx={{ alignItems: { xs: 'flex-start', sm: 'center' }, justifyContent: 'space-between' }}>
        <span>{t('retirement.suggestedSeason', { season: season.label, date: formatDate(season.start_date) })}</span>
        <Button color="inherit" size="small" disabled={disabled} onClick={() => onChoose(season)}
          sx={{ whiteSpace: 'nowrap', flexShrink: 0 }}>
          {t('retirement.useSuggestedSeason', { season: season.label })}
        </Button>
      </Stack>
    </Alert>
  );
}
