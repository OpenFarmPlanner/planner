"""Client ID metadata documents (CIMD) for MCP OAuth clients (#2748).

A client such as Claude identifies itself with an https URL as ``client_id``
instead of registering through RFC 7591. The authorization server fetches the
JSON document at that URL to learn the client's name and redirect URIs
(draft-ietf-oauth-client-id-metadata-document, MCP authorization 2025-11-25).

The fetch is an outbound request to a URL chosen by an anonymous caller, so it
is guarded against server-side request forgery: https on the default port only,
a DNS name (no IP literal) whose every resolved address is public, a connection
pinned to the checked address, no redirects, a 5 KiB body limit, short
timeouts, a cache and a per-IP budget for fetches that miss the cache.
"""

from __future__ import annotations

import ipaddress
import json
import re
import socket
import time
from dataclasses import asdict, dataclass
from hashlib import sha256
from urllib.parse import SplitResult, urlsplit

import certifi
import urllib3
from django.core.cache import cache
from rest_framework.throttling import SimpleRateThrottle

from .oauth import (
    LOOPBACK_HOSTS,
    MAX_CLIENT_NAME_LENGTH,
    MAX_REDIRECT_URIS,
    MAX_URI_LENGTH,
    OAuthError,
    validate_client_uri,
    validate_redirect_uri,
)

MAX_DOCUMENT_BYTES = 5 * 1024
CONNECT_TIMEOUT_SECONDS = 3.0
READ_TIMEOUT_SECONDS = 3.0
TOTAL_TIMEOUT_SECONDS = 5.0
DEFAULT_CACHE_SECONDS = 60 * 60
MIN_CACHE_SECONDS = 5 * 60
MAX_CACHE_SECONDS = 24 * 60 * 60
CACHE_KEY_PREFIX = 'mcp-cimd:v1:'
USER_AGENT = 'OpenFarmPlanner-MCP-Authorization-Server'
FORBIDDEN_DOCUMENT_KEYS = ('client_secret', 'client_secret_expires_at')
MAX_AGE_RE = re.compile(r'(?:^|[,\s])max-age=(\d+)', re.IGNORECASE)


@dataclass(frozen=True)
class ClientMetadata:
    """The validated part of a client ID metadata document that the server uses."""

    client_id: str
    client_name: str
    client_uri: str
    redirect_uris: tuple[str, ...]


class ClientMetadataFetchThrottle(SimpleRateThrottle):
    """Per-IP budget for metadata documents that are not in the cache."""

    scope = 'mcp_oauth_client_metadata'

    def get_cache_key(self, request, view) -> str:
        return self.cache_format % {'scope': self.scope, 'ident': self.get_ident(request)}


def _invalid_client(description: str) -> OAuthError:
    return OAuthError('invalid_client', description)


def is_metadata_document_client_id(client_id: str) -> bool:
    """Return True when ``client_id`` names a client ID metadata document."""
    return client_id.startswith('https://')


def _has_dot_segment(path: str) -> bool:
    return any(segment in {'.', '..'} for segment in path.split('/'))


def _is_ip_literal(host: str) -> bool:
    try:
        ipaddress.ip_address(host)
    except ValueError:
        return False
    return True


def validate_client_id_url(client_id: str) -> SplitResult:
    """Check that ``client_id`` is an https URL this server is willing to fetch."""
    error = _invalid_client('client_id is not a valid client metadata document URL.')
    if len(client_id) > MAX_URI_LENGTH or any(ord(ch) < 33 or ord(ch) == 127 for ch in client_id):
        raise error
    try:
        parsed = urlsplit(client_id)
        port = parsed.port
    except ValueError as exc:
        raise error from exc
    host = (parsed.hostname or '').lower()
    if (
        parsed.scheme != 'https'
        or not host
        or '.' not in host
        or _is_ip_literal(host)
        or port not in (None, 443)
        or parsed.username
        or parsed.password
        or parsed.fragment
        or parsed.path in ('', '/')
        or _has_dot_segment(parsed.path)
    ):
        raise error
    return parsed


