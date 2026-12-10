"""EPPO taxon code normalization and structural evidence-URL validation."""

from __future__ import annotations

import re
from urllib.parse import urlsplit

EPPO_CODE_RE = re.compile(r'^[A-Z0-9]{5,6}$')
EPPO_TAXON_HOST = 'gd.eppo.int'
EPPO_TAXON_URL_PREFIX = f'https://{EPPO_TAXON_HOST}/taxon/'


def normalize_eppo_code(value: str | None) -> str:
    """Trim whitespace and normalize an EPPO code to uppercase ASCII."""
    return (value or '').strip().upper()


def normalize_eppo_source_url(value: str | None) -> str:
    """Trim surrounding whitespace from an EPPO source URL."""
    return (value or '').strip()


def is_valid_eppo_code(code: str) -> bool:
    """Return True when ``code`` is a 5- or 6-character uppercase alphanumeric EPPO code."""
    return bool(EPPO_CODE_RE.fullmatch(code))


def eppo_taxon_url(code: str | None) -> str:
    """Canonical EPPO Global Database taxon URL for a valid code, else empty string."""
    normalized = normalize_eppo_code(code)
    if not is_valid_eppo_code(normalized):
        return ''
    return f'{EPPO_TAXON_URL_PREFIX}{normalized}'


def is_valid_eppo_source_url(url: str, code: str) -> bool:
    """Return True when ``url`` is an HTTPS ``gd.eppo.int/taxon/<CODE>`` evidence URL.

    Validates URL structure only; the server never fetches external URLs.
    """
    normalized_url = normalize_eppo_source_url(url)
    normalized_code = normalize_eppo_code(code)
    if not normalized_url or not is_valid_eppo_code(normalized_code):
        return False
    parsed = urlsplit(normalized_url)
    if (
        parsed.scheme != 'https'
        or parsed.hostname != EPPO_TAXON_HOST
        or parsed.port is not None
        or parsed.username
        or parsed.password
        or parsed.query
        or parsed.fragment
    ):
        return False
    path_parts = [part for part in parsed.path.split('/') if part]
    return len(path_parts) >= 2 and path_parts[0] == 'taxon' and path_parts[1] == normalized_code


def collect_eppo_validation_errors(
    eppo_code: str | None,
    eppo_source_url: str | None,
) -> tuple[str, str, dict[str, str]]:
    """Normalize and validate an ``(eppo_code, eppo_source_url)`` pair.

    Returns ``(normalized_code, normalized_url, errors)`` where ``errors`` maps
    field names to English validation messages.
    """
    code = normalize_eppo_code(eppo_code)
    url = normalize_eppo_source_url(eppo_source_url)
    errors: dict[str, str] = {}

    if not code:
        if url:
            errors['eppo_source_url'] = 'An EPPO source URL requires an EPPO code.'
        return code, url, errors

    if not is_valid_eppo_code(code):
        errors['eppo_code'] = 'An EPPO code must have five or six letters or digits.'
        return code, url, errors

    if not url:
        errors['eppo_source_url'] = (
            f'Include the matching EPPO taxon page URL ({EPPO_TAXON_URL_PREFIX}{code}).'
        )
    elif not is_valid_eppo_source_url(url, code):
        errors['eppo_source_url'] = (
            f'The EPPO source URL must match {EPPO_TAXON_URL_PREFIX}{code}.'
        )

    return code, url, errors
