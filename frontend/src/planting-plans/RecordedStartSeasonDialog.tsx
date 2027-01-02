import { useCallback, useId, useRef, useState, type ReactNode } from 'react';
import { Button, Dialog, DialogActions, DialogContent, DialogTitle, Typography } from '@mui/material';
import { useTranslation } from '../i18n';
import { formatSeasonPeriod } from '../seasons/formatSeasonDate';
import type { PlannedStartSeason } from './plannedStartSeason';
import type { RecordedStartSeason } from './recordedStartSeason';
import type { RecordedStartSeasonChoice } from './usePlantingPlanGridAPI';

type SeasonOffer =
  | { kind: 'recorded'; season: RecordedStartSeason }
  | { kind: 'planned'; season: PlannedStartSeason };

/**
 * Offers the season that contains a new recorded-only plan's field start (#2371),
 * or the first season for a planting established before it (#2700): save it
 * there, keep it in the current season, or go back to the row. A planned start
 * outside the current season (#3322) is saved in its season or not at all.
 */
export function useRecordedStartSeasonChoice(currentSeasonLabel: string | undefined): {
  chooseSeason: (season: RecordedStartSeason) => Promise<RecordedStartSeasonChoice | null>;
  confirmPlannedSeason: (season: PlannedStartSeason) => Promise<boolean>;
  dialog: ReactNode;
} {
  const { t, i18n } = useTranslation(['plantingPlans', 'common']);
  const titleId = useId();
  const [offer, setOffer] = useState<SeasonOffer | null>(null);
  const resolveRef = useRef<((choice: RecordedStartSeasonChoice | null) => void) | null>(null);
  const ask = useCallback((next: SeasonOffer) => new Promise<RecordedStartSeasonChoice | null>(
    (resolve) => {
      resolveRef.current?.(null);
      resolveRef.current = resolve;
      setOffer(next);
    },
  ), []);
  const chooseSeason = useCallback((season: RecordedStartSeason) => ask({ kind: 'recorded', season }), [ask]);
  const confirmPlannedSeason = useCallback(
    async (season: PlannedStartSeason) => await ask({ kind: 'planned', season }) === 'offered',
    [ask],
  );
  const finish = (choice: RecordedStartSeasonChoice | null) => {
    resolveRef.current?.(choice);
    resolveRef.current = null;
    setOffer(null);
  };
  const createsSeason = offer?.kind === 'planned' && offer.season.id === null;
  let message = '';
  if (offer?.kind === 'recorded') {
    message = t(offer.season.beforeFirstSeason
      ? 'plantingPlans:seasonChoice.beforeFirstMessage' : 'plantingPlans:seasonChoice.message',
    { season: offer.season.label });
  } else if (offer) {
    message = t(createsSeason
      ? 'plantingPlans:seasonChoice.plannedCreateMessage' : 'plantingPlans:seasonChoice.plannedMessage', {
      season: offer.season.label,
      period: formatSeasonPeriod(offer.season.startDate, offer.season.endDate, i18n.resolvedLanguage),
    });
  }
  const dialog = (
    <Dialog open={offer !== null} aria-labelledby={titleId} onClose={() => finish(null)} maxWidth="sm">
      <DialogTitle id={titleId}>{t('plantingPlans:seasonChoice.title')}</DialogTitle>
      <DialogContent>
        <Typography variant="body2">{message}</Typography>
      </DialogContent>
      <DialogActions sx={{ flexWrap: 'wrap' }}>
        <Button onClick={() => finish(null)} sx={{ minHeight: 44 }}>{t('common:actions.cancel')}</Button>
        {offer?.kind === 'recorded' && (
          <Button onClick={() => finish('current')} sx={{ minHeight: 44 }}>
            {currentSeasonLabel
              ? t('plantingPlans:seasonChoice.keepIn', { season: currentSeasonLabel })
              : t('plantingPlans:seasonChoice.keep')}
          </Button>
        )}
        <Button onClick={() => finish('offered')} variant="contained" autoFocus sx={{ minHeight: 44 }}>
          {createsSeason
            ? t('plantingPlans:seasonChoice.createAndSave')
            : t('plantingPlans:seasonChoice.saveIn', { season: offer?.season.label ?? '' })}
        </Button>
      </DialogActions>
    </Dialog>
  );
  return { chooseSeason, confirmPlannedSeason, dialog };
}
