"""Client ID metadata documents (CIMD) for MCP OAuth clients (#2748).

A client such as Claude identifies itself with an https URL as ``client_id``
instead of registering through RFC 7591. The authorization server fetches the
JSON document at that URL to learn the client's name and redirect URIs
(draft-ietf-oauth-client-id-metadata-document, MCP authorization 2025-11-25).

The fetch is an outbound request to a URL chosen by an anonymous caller, so it
is guarded against server-side request forgery: https on the default port only,
a DNS name (no IP literal) whose every resolved address is public, a connection
pinned to the checked address, no redirects, no compression, a 5 KiB body
limit, one wall-clock deadline for DNS, connect, TLS, headers and body, a
process-wide cap on concurrent fetches, a cache and a per-IP budget for
fetches that miss the cache.
"""

from __future__ import annotations

import http.client
import ipaddress
import json
import logging
import re
import socket
import ssl
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from concurrent.futures import TimeoutError as FutureTimeoutError
from dataclasses import asdict, dataclass
from hashlib import sha256
from urllib.parse import SplitResult, urlsplit

import certifi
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

logger = logging.getLogger(__name__)

HTTPS_PORT = 443
MAX_DOCUMENT_BYTES = 5 * 1024
READ_CHUNK_BYTES = 1024
CONNECT_TIMEOUT_SECONDS = 3.0
READ_TIMEOUT_SECONDS = 3.0
# Wall-clock limit for one fetch: DNS, connect, headers and body together.
TOTAL_TIMEOUT_SECONDS = 5.0
# Fetches running at once per process. With the deadline above this bounds how
# many workers slow metadata hosts can hold, whatever the number of source IPs.
MAX_CONCURRENT_FETCHES = 4
DEFAULT_CACHE_SECONDS = 60 * 60
MIN_CACHE_SECONDS = 5 * 60
MAX_CACHE_SECONDS = 24 * 60 * 60
CACHE_KEY_PREFIX = 'mcp-cimd:v1:'
USER_AGENT = 'OpenFarmPlanner-MCP-Authorization-Server'
FORBIDDEN_DOCUMENT_KEYS = ('client_secret', 'client_secret_expires_at')
MAX_AGE_RE = re.compile(r'(?:^|[,\s])max-age=(\d+)', re.IGNORECASE)
UNREACHABLE_HOST_MESSAGE = 'The client metadata document host is not publicly reachable.'
TOO_SLOW_MESSAGE = 'The client metadata document took too long to load.'
# IPv6 prefixes whose last 32 bits carry an IPv4 address that a translator
# (NAT64, SIIT), an IPv4-mapped socket or a legacy stack would contact: the
# embedded address decides whether the host is public.
IPV4_EMBEDDING_NETWORKS = (
    ipaddress.IPv6Network('64:ff9b::/96'),
    ipaddress.IPv6Network('::ffff:0:0:0/96'),
    ipaddress.IPv6Network('::ffff:0:0/96'),
    ipaddress.IPv6Network('::/96'),
)

# Local-use NAT64 (RFC 8215) may embed the IPv4 address at several positions.
LOCAL_NAT64_NETWORK = ipaddress.IPv6Network('64:ff9b:1::/48')

_fetch_slots = threading.BoundedSemaphore(MAX_CONCURRENT_FETCHES)
# getaddrinfo cannot be interrupted; lookups run here so a request can give up
# after its deadline while the number of threads stuck in DNS stays bounded.
_resolver = ThreadPoolExecutor(
    max_workers=MAX_CONCURRENT_FETCHES, thread_name_prefix='mcp-cimd-dns',
)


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
    if (
        len(client_id) > MAX_URI_LENGTH
        or not client_id.isascii()
        or any(ord(ch) < 33 or ord(ch) == 127 for ch in client_id)
    ):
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


def _embedded_ipv4(address: ipaddress.IPv6Address) -> ipaddress.IPv4Address | None:
    if any(address in network for network in IPV4_EMBEDDING_NETWORKS):
        return ipaddress.IPv4Address(int(address) & 0xFFFFFFFF)
    return None


