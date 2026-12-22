"""Bounded first-party incidents. Every diagnostic value has a finite vocabulary."""

from __future__ import annotations

import logging
import re
from dataclasses import dataclass

from django.conf import settings
from django.core.cache import cache
from django.http import HttpRequest
from django.utils import timezone
from django.utils.crypto import salted_hmac

from config.languages import SUPPORTED_LANGUAGE_CODES
from config.logging_filters import mark_request_alerted
from farm.common.save_diagnostics import SAVE_FIELDS, SAVE_ROUTES, SAVE_RULES

from .registration_alerts import _deliver, _dispatch

logger = logging.getLogger(__name__)
COOLDOWN = 15 * 60
RETENTION = 24 * 60 * 60
# How long the API's own report of a rejected save absorbs the browser's report of it.
PAIRING = 5 * 60
MISSING_TRANSLATION_MAIL_QUOTA = 3
API_OPERATIONS = {'api_action', 'crop_save', 'plan_save', 'area_save', 'supplier_save', 'grid_save'}
RUNTIME_CATEGORIES = {
    'route_render',
    'application_error',
    'application_rejection',
    'chunk_recovery',
}
I18N_NAMESPACES = frozenset({
    'common',
    'navigation',
    'home',
    'dashboard',
    'locations',
    'crops',
    'plantingPlans',
    'fields',
    'beds',
    'hierarchy',
    'ganttChart',
    'yieldOverview',
    'harvests',
    'suppliers',
    'help',
    'auth',
    'account',
    'projectInvitations',
    'notifications',
    'feedback',
})
TRANSLATION_KEY = re.compile(r'\A[A-Za-z0-9_.-]{1,160}\Z')
# Mirrors `errorClasses` in frontend/src/api/operatorAlerts.ts.
ERROR_CLASSES = frozenset({
    'unknown',
    'other',
    'Error',
    'NotFoundError',
    'HierarchyRequestError',
    'InvalidStateError',
    'TypeError',
    'RangeError',
    'ReferenceError',
    'SyntaxError',
    'SecurityError',
    'QuotaExceededError',
})
ROUTE_AREAS = {
    'unknown',
    'public',
    'auth',
    'projects',
    'dashboard',
    'areas',
    'crops',
    'library',
    'planting_plans',
    'calendar',
    'harvest',
    'demand',
    'suppliers',
    'notifications',
}
RELEASE = re.compile(r'(?:0|[1-9][0-9]{0,3})(?:\.(?:0|[1-9][0-9]{0,3})){2}')
API_CATEGORIES = {
    'unknown_field',
    'unknown_code',
    'unknown_message',
    'missing_translation',
    'invalid_shape',
    'save_failure',
}
FIELDS = {
    'unknown',
    'rotation_break_years',
    'name',
    'homepage_url',
    'area_input_unit',
    'area_input_value',
    'supplier_id',
}
CODES = {
    'unknown',
    'required',
    'invalid_integer',
    'invalid',
    'blank',
    'null',
    'min_length',
    'unique',
}
SAVE_OPERATIONS = {
    'crop': 'crop_save',
    'plan': 'plan_save',
    'location': 'area_save',
    'field': 'area_save',
    'bed': 'area_save',
}
MAIL_OPERATIONS = {'password_reset', 'email_change', 'project_invitation'}
RUNTIME_MISSING_TRANSLATION_TRIAGE = (
    'Check the referenced namespace bundle, dynamic key mapping and i18n key tests.'
)
TRIAGE = {
    **dict.fromkeys(
        API_CATEGORIES, 'Check the form payload, serializer contract and active-language resources.'
    ),
    **dict.fromkeys(
        RUNTIME_CATEGORIES, 'Check route rendering and the deployed application assets.'
    ),
    'mail_delivery': 'Check transactional mail transport and the operation retry path.',
}


def _compare_release(value: str) -> str | None:
    """Discard the untrusted version after comparing its bounded numeric components."""
    if value == 'unknown':
        return 'unknown'
    if not RELEASE.fullmatch(value):
        return None
    if not RELEASE.fullmatch(settings.APP_VERSION):
        return 'unknown'
    client = tuple(map(int, value.split('.')))
    api = tuple(map(int, settings.APP_VERSION.split('.')))
    if client == api:
        return 'same'
    return 'older' if client < api else 'newer'


