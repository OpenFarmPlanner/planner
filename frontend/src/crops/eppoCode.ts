/** EPPO taxon code normalization and structural evidence-URL validation. */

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

export function isValidEppoSourceUrl(url: string | null | undefined, code: string | null | undefined): boolean {
  const normalizedUrl = (url ?? '').trim();
  const normalizedCode = normalizeEppoCode(code);
  if (!normalizedUrl || !isValidEppoCode(normalizedCode)) return false;
  try {
    const parsed = new URL(normalizedUrl);
    if (
      parsed.protocol !== 'https:'
      || parsed.hostname !== EPPO_TAXON_HOST
      || parsed.port !== ''
      || parsed.username !== ''
      || parsed.password !== ''
      || parsed.search !== ''
      || parsed.hash !== ''
    ) {
      return false;
    }
    const pathParts = parsed.pathname.split('/').filter(Boolean);
    return pathParts.length >= 2 && pathParts[0] === 'taxon' && pathParts[1] === normalizedCode;
  } catch {
    return false;
  }
}

export type EppoValidationErrorKey =
  | 'invalidCode'
  | 'sourceUrlRequired'
  | 'sourceUrlMismatch'
  | 'codeRequiredForSourceUrl';

export function validateEppoInputs(
  eppoCode: string,
  eppoSourceUrl: string,
): { field: 'eppo_code' | 'eppo_source_url'; errorKey: EppoValidationErrorKey } | null {
  const code = normalizeEppoCode(eppoCode);
  const url = eppoSourceUrl.trim();
  if (!code) {
    return url ? { field: 'eppo_source_url', errorKey: 'codeRequiredForSourceUrl' } : null;
  }
  if (!isValidEppoCode(code)) {
    return { field: 'eppo_code', errorKey: 'invalidCode' };
  }
  if (!url) {
    return { field: 'eppo_source_url', errorKey: 'sourceUrlRequired' };
  }
  if (!isValidEppoSourceUrl(url, code)) {
    return { field: 'eppo_source_url', errorKey: 'sourceUrlMismatch' };
  }
  return null;
}