def _is_public_address(raw_address: str) -> bool:
    try:
        address = ipaddress.ip_address(raw_address.split('%', 1)[0])
    except ValueError:
        return False
    if isinstance(address, ipaddress.IPv6Address):
        if address.sixtofour or address.teredo or address in LOCAL_NAT64_NETWORK:
            return False
        address = _embedded_ipv4(address) or address
    return address.is_global and not address.is_multicast


def _remaining(deadline: float) -> float:
    remaining = deadline - time.monotonic()
    if remaining <= 0:
        raise _invalid_client(TOO_SLOW_MESSAGE)
    return remaining


def _resolve_public_address(host: str, deadline: float) -> str:
    """Resolve ``host`` and return an address only when every result is public.

    Every failure gives the caller the same answer, so it cannot be used to
    probe which names exist on the server's network; the detail is logged.
    """
    future = _resolver.submit(socket.getaddrinfo, host, 443, type=socket.SOCK_STREAM)
    try:
        infos = future.result(timeout=_remaining(deadline))
    except FutureTimeoutError as exc:
        future.cancel()
        logger.info('Client metadata host %s did not resolve in time.', host)
        raise _invalid_client(TOO_SLOW_MESSAGE) from exc
    except (OSError, UnicodeError) as exc:
        logger.info('Client metadata host %s cannot be resolved: %s', host, exc)
        raise _invalid_client(UNREACHABLE_HOST_MESSAGE) from exc
    addresses = [info[4][0] for info in infos]
    if not addresses or not all(_is_public_address(address) for address in addresses):
        logger.info('Client metadata host %s resolves to a non-public address.', host)
        raise _invalid_client(UNREACHABLE_HOST_MESSAGE)
    return addresses[0]


def _cache_seconds(cache_control: str) -> int:
    match = MAX_AGE_RE.search(cache_control or '')
    seconds = int(match.group(1)) if match else DEFAULT_CACHE_SECONDS
    return max(MIN_CACHE_SECONDS, min(seconds, MAX_CACHE_SECONDS))


class _Watchdog:
    """Shuts the connection down once the fetch deadline passes, whatever phase it is in.

    Socket timeouts only bound a single receive, so a host that sends a byte at a
    time could stretch the TLS handshake, the headers or a chunked body forever.
    The watchdog keeps a duplicate of the socket, which also keeps its descriptor
    from being reused, and shuts the connection down from a timer thread.
    """

    def __init__(self, deadline: float) -> None:
        self._lock = threading.Lock()
        self._socket: socket.socket | None = None
        self._stopped = False
        self.fired = False
        self._timer = threading.Timer(max(0.0, deadline - time.monotonic()), self._fire)
        self._timer.daemon = True
        self._timer.name = 'mcp-cimd-watchdog'

    def __enter__(self) -> _Watchdog:
        self._timer.start()
        return self

    def __exit__(self, *exc_info: object) -> None:
        self._timer.cancel()
        with self._lock:
            self._stopped = True
            if self._socket is not None:
                self._socket.close()
                self._socket = None

    def watch(self, sock: socket.socket) -> None:
        with self._lock:
            if self._stopped:
                return
            self._socket = sock.dup()
            if self.fired:
                self._shut_down()

    def _fire(self) -> None:
        with self._lock:
            self.fired = True
            if not self._stopped:
                self._shut_down()

    def _shut_down(self) -> None:
        if self._socket is None:
            return
        try:
            self._socket.shutdown(socket.SHUT_RDWR)
        except OSError:
            pass


def _tls_context() -> ssl.SSLContext:
    context = ssl.create_default_context(cafile=certifi.where())
    context.minimum_version = ssl.TLSVersion.TLSv1_2
    return context


def _wrap_tls(raw: socket.socket, host: str) -> socket.socket:
    return _tls_context().wrap_socket(raw, server_hostname=host)


