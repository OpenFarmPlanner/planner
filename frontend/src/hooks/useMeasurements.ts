import { useMemo } from 'react';

import { useTranslation } from '../i18n';
import { createMeasurements, type Measurements } from '../utils/measurements';
import { resolveLocaleFromLanguage } from '../utils/numberLocalization';
import { useUnitSystem } from './useUnitSystem';

/** Measurements of the active project in its units and the UI language (docs/units.md). */
export function useMeasurements(): Measurements {
  const system = useUnitSystem();
  const { t, i18n } = useTranslation('common');
  const locale = resolveLocaleFromLanguage(i18n.resolvedLanguage ?? i18n.language);
  return useMemo(() => createMeasurements(system, locale, t), [system, locale, t]);
}
