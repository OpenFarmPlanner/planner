import type { TFunction } from 'i18next';

export const SYNONYM_HINT_KEY = 'plantingPlans:search.synonymHint';

/** The accessible name of a row: its name, followed by the synonym hint when it has one. */
export function formatSynonymRowName(t: TFunction, name: string, synonym: string | undefined): string {
  return synonym ? `${name}, ${t(SYNONYM_HINT_KEY, { name: synonym })}` : name;
}