def _connect(address: str, host: str, deadline: float, watchdog: _Watchdog) -> socket.socket:
    """Open a TLS connection to the checked ``address``, verified against ``host``."""
    raw = socket.create_connection(
        (address, HTTPS_PORT), timeout=min(CONNECT_TIMEOUT_SECONDS, _remaining(deadline)),
    )
    try:
        watchdog.watch(raw)
        raw.settimeout(min(READ_TIMEOUT_SECONDS, _remaining(deadline)))
        return _wrap_tls(raw, host)
    except BaseException:
        raw.close()
        raise


def _request_bytes(host: str, target: str) -> bytes:
    return (
        f'GET {target} HTTP/1.1\r\n'
        f'Host: {host}\r\n'
        'Accept: application/json\r\n'
        'Accept-Encoding: identity\r\n'
        f'User-Agent: {USER_AGENT}\r\n'
        'Connection: close\r\n\r\n'
    ).encode('ascii')


def _read_limited(
    response: http.client.HTTPResponse, sock: socket.socket, deadline: float,
) -> bytes:
    """Read the body until EOF, the size limit or ``deadline``, whichever comes first.

    Each read waits at most for the time left and returns whatever one receive
    delivers. The body is never decoded, so the size limit counts the bytes sent.
    """
    body = b''
    while True:
        sock.settimeout(min(READ_TIMEOUT_SECONDS, _remaining(deadline)))
        chunk = response.read1(READ_CHUNK_BYTES)
        if not chunk:
            return body
        body += chunk
        if len(body) > MAX_DOCUMENT_BYTES:
            raise _invalid_client('The client metadata document is too large.')


def _check_response(response: http.client.HTTPResponse) -> None:
    if response.status != 200:
        raise _invalid_client('The client metadata document could not be loaded.')
    media_type = (response.headers.get('Content-Type') or '').split(';', 1)[0].strip().lower()
    if media_type != 'application/json':
        raise _invalid_client('The client metadata document is not JSON.')
    encoding = (response.headers.get('Content-Encoding') or 'identity').strip().lower()
    if encoding != 'identity':
        raise _invalid_client('The client metadata document must not be compressed.')
    declared_length = response.headers.get('Content-Length')
    if declared_length and declared_length.isdigit() and int(declared_length) > MAX_DOCUMENT_BYTES:
        raise _invalid_client('The client metadata document is too large.')


def fetch_metadata_document(parsed: SplitResult) -> tuple[bytes, int]:
    """Fetch the document over a connection pinned to a checked public address.

    Returns the body and the number of seconds it may be cached.
    """
    if not _fetch_slots.acquire(blocking=False):
        raise OAuthError(
            'temporarily_unavailable',
            'Too many client metadata documents are being loaded; try again later.',
            status_code=429,
        )
    try:
        return _fetch_within_deadline(parsed, time.monotonic() + TOTAL_TIMEOUT_SECONDS)
    finally:
        _fetch_slots.release()


def _fetch_within_deadline(parsed: SplitResult, deadline: float) -> tuple[bytes, int]:
    host = parsed.hostname or ''
    address = _resolve_public_address(host, deadline)
    target = parsed.path + (f'?{parsed.query}' if parsed.query else '')
    sock = None
    response = None
    with _Watchdog(deadline) as watchdog:
        try:
            sock = _connect(address, host, deadline, watchdog)
            sock.sendall(_request_bytes(host, target))
            response = http.client.HTTPResponse(sock, method='GET')
            response.begin()
            _remaining(deadline)
            _check_response(response)
            body = _read_limited(response, sock, deadline)
            if watchdog.fired:
                raise _invalid_client(TOO_SLOW_MESSAGE)
            return body, _cache_seconds(response.headers.get('Cache-Control', ''))
        except (OSError, http.client.HTTPException) as exc:
            # A socket timeout capped to the time left can expire just before the timer.
            if watchdog.fired or time.monotonic() >= deadline:
                raise _invalid_client(TOO_SLOW_MESSAGE) from exc
            raise _invalid_client('The client metadata document could not be loaded.') from exc
        finally:
            if response is not None:
                response.close()
            if sock is not None:
                sock.close()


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
        name = (parsed.hostname or '')[:MAX_CLIENT_NAME_LENGTH]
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