def _valid_sample(data: dict[str, str | int], extra: set[str]) -> bool:
    if data['category'] == 'route_render':
        return extra <= {'area', 'client_release', 'error_class'}
    if data['category'] == 'missing_translation' and data['operation'] == 'app_runtime':
        return (
            extra == {'namespace', 'translation_key'}
            and data['namespace'] in I18N_NAMESPACES
            and isinstance(data['translation_key'], str)
            and bool(TRANSLATION_KEY.fullmatch(data['translation_key']))
        )
    if not extra:
        return True
    return (
        data['category'] in API_CATEGORIES - {'save_failure'}
        and data['status'] == 400
        and extra == {'action', 'source_field', 'rule'}
        and data['action'] in SAVE_ROUTES
        and (
            (data['source_field'], data['rule']) == ('unmapped', 'unavailable')
            or (
                data['source_field'] in SAVE_FIELDS
                and (data['rule'] in SAVE_RULES or data['rule'] == 'unavailable')
            )
        )
    )


def _is_runtime_missing_translation(event: Incident) -> bool:
    return event.category == 'missing_translation' and event.operation == 'app_runtime'


@dataclass(frozen=True)
class Incident:
    category: str
    operation: str
    status: int = 0
    field: str = 'unknown'
    code: str = 'unknown'
    locale: str = 'unknown'
    area: str = 'unknown'
    build_relation: str = 'unknown'
    error_class: str = 'unknown'
    action: str = ''
    source_field: str = 'unmapped'
    rule: str = 'unavailable'
    namespace: str = ''
    translation_key: str = ''
    detected_by: str = 'browser'

    @classmethod
    def from_browser(cls, data: object) -> Incident | None:
        required = {'category', 'operation', 'status', 'field', 'code', 'locale'}
        if not isinstance(data, dict) or not required.issubset(data):
            return None
        if type(data['status']) is not int or any(
            type(v) is not str for k, v in data.items() if k != 'status'
        ):
            return None
        area = data.get('area', 'unknown')
        relation = _compare_release(data.get('client_release', 'unknown'))
        if (
            not _valid_sample(data, set(data) - required)
            or area not in ROUTE_AREAS
            or relation is None
            or data.get('error_class', 'unknown') not in ERROR_CLASSES
            or data['locale'] not in (*SUPPORTED_LANGUAGE_CODES, 'unknown')
            or data['field'] not in FIELDS
            or data['code'] not in CODES
        ):
            return None
        event = cls(
            **{k: data[k] for k in data if k != 'client_release'}, build_relation=relation
        )
        return _accept_browser_event(event)


def _accept_browser_event(event: Incident) -> Incident | None:
    if event.category in RUNTIME_CATEGORIES or _is_runtime_missing_translation(event):
        if (event.operation, event.status, event.field, event.code) == (
            'app_runtime',
            0,
            'unknown',
            'unknown',
        ):
            return event
        return None
    if event.operation in API_OPERATIONS and event.category in API_CATEGORIES:
        if event.category == 'save_failure':
            return (
                event
                if event.operation != 'api_action' and event.status in (0, 405, 415, 422)
                else None
            )
        if event.status == 400 or (
            event.status == 409 and event.category == 'missing_translation'
        ):
            return event
    return None


def _increment(key: str, lifetime: int) -> int:
    cache.add(key, 0, timeout=lifetime)
    return cache.incr(key)


def allow_browser_report(request: HttpRequest) -> bool:
    """Atomic fixed-size buckets. Only the proxy middleware's resolved peer is used."""
    # Collisions share the conservative limit and cap storage at 256 counters.
    bucket = salted_hmac('incident:peer', request.META.get('REMOTE_ADDR') or '').hexdigest()[:2]
    return (
        _increment(f'incident:requests:peer:{bucket}', 3600) <= 12
        and _increment('incident:requests:global', 3600) <= 120
    )


def _mail_quota_channel(event: Incident) -> tuple[str, int]:
    if event.category == 'mail_delivery':
        return ('transactional', 12)
    if _is_runtime_missing_translation(event):
        # Isolate unauthenticated missing-key bursts from browser and API-save alerts.
        return ('missing_translation', MISSING_TRANSLATION_MAIL_QUOTA)
    return ('browser', 12)


def _sample_lines(event: Incident) -> tuple[str, ...]:
    if event.category == 'route_render':
        return (
            f'Sampled route area: {event.area}',
            f'Sampled frontend release vs API: {event.build_relation}',
            f'Sampled error class: {event.error_class}',
        )
    if event.translation_key:
        return (
            f'Translation namespace: {event.namespace}',
            f'Translation key: {event.translation_key}',
        )
    if event.action:
        return (
            f'Sampled action: {event.action}',
            f'Sampled endpoint: {SAVE_ROUTES[event.action]}',
            f'Sampled backend field: {event.source_field}',
            f'Sampled backend rule: {event.rule}',
        )
    return ()


