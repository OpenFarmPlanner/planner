/** EPPO taxon code normalization and derivation of the matching taxon URL. */

const EPPO_CODE_RE = /^[A-Z0-9]{5,6}$/;
export const EPPO_TAXON_HOST = 'gd.eppo.int';
export const EPPO_TAXON_URL_PREFIX = `https://${EPPO_TAXON_HOST}/taxon/`;

export function normalizeEppoCode(value: string | null | undefined): string {
  return (value ?? '').trim().toUpperCase();
}

export function isValidEppoCode(value: string | null | undefined): boolean {
  return EPPO_CODE_RE.test(normalizeEppoCode(value));
}

export function getEppoTaxonUrl(code: string | null | undefined): string | null {
  const normalized = normalizeEppoCode(code);
  return isValidEppoCode(normalized) ? `${EPPO_TAXON_URL_PREFIX}${normalized}` : null;
}

/**
 * The server validates only the code format and that the source URL matches
 * it, so moderators never type the URL: it follows from the code. An empty or
 * invalid code yields an empty URL (clearing the code clears the URL).
 */
export function deriveEppoSourceUrl(code: string | null | undefined): string {
  return getEppoTaxonUrl(code) ?? '';
}

/** A non-empty code that is not a 5-6 character EPPO code. */
export function isInvalidEppoCodeInput(code: string | null | undefined): boolean {
  return normalizeEppoCode(code) !== '' && !isValidEppoCode(code);
}
