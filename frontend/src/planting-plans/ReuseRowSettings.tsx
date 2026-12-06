import { useEffect, useState } from 'react';
import { Button } from '@mui/material';
import { plantingPlanAPI } from '../api/api';
import type { PlantingPlan, PreviousRowSettings } from '../api/types';
import { useTranslation } from '../i18n';
import { formatSeasonDate } from '../seasons/formatSeasonDate';
import { getActiveFormattingLocale } from '../utils/numberLocalization';
import { compatibleRowSettings } from './explicitRows';

export type RowSettingsSuggestion = NonNullable<ReturnType<typeof compatibleRowSettings>>;

export function ReuseRowSettings({ projectId, plan, target, onApply, disabled }: {
  projectId: number;
  plan: Pick<PlantingPlan, 'id' | 'crop' | 'planting_date'>;
  target: Parameters<typeof compatibleRowSettings>[1];
  onApply: (settings: RowSettingsSuggestion) => void;
  disabled: boolean;
}) {
  const { t } = useTranslation('plantingPlans');
  const crop = plan.crop;
  const [loaded, setLoaded] = useState<{ crop: number; projectId: number; sources: PreviousRowSettings[] }>();
  useEffect(() => {
    if (!crop) return;
    const controller = new AbortController();
    plantingPlanAPI.previousRowSettings(crop, projectId, controller.signal).then(result => {
      if (!controller.signal.aborted) setLoaded({ crop, projectId, sources: result.results });
    }).catch(() => { /* An optional suggestion must never prevent manual row planning. */ });
    return () => controller.abort();
  }, [crop, projectId]);

  if (!loaded || loaded.crop !== crop || loaded.projectId !== projectId) return null;
  for (const source of loaded.sources) {
    if (source.id === plan.id) continue;
    if (source.planting_date && plan.planting_date && source.planting_date !== plan.planting_date) {
      if (source.planting_date > plan.planting_date) continue;
    } else if (plan.id && plan.id > 0 && source.id > plan.id) continue;
    const suggestion = compatibleRowSettings(source, target);
    if (suggestion) return <Button type="button" size="small" disabled={disabled}
      sx={{ minHeight: 44, alignSelf: 'flex-start' }} onClick={() => onApply(suggestion)}>
      {t('rows.reuse', { source: suggestion.date
        ? formatSeasonDate(suggestion.date, getActiveFormattingLocale()) : `#${suggestion.sourceId}` })}
    </Button>;
  }
  return null;
}