def _is_public_address(raw_address: str) -> bool:
    try:
        address = ipaddress.ip_address(raw_address.split('%', 1)[0])
    except ValueError:
        return False
    if isinstance(address, ipaddress.IPv6Address) and address.ipv4_mapped:
        address = address.ipv4_mapped
    return address.is_global and not address.is_multicast


def _resolve_public_address(host: str) -> str:
    """Resolve ``host`` and return an address only when every result is public."""
    try:
        infos = socket.getaddrinfo(host, 443, type=socket.SOCK_STREAM)
    except (OSError, UnicodeError) as exc:
        raise _invalid_client('The client metadata document host cannot be resolved.') from exc
    addresses = [info[4][0] for info in infos]
    if not addresses or not all(_is_public_address(address) for address in addresses):
        raise _invalid_client('The client metadata document host is not publicly reachable.')
    return addresses[0]


def _cache_seconds(cache_control: str) -> int:
    match = MAX_AGE_RE.search(cache_control or '')
    seconds = int(match.group(1)) if match else DEFAULT_CACHE_SECONDS
    return max(MIN_CACHE_SECONDS, min(seconds, MAX_CACHE_SECONDS))


def _read_limited(response) -> bytes:
    deadline = time.monotonic() + TOTAL_TIMEOUT_SECONDS
    body = b''
    while chunk := response.read(1024):
        body += chunk
        if len(body) > MAX_DOCUMENT_BYTES:
            raise _invalid_client('The client metadata document is too large.')
        if time.monotonic() > deadline:
            raise _invalid_client('The client metadata document took too long to load.')
    return body


def _check_response(response) -> None:
    if response.status != 200:
        raise _invalid_client('The client metadata document could not be loaded.')
    media_type = (response.headers.get('Content-Type') or '').split(';', 1)[0].strip().lower()
    if media_type != 'application/json':
        raise _invalid_client('The client metadata document is not JSON.')
    declared_length = response.headers.get('Content-Length')
    if declared_length and declared_length.isdigit() and int(declared_length) > MAX_DOCUMENT_BYTES:
        raise _invalid_client('The client metadata document is too large.')


def fetch_metadata_document(parsed: SplitResult) -> tuple[bytes, int]:
    """Fetch the document over a connection pinned to a checked public address.

    Returns the body and the number of seconds it may be cached.
    """
    host = parsed.hostname or ''
    address = _resolve_public_address(host)
    target = parsed.path + (f'?{parsed.query}' if parsed.query else '')
    pool = urllib3.HTTPSConnectionPool(
        host=address,
        port=443,
        server_hostname=host,
        assert_hostname=host,
        cert_reqs='CERT_REQUIRED',
        ca_certs=certifi.where(),
        timeout=urllib3.Timeout(connect=CONNECT_TIMEOUT_SECONDS, read=READ_TIMEOUT_SECONDS),
        retries=False,
        maxsize=1,
    )
    response = None
    try:
        response = pool.urlopen(
            'GET',
            target,
            headers={'Host': host, 'Accept': 'application/json', 'User-Agent': USER_AGENT},
            redirect=False,
            retries=False,
            preload_content=False,
        )
        _check_response(response)
        body = _read_limited(response)
        return body, _cache_seconds(response.headers.get('Cache-Control', ''))
    except urllib3.exceptions.HTTPError as exc:
        raise _invalid_client('The client metadata document could not be loaded.') from exc
    finally:
        if response is not None:
            response.release_conn()
        pool.close()


