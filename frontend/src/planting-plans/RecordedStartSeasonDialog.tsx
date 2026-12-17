import { useCallback, useId, useRef, useState, type ReactNode } from 'react';
import { Button, Dialog, DialogActions, DialogContent, DialogTitle, Typography } from '@mui/material';
import { useTranslation } from '../i18n';
import type { RecordedStartSeason } from './recordedStartSeason';
import type { RecordedStartSeasonChoice } from './usePlantingPlanGridAPI';

/**
 * Offers the season that contains a new recorded-only plan's field start (#2371),
 * or the first season for a planting established before it (#2700): save it
 * there, keep it in the current season, or go back to the row.
 */
export function useRecordedStartSeasonChoice(currentSeasonLabel: string | undefined): {
  chooseSeason: (season: RecordedStartSeason) => Promise<RecordedStartSeasonChoice | null>;
  dialog: ReactNode;
} {
  const { t } = useTranslation(['plantingPlans', 'common']);
  const titleId = useId();
  const [season, setSeason] = useState<RecordedStartSeason | null>(null);
  const resolveRef = useRef<((choice: RecordedStartSeasonChoice | null) => void) | null>(null);
  const chooseSeason = useCallback((offered: RecordedStartSeason) => new Promise<RecordedStartSeasonChoice | null>(
    (resolve) => {
      resolveRef.current?.(null);
      resolveRef.current = resolve;
      setSeason(offered);
    },
  ), []);
  const finish = (choice: RecordedStartSeasonChoice | null) => {
    resolveRef.current?.(choice);
    resolveRef.current = null;
    setSeason(null);
  };
  const dialog = (
    <Dialog open={season !== null} aria-labelledby={titleId} onClose={() => finish(null)} maxWidth="sm">
      <DialogTitle id={titleId}>{t('plantingPlans:seasonChoice.title')}</DialogTitle>
      <DialogContent>
        <Typography variant="body2">
          {t(season?.beforeFirstSeason ? 'plantingPlans:seasonChoice.beforeFirstMessage' : 'plantingPlans:seasonChoice.message',
            { season: season?.label ?? '' })}
        </Typography>
      </DialogContent>
      <DialogActions sx={{ flexWrap: 'wrap' }}>
        <Button onClick={() => finish(null)} sx={{ minHeight: 44 }}>{t('common:actions.cancel')}</Button>
        <Button onClick={() => finish('current')} sx={{ minHeight: 44 }}>
          {currentSeasonLabel
            ? t('plantingPlans:seasonChoice.keepIn', { season: currentSeasonLabel })
            : t('plantingPlans:seasonChoice.keep')}
        </Button>
        <Button onClick={() => finish('offered')} variant="contained" autoFocus sx={{ minHeight: 44 }}>
          {t('plantingPlans:seasonChoice.saveIn', { season: season?.label ?? '' })}
        </Button>
      </DialogActions>
    </Dialog>
  );
  return { chooseSeason, dialog };
}