def _notify(event: Incident) -> bool:
    recipients = settings.OPERATOR_ALERT_EMAILS
    if not recipients:
        return False
    # Runtime missing_translation groups strictly on the finite allowlisted namespace
    # so unbounded translation_key strings can never split cooldowns or grow cache keys.
    ns_suffix = f':{event.namespace}' if event.namespace else ''
    prefix = f'incident:{event.category}:{event.operation}:{event.field}:{event.code}{ns_suffix}'
    count_key = f'{prefix}:count'
    _increment(count_key, RETENTION)
    cache.touch(count_key, RETENTION)
    if not cache.add(f'{prefix}:cooldown', True, timeout=COOLDOWN):
        return True
    # Atomic shared ceiling even for distinct fingerprints arriving concurrently.
    channel, limit = _mail_quota_channel(event)
    if _increment(f'incident:mail:quota:{channel}', 3600) > limit:
        return True
    count = cache.get(count_key, 1)
    # Subtract only this snapshot. Concurrent occurrences remain for the next mail.
    cache.incr(count_key, -count)
    env = settings.DEPLOYMENT_ENVIRONMENT
    env = env if env in {'production', 'staging', 'development', 'test'} else 'other'
    triage = (
        RUNTIME_MISSING_TRANSLATION_TRIAGE
        if _is_runtime_missing_translation(event)
        else TRIAGE[event.category]
    )
    body = '\n'.join(
        (
            f'Timestamp (UTC): {timezone.now().isoformat()}',
            f'Environment: {env}',
            f'API release: {settings.APP_VERSION}',
            f'Category: {event.category}',
            f'Operation: {event.operation}',
            f'HTTP status: {event.status or "unavailable"}',
            f'Field: {event.field}',
            f'Code: {event.code}',
            f'UI locale: {event.locale}',
            f'Detected by: {event.detected_by}',
            *_sample_lines(event),
            f'Occurrences: {count}',
            f'Triage: {triage}',
        )
    )

    def deliver() -> None:
        try:
            if not _deliver('[OpenFarmPlanner] Application incident', body, recipients):
                logger.warning('Application incident notification transport accepted zero messages')
        except Exception:  # noqa: BLE001 - never emit SMTP exceptions or retry recursively
            logger.warning('Application incident notification transport failed')

    _dispatch(deliver)
    return True


def report_incident(event: Incident) -> bool:
    try:
        return _notify(event)
    except Exception:  # noqa: BLE001 - fail closed when counters or transport are unavailable
        logger.warning('Application incident notification unavailable')
        return False


def _pairing_key(action: str, user: object) -> str:
    """One key per action and account: a salted hash, never the account ID itself.

    The full digest keeps accounts apart, so one account's API report can never
    absorb another account's browser report. Entries expire after ``PAIRING``.
    """
    account = salted_hmac('incident:user', str(getattr(user, 'pk', ''))).hexdigest()
    return f'incident:api-reported:{action}:{account}'


def report_rejected_save(action: str, category: str, field: str, *, user: object) -> None:
    """Report a rejected save the browser cannot localize, independently of the browser.

    The browser's report can be blocked by content filters or never be sent at
    all. Only the action, the registered top-level field and the finite category
    are used, so the event matches the browser's report of the same save.
    """
    if action not in SAVE_ROUTES or category not in API_CATEGORIES - {'save_failure'}:
        return
    event = Incident(
        category,
        SAVE_OPERATIONS[action.split('_', 1)[0]],
        status=400,
        field=field if field in FIELDS else 'unknown',
        action=action,
        source_field=field if field in SAVE_FIELDS else 'unmapped',
        detected_by='api',
    )
    if not report_incident(event) or not getattr(user, 'is_authenticated', False):
        return
    try:
        _increment(_pairing_key(action, user), PAIRING)
    except Exception:  # noqa: BLE001 - a lost pairing at worst sends the browser's duplicate
        logger.warning('Application incident pairing unavailable')


def reported_by_api(event: Incident, user: object) -> bool:
    """Whether the API already reported the save this browser report describes."""
    if not event.action or not getattr(user, 'is_authenticated', False):
        return False
    key = _pairing_key(event.action, user)
    try:
        if cache.get(key, 0) <= 0:
            return False
        cache.decr(key)
    except Exception:  # noqa: BLE001 - without the cache the browser report still counts
        return False
    return True


def report_mail_failure(operation: str, *, request=None) -> None:
    if operation not in MAIL_OPERATIONS:
        return
    logger.warning('Transactional email delivery failed (%s)', operation)
    if report_incident(Incident('mail_delivery', operation)) and request is not None:
        mark_request_alerted(getattr(request, '_request', request))