def _validate_redirect_uris(raw_uris: object, client_id_origin: tuple[str, str]) -> tuple[str, ...]:
    if not isinstance(raw_uris, list) or not (1 <= len(raw_uris) <= MAX_REDIRECT_URIS):
        raise _invalid_client('The client metadata document needs 1 to 10 redirect_uris.')
    validated = []
    for uri in raw_uris:
        try:
            validate_redirect_uri(uri)
        except OAuthError as exc:
            raise _invalid_client('The metadata document has an invalid redirect URI.') from exc
        parsed = urlsplit(uri)
        host = (parsed.hostname or '').lower()
        is_loopback = parsed.scheme.lower() == 'http' and host in LOOPBACK_HOSTS
        if not is_loopback and (parsed.scheme.lower(), parsed.netloc.lower()) != client_id_origin:
            raise _invalid_client(
                'Redirect URIs must share the origin of the client_id URL or be loopback URIs.',
            )
        validated.append(uri)
    return tuple(dict.fromkeys(validated))


def _validate_document_lists(document: dict) -> None:
    grant_types = document.get('grant_types')
    if grant_types is not None and (
        not isinstance(grant_types, list) or 'authorization_code' not in grant_types
    ):
        raise _invalid_client('The client metadata document must allow authorization_code.')
    response_types = document.get('response_types')
    if response_types is not None and (
        not isinstance(response_types, list) or 'code' not in response_types
    ):
        raise _invalid_client('The client metadata document must allow response_type code.')


def _load_document(raw: bytes) -> dict:
    try:
        document = json.loads(raw.decode('utf-8'))
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise _invalid_client('The client metadata document is not valid JSON.') from exc
    if not isinstance(document, dict):
        raise _invalid_client('The client metadata document must be a JSON object.')
    return document


def parse_metadata_document(raw: bytes, client_id: str) -> ClientMetadata:
    """Validate a fetched document for ``client_id`` and return what the server uses."""
    document = _load_document(raw)
    if document.get('client_id') != client_id:
        raise _invalid_client('The client metadata document names a different client_id.')
    if any(key in document for key in FORBIDDEN_DOCUMENT_KEYS):
        raise _invalid_client('A client metadata document must not contain a client secret.')
    if document.get('token_endpoint_auth_method', 'none') != 'none':
        raise _invalid_client('Only public PKCE clients (token_endpoint_auth_method=none).')
    _validate_document_lists(document)
    parsed = urlsplit(client_id)
    origin = (parsed.scheme.lower(), parsed.netloc.lower())
    redirect_uris = _validate_redirect_uris(document.get('redirect_uris'), origin)
    raw_name = document.get('client_name')
    name = raw_name.strip() if isinstance(raw_name, str) else ''
    if not name or len(name) > MAX_CLIENT_NAME_LENGTH:
        name = parsed.hostname or ''
    try:
        client_uri = validate_client_uri(document.get('client_uri'))
    except OAuthError as exc:
        raise _invalid_client('The client metadata document has an invalid client_uri.') from exc
    return ClientMetadata(
        client_id=client_id,
        client_name=name,
        client_uri=client_uri,
        redirect_uris=redirect_uris,
    )


def _cache_key(client_id: str) -> str:
    return f'{CACHE_KEY_PREFIX}{sha256(client_id.encode("utf-8")).hexdigest()}'


def resolve_client_metadata(client_id: str, *, request) -> ClientMetadata:
    """Return the validated metadata of ``client_id``, fetching it on a cache miss."""
    parsed = validate_client_id_url(client_id)
    key = _cache_key(client_id)
    cached = cache.get(key)
    if isinstance(cached, dict):
        return ClientMetadata(**{**cached, 'redirect_uris': tuple(cached['redirect_uris'])})
    if not ClientMetadataFetchThrottle().allow_request(request, None):
        raise OAuthError(
            'temporarily_unavailable',
            'Too many client metadata documents requested; try again later.',
            status_code=429,
        )
    raw, cache_seconds = fetch_metadata_document(parsed)
    metadata = parse_metadata_document(raw, client_id)
    cached_value = {**asdict(metadata), 'redirect_uris': list(metadata.redirect_uris)}
    cache.set(key, cached_value, cache_seconds)
    return metadata
