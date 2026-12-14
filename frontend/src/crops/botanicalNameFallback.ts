/**
 * The Latin name shown while a crop has none of its own: the linked species'
 * scientific name. Derived display data only (#2420): it is never written to
 * `botanical_name`, so it follows taxonomy corrections and an explicit or
 * inherited name always wins. Backend twin:
 * `taxonomy_botanical_name_fallback()` in `farm/services/crop_inheritance.py`.
 */
export interface BotanicalNameDisplay {
  /** The name to show; '' when nothing is known. */
  value: string;
  /** True when `value` comes from the species taxonomy rather than from a stored name. */
  derived: boolean;
}

export function resolveBotanicalNameDisplay(
  effectiveBotanicalName: string | null | undefined,
  speciesScientificName: string | null | undefined,
): BotanicalNameDisplay {
  const explicit = (effectiveBotanicalName ?? '').trim();
  if (explicit) {
    return { value: explicit, derived: false };
  }
  const fallback = (speciesScientificName ?? '').trim();
  return fallback ? { value: fallback, derived: true } : { value: '', derived: false };
}
